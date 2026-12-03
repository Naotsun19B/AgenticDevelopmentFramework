"""
Hook that runs before a tool of the UAIP MCP server: hold the editor while you are driving it.

The editor is the one shared resource with no lease. build and index have had one
for a while; the editor only had a gate that refuses (builder's Phase 1.5 aborts
rather than touching an editor another session owns), and no way to say "I have
it" or "I am done". Sessions filled that gap by hand: two thirds of the messages
sessions sent each other on the machine this was written on were about handing the
editor back and forth -
"エディタは空いています。どうぞ進めてください", "そちらの 4 連続ビルドの後で構いません".

What a lease can and cannot replace, from reading those messages:

  - "it is free now" / "I am using it"  -> a lease says this exactly.
  - "after your fourth build, no rush"  -> a booking with a priority. Not a lease.
  - "that FALSE is mine, fixing it"     -> causal information. Not a lease.

So this is not meant to end the conversations. It is meant to remove the first
kind, which is the part that is mechanical and gets forgotten.

Why the lease is keyed on the .uproject and not on the repository: one repository
can hold several projects, and the editor belongs to a project. It is the same
`--shared` scope the engine build lease uses, for the same reason - the resource,
not the checkout, is what contends.

There is deliberately no release path in this hook. The lease is refreshed by use:
every UAIP call re-acquires it (re-entrant for its own holder, which pushes the
expiry out), so a session that stops driving the editor lets it lapse on its own.
That makes "done with it" the default rather than something to remember, which is
the failure mode the 309 messages were working around. When the session ends or
its conversation is cleared, the session-end hook (hook_session_end.py) gives the
lease back at once; without that, the session that goes on in the same agent
process under a new identifier was refused by its own predecessor's lease. To hand
it back immediately while the session goes on - the "どうぞ" message - release it
explicitly:

    python coord.py release editor --shared <uproject path>
"""

import json
import os
import sys
from typing import Final

import coord_calls
from coord_calls import COORD_SCRIPT

# Ten minutes of not touching the editor and the lease lapses. Short, because
# every call pushes it out again: the only thing that expires is genuine disuse.
EDITOR_LEASE_TTL_SECONDS = 10 * 60

# Answered by the bridge or purely descriptive - none of them drives the editor,
# so none of them has to wait for it. Denying these would make a blocked session
# unable even to find out who holds the editor.
READ_ONLY_TOOLS = (
    'uaip_get_editor_status',
    'uaip_list_commands',
    'uaip_describe_command',
    'uaip_query_capabilities',
)


# Every tool of the UAIP server carries this in its own name, whatever an agent puts in front of
# it. Where the hook is defined already limits it to that server; this keeps a mistake there from
# turning every tool call into a claim on the editor.
UAIP_TOOL_MARKER = 'uaip_'

# The unreal-toolbox pack's project cache, below the project root; it names the project's .uproject.
PROJECT_CACHE_PARTS: Final = ('.agents', 'unreal-toolbox', 'ue-project-cache.json')

# Where earlier versions of that pack kept the cache (legacy), read when the new one is missing.
LEGACY_PROJECT_CACHE_PARTS: Final = ('.claude', 'ue-project-cache.json')

# The identity coord.py knows the calling session by. Set once the hook input has been read.
SESSION_IDENTITY: str | None = None


def allow_silently():
    sys.exit(0)


def deny(reason):
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def uproject_for(cwd):
    """The project whose editor this call would drive, or None if not determinable."""
    project_root = cwd or os.getcwd()
    cache = os.path.join(project_root, *PROJECT_CACHE_PARTS)
    if not os.path.isfile(cache):
        cache = os.path.join(project_root, *LEGACY_PROJECT_CACHE_PARTS)
    try:
        with open(cache, encoding='utf-8') as handle:
            path = json.load(handle).get('uproject_path') or ''
    except Exception:
        return None
    return path or None


def run_coord(*args):
    return coord_calls.run_coord(SESSION_IDENTITY, *args)


def main():
    global SESSION_IDENTITY
    try:
        payload = json.load(sys.stdin)
    except Exception:
        allow_silently()

    SESSION_IDENTITY = coord_calls.session_identity(payload)
    tool = payload.get('tool_name') or ''
    if UAIP_TOOL_MARKER not in tool:
        allow_silently()
    if any(tool.endswith(name) for name in READ_ONLY_TOOLS):
        allow_silently()
    if not os.path.isfile(COORD_SCRIPT):
        allow_silently()

    uproject = uproject_for(payload.get('cwd'))
    if not uproject:
        # No project cache: this may not even be a UE project directory. Coordinating
        # on a key nobody else would name is worse than not coordinating.
        allow_silently()

    code, _, err = run_coord(
        'acquire', 'editor',
        '--shared', uproject,
        '--ttl', str(EDITOR_LEASE_TTL_SECONDS),
        '--purpose', 'driving the editor over UAIP',
    )
    if code == 0 or code is None:
        # Held (or re-held, which pushed the expiry out), or the coordinator could
        # not be evaluated. Either way the call goes through - see coord.py on why
        # this fails open.
        allow_silently()

    if code != 3:
        allow_silently()

    deny(
        'Another session is driving this project\'s editor right now.\n'
        f'  {err.strip()}\n'
        'Do not drive it from here at the same time: two sessions issuing editor '
        'commands at once leave each other reading state the other changed. Wait for '
        'that session to finish, or, if you can message other sessions, ask it when the '
        'editor is free (its name is in parentheses after the session id, when one is '
        'shown). Read-only UAIP tools '
        '(uaip_get_editor_status and the discovery tools) are not blocked.'
    )


if __name__ == '__main__':
    main()
