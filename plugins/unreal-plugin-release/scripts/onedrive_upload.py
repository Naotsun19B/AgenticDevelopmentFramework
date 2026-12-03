"""
Upload one or more files to OneDrive via Microsoft Graph resumable upload
and optionally retrieve an edit-permission share URL for each file.

Mirrors PluginBuilder's FUploadToCloudTask and FOneDriveClient. Output
is a JSON report on stdout describing per-file success and share URLs.

Usage:
  python onedrive_upload.py --files "/abs/zip1.zip" "/abs/zip2.zip" \
      --plugin-name MyPlugin --packaged-plugins-dir "/abs/PackagedPlugins"
      [--no-share-urls] [--conflict-behavior Replace]
"""

import argparse
import json
import os
import sys
import time
import urllib.parse
import urllib.request
import urllib.error

sys.path.insert(0, os.path.dirname(__file__))
from engine_discovery import load_global_cache, save_global_cache  # noqa: E402
from onedrive_auth import refresh_access_token  # noqa: E402

GRAPH_BASE = "https://graph.microsoft.com/v1.0"
CHUNK_SIZE = 10 * 1024 * 1024  # 10 MiB, must be a multiple of 320 KiB.


def _ensure_valid_access_token(cache):
    onedrive = cache.get("onedrive", {})
    if not onedrive.get("access_token") or not onedrive.get("refresh_token"):
        raise RuntimeError("OneDrive is not authenticated. Run the auth-onedrive skill of unreal-plugin-release first.")
    expiry = int(onedrive.get("token_expiry", 0))
    if time.time() < expiry - 60:
        return onedrive["access_token"]

    token_response = refresh_access_token(onedrive["azure_client_id"], onedrive["refresh_token"])
    if not token_response.get("access_token"):
        raise RuntimeError(f"Failed to refresh OneDrive access token: {token_response}")
    onedrive["access_token"] = token_response["access_token"]
    if token_response.get("refresh_token"):
        onedrive["refresh_token"] = token_response["refresh_token"]
    onedrive["token_expiry"] = int(time.time()) + int(token_response.get("expires_in", 3600))
    cache["onedrive"] = onedrive
    save_global_cache(cache)
    return onedrive["access_token"]


def _build_remote_path(local_path, plugin_name, packaged_plugins_dir, base_folder_path):
    local_abs = os.path.abspath(local_path).replace("\\", "/")
    base_abs = os.path.abspath(packaged_plugins_dir).replace("\\", "/")
    if local_abs.lower().startswith(base_abs.lower()):
        relative = local_abs[len(base_abs):].lstrip("/")
    else:
        relative = os.path.basename(local_abs)

    parts = [plugin_name, relative] if relative else [plugin_name]
    if base_folder_path:
        parts.insert(0, base_folder_path.strip("/"))
    return "/".join(p for p in parts if p)


def _encode_remote_path(remote_path):
    return urllib.parse.quote(remote_path, safe="/")


def _request_json(method, url, access_token, *, data=None, extra_headers=None):
    headers = {"Authorization": f"Bearer {access_token}"}
    if extra_headers:
        headers.update(extra_headers)
    body = None
    if data is not None:
        if isinstance(data, (dict, list)):
            body = json.dumps(data).encode("utf-8")
            headers.setdefault("Content-Type", "application/json")
        else:
            body = data
    request = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            text = response.read().decode("utf-8") if response.length != 0 else ""
            return response.status, json.loads(text) if text else {}
    except urllib.error.HTTPError as error:
        text = error.read().decode("utf-8", errors="replace")
        try:
            return error.code, json.loads(text)
        except json.JSONDecodeError:
            return error.code, {"raw": text}


def find_item(remote_path, access_token):
    encoded = _encode_remote_path(remote_path)
    url = f"{GRAPH_BASE}/me/drive/root:/{encoded}"
    status, body = _request_json("GET", url, access_token)
    if status == 200 and isinstance(body, dict):
        return body.get("id")
    return None


def create_upload_session(remote_path, conflict_behavior, access_token):
    encoded = _encode_remote_path(remote_path)
    url = f"{GRAPH_BASE}/me/drive/root:/{encoded}:/createUploadSession"
    payload = {"item": {"@microsoft.graph.conflictBehavior": conflict_behavior}}
    status, body = _request_json("POST", url, access_token, data=payload)
    if status not in (200, 201):
        raise RuntimeError(f"createUploadSession failed (status {status}): {body}")
    upload_url = body.get("uploadUrl")
    if not upload_url:
        raise RuntimeError(f"createUploadSession returned no uploadUrl: {body}")
    return upload_url


