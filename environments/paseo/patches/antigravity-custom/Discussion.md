# Start a fresh Antigravity session in the current Paseo tab

I often want a fresh context between tasks while keeping the previous answers visible. Opening a new draft splits the work across tabs.

Could Antigravity handle a standalone `/clear` in an idle, persistent chat by opening a fresh ACP session and keeping the current tab? The previous conversation would remain available for timeline replay. Future prompts would use only the new session.

A local provider prototype also accepts a first line of `/clear` followed by a skill. It waits for the replacement session to be ready before sending the skill. If startup fails, the previous session stays usable and the skill is never sent to it.

The main trade-off is replay time. Restoring a long chain requires loading each native session, and removing a session from agy can make that part of the history unavailable.
