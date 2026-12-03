"""
OneDrive OAuth2 (PKCE S256 method) authentication flow.

Mirrors PluginBuilder's FOneDriveAuthenticator. Opens the user's browser
to the Microsoft login page, listens on localhost:7890 for the redirect
callback, exchanges the authorization code for tokens, fetches the user's
display name, and persists everything into the global cache.

Usage:
  python onedrive_auth.py login --client-id <AZURE_AD_CLIENT_ID>
  python onedrive_auth.py refresh           # Refresh access token using stored refresh token.
  python onedrive_auth.py logout
  python onedrive_auth.py status
  python onedrive_auth.py set-base-folder <PATH>  # Set the OneDrive base folder path.

Exit codes:
  0  Success.
  1  User-correctable error (invalid input, browser cancel, etc.).
  2  Authentication / token failure.
"""

import argparse
import base64
import hashlib
import json
import os
import secrets
import string
import sys
import time
import urllib.parse
import urllib.request
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.dirname(__file__))
from engine_discovery import load_global_cache, printable_cache, save_global_cache  # noqa: E402

REDIRECT_PORT = 7890
REDIRECT_URI = f"http://localhost:{REDIRECT_PORT}/callback"
SCOPES = "Files.ReadWrite offline_access User.Read"
AUTHORIZE_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/authorize"
TOKEN_URL = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token"
GRAPH_ME_URL = "https://graph.microsoft.com/v1.0/me?$select=displayName"


class _CallbackHandler(BaseHTTPRequestHandler):
    received_code = None
    received_error = None

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        code = params.get("code", [None])[0]
        error = params.get("error", [None])[0]
        error_description = params.get("error_description", [None])[0]

        if code:
            _CallbackHandler.received_code = code
            body = (
                "<html><body style='font-family:sans-serif;text-align:center;padding:40px;'>"
                "<h2>Sign-in complete</h2>"
                "<p>You can close this tab and return to the terminal.</p>"
                "</body></html>"
            )
            status = 200
        else:
            _CallbackHandler.received_error = error_description or error or "unknown error"
            body = (
                "<html><body style='font-family:sans-serif;text-align:center;padding:40px;'>"
                f"<h2>Sign-in failed</h2><p>{_CallbackHandler.received_error}</p>"
                "</body></html>"
            )
            status = 400

        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(body.encode("utf-8"))

    def log_message(self, format, *args):
        return


def _generate_code_verifier(length=64):
    alphabet = string.ascii_letters + string.digits
    return "".join(secrets.choice(alphabet) for _ in range(length))


def _code_challenge_s256(verifier):
    """RFC 7636 S256: base64url(SHA256(verifier)) without padding."""
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def _build_authorize_url(client_id, code_verifier):
    params = {
        "client_id": client_id,
        "response_type": "code",
        "redirect_uri": REDIRECT_URI,
        "scope": SCOPES,
        "code_challenge": _code_challenge_s256(code_verifier),
        "code_challenge_method": "S256",
    }
    return f"{AUTHORIZE_URL}?{urllib.parse.urlencode(params)}"


def _wait_for_authorization_code(timeout_seconds=180):
    _CallbackHandler.received_code = None
    _CallbackHandler.received_error = None
    server = HTTPServer(("localhost", REDIRECT_PORT), _CallbackHandler)
    server.timeout = 1
    start = time.time()
    while time.time() - start < timeout_seconds:
        server.handle_request()
        if _CallbackHandler.received_code or _CallbackHandler.received_error:
            break
    server.server_close()
    return _CallbackHandler.received_code, _CallbackHandler.received_error


def _post_form(url, fields):
    data = urllib.parse.urlencode(fields).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=data,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.loads(response.read().decode("utf-8"))


def _exchange_code_for_tokens(client_id, code, code_verifier):
    return _post_form(
        TOKEN_URL,
        {
            "client_id": client_id,
            "code": code,
            "redirect_uri": REDIRECT_URI,
            "grant_type": "authorization_code",
            "code_verifier": code_verifier,
        },
    )


def refresh_access_token(client_id, refresh_token):
    """Public helper for refreshing an OAuth access token via the stored refresh token."""
    return _post_form(
        TOKEN_URL,
        {
            "client_id": client_id,
            "refresh_token": refresh_token,
            "grant_type": "refresh_token",
            "scope": SCOPES,
        },
    )


# Back-compat alias (deprecated): prefer refresh_access_token().
_refresh_access_token = refresh_access_token