def upload_chunks(upload_url, local_path, progress_callback=None):
    file_size = os.path.getsize(local_path)
    if file_size == 0:
        raise RuntimeError(f"File is empty: {local_path}")

    with open(local_path, "rb") as source:
        offset = 0
        while offset < file_size:
            chunk_end = min(offset + CHUNK_SIZE, file_size) - 1
            chunk_size = chunk_end - offset + 1
            chunk = source.read(chunk_size)

            headers = {
                "Content-Length": str(chunk_size),
                "Content-Range": f"bytes {offset}-{chunk_end}/{file_size}",
            }
            request = urllib.request.Request(upload_url, data=chunk, headers=headers, method="PUT")
            try:
                with urllib.request.urlopen(request, timeout=300) as response:
                    status = response.status
                    text = response.read().decode("utf-8") if response.length != 0 else ""
                    body = json.loads(text) if text else {}
            except urllib.error.HTTPError as error:
                text = error.read().decode("utf-8", errors="replace")
                raise RuntimeError(f"Upload chunk failed (status {error.code}): {text}")

            offset = chunk_end + 1
            if progress_callback:
                progress_callback(offset / file_size)

            if status in (200, 201) and isinstance(body, dict) and "id" in body:
                return body["id"]
    raise RuntimeError("Upload completed without receiving a final driveItem id.")


def create_share_link(item_id, access_token):
    url = f"{GRAPH_BASE}/me/drive/items/{item_id}/createLink"
    payload = {"type": "edit", "scope": "anonymous"}
    status, body = _request_json("POST", url, access_token, data=payload)
    if status not in (200, 201):
        raise RuntimeError(f"createLink failed (status {status}): {body}")
    return body.get("link", {}).get("webUrl", "")


def upload_one(local_path, remote_path, conflict_behavior, get_share_url, access_token):
    if conflict_behavior == "Ignore":
        existing_id = find_item(remote_path, access_token)
        if existing_id:
            share_url = ""
            if get_share_url:
                share_url = create_share_link(existing_id, access_token)
            return {"local": local_path, "remote": remote_path, "uploaded": False, "share_url": share_url, "status": "skipped"}

    graph_conflict = "fail" if conflict_behavior in ("Fail", "Ignore") else conflict_behavior.lower()
    upload_url = create_upload_session(remote_path, graph_conflict, access_token)
    item_id = upload_chunks(upload_url, local_path)
    share_url = ""
    if get_share_url:
        share_url = create_share_link(item_id, access_token)
    return {"local": local_path, "remote": remote_path, "uploaded": True, "share_url": share_url, "status": "uploaded"}


def main():
    parser = argparse.ArgumentParser(description="Upload zip files to OneDrive.")
    parser.add_argument("--files", nargs="+", required=True, help="Local zip file paths to upload.")
    parser.add_argument("--plugin-name", required=True, help="Top-level folder name on OneDrive.")
    parser.add_argument("--packaged-plugins-dir", required=True, help="Base directory; relative path under it becomes the remote sub path.")
    parser.add_argument("--no-share-urls", action="store_true", help="Skip share URL retrieval.")
    parser.add_argument("--conflict-behavior", default="Replace", choices=("Replace", "Rename", "Fail", "Ignore"))
    parser.add_argument("--report-file", help="Optional path to also write the JSON report.")
    args = parser.parse_args()

    cache = load_global_cache()
    try:
        access_token = _ensure_valid_access_token(cache)
    except RuntimeError as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(2)

    base_folder = cache.get("onedrive", {}).get("base_folder_path", "")
    get_share = not args.no_share_urls

    results = []
    overall_success = True
    for local_path in args.files:
        if not os.path.exists(local_path):
            results.append({"local": local_path, "status": "missing", "error": "file not found"})
            overall_success = False
            continue
        remote_path = _build_remote_path(local_path, args.plugin_name, args.packaged_plugins_dir, base_folder)
        try:
            result = upload_one(local_path, remote_path, args.conflict_behavior, get_share, access_token)
            results.append(result)
        except Exception as error:
            results.append({"local": local_path, "remote": remote_path, "status": "failed", "error": str(error)})
            overall_success = False

    report = {"success": overall_success, "results": results}
    text = json.dumps(report, indent=2, ensure_ascii=False)
    print(text)
    if args.report_file:
        os.makedirs(os.path.dirname(args.report_file), exist_ok=True)
        with open(args.report_file, "w", encoding="utf-8") as f:
            f.write(text)

    sys.exit(0 if overall_success else 1)


if __name__ == "__main__":
    main()