def _fetch_user_display_name(access_token):
    request = urllib.request.Request(
        GRAPH_ME_URL,
        headers={"Authorization": f"Bearer {access_token}"},
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = json.loads(response.read().decode("utf-8"))
            return data.get("displayName", "")
    except Exception:
        return ""


def _store_tokens(cache, client_id, token_response, user_display_name):
    cache.setdefault("onedrive", {})
    cache["onedrive"]["azure_client_id"] = client_id
    cache["onedrive"]["access_token"] = token_response.get("access_token", "")
    if token_response.get("refresh_token"):
        cache["onedrive"]["refresh_token"] = token_response["refresh_token"]
    expires_in = int(token_response.get("expires_in", 3600))
    cache["onedrive"]["token_expiry"] = int(time.time()) + expires_in
    if user_display_name:
        cache["onedrive"]["user_display_name"] = user_display_name
    save_global_cache(cache)


def cmd_login(client_id):
    code_verifier = _generate_code_verifier()
    authorize_url = _build_authorize_url(client_id, code_verifier)

    print(f"Opening browser for Microsoft sign-in...\n{authorize_url}")
    webbrowser.open(authorize_url)

    code, error = _wait_for_authorization_code()
    if not code:
        print(f"ERROR: failed to receive authorization code: {error}", file=sys.stderr)
        sys.exit(1)

    token_response = _exchange_code_for_tokens(client_id, code, code_verifier)
    access_token = token_response.get("access_token")
    if not access_token:
        print(f"ERROR: token exchange failed: {token_response}", file=sys.stderr)
        sys.exit(2)

    display_name = _fetch_user_display_name(access_token)

    cache = load_global_cache()
    _store_tokens(cache, client_id, token_response, display_name)

    print(json.dumps({
        "status": "ok",
        "user_display_name": display_name,
        "token_expiry": cache["onedrive"]["token_expiry"],
    }, indent=2, ensure_ascii=False))


def cmd_refresh():
    cache = load_global_cache()
    onedrive = cache.get("onedrive", {})
    client_id = onedrive.get("azure_client_id", "")
    refresh_token = onedrive.get("refresh_token", "")
    if not client_id or not refresh_token:
        print("ERROR: not authenticated; run login first.", file=sys.stderr)
        sys.exit(1)

    token_response = refresh_access_token(client_id, refresh_token)
    if not token_response.get("access_token"):
        print(f"ERROR: refresh failed: {token_response}", file=sys.stderr)
        sys.exit(2)

    display_name = onedrive.get("user_display_name", "")
    _store_tokens(cache, client_id, token_response, display_name)
    print(json.dumps({"status": "ok", "token_expiry": cache["onedrive"]["token_expiry"]}, indent=2))


def cmd_logout():
    cache = load_global_cache()
    cache.setdefault("onedrive", {})
    cache["onedrive"]["access_token"] = ""
    cache["onedrive"]["refresh_token"] = ""
    cache["onedrive"]["token_expiry"] = 0
    cache["onedrive"]["user_display_name"] = ""
    save_global_cache(cache)
    print("Signed out.")


def cmd_status():
    cache = load_global_cache()
    onedrive = cache.get("onedrive", {})
    status = {
        "authenticated": bool(onedrive.get("access_token") and onedrive.get("refresh_token")),
        "client_id_set": bool(onedrive.get("azure_client_id")),
        "user_display_name": onedrive.get("user_display_name", ""),
        "token_expiry": onedrive.get("token_expiry", 0),
        "base_folder_path": onedrive.get("base_folder_path", ""),
    }
    print(json.dumps(status, indent=2, ensure_ascii=False))


def cmd_set_base_folder(path):
    cache = load_global_cache()
    cache.setdefault("onedrive", {})
    cache["onedrive"]["base_folder_path"] = (path or "").replace("\\", "/").strip("/")
    save_global_cache(cache)
    # The section holds the tokens next to the folder that was just set; they are not for the terminal.
    print(json.dumps(printable_cache(cache)["onedrive"], indent=2, ensure_ascii=False))


def main():
    parser = argparse.ArgumentParser(description="OneDrive OAuth helper.")
    sub = parser.add_subparsers(dest="command", required=True)

    p_login = sub.add_parser("login", help="Run the PKCE OAuth flow.")
    p_login.add_argument("--client-id", required=True)

    sub.add_parser("refresh", help="Refresh the access token using stored refresh token.")
    sub.add_parser("logout", help="Clear stored tokens.")
    sub.add_parser("status", help="Print current authentication status.")

    p_set_folder = sub.add_parser("set-base-folder", help="Set the OneDrive base folder path.")
    p_set_folder.add_argument("path", nargs="?", default="", help="Base folder path; empty means OneDrive root.")

    args = parser.parse_args()

    if args.command == "login":
        cmd_login(args.client_id)
    elif args.command == "refresh":
        cmd_refresh()
    elif args.command == "logout":
        cmd_logout()
    elif args.command == "status":
        cmd_status()
    elif args.command == "set-base-folder":
        cmd_set_base_folder(args.path)


if __name__ == "__main__":
    main()
