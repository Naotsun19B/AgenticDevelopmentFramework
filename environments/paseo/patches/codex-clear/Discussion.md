## Start a clean Codex thread in the current Paseo chat

I use a single chat to track a task through planning, implementation and review. Between phases I want Codex to start with a clean context while I can still scroll back through the decisions. In Paseo 0.21.3 the composer handles `/clear` by opening a fresh draft. Sending the command directly to the Codex provider does not reset its thread.

The proposed patch handles `/clear` in the built-in Codex provider. It keeps the Paseo agent, starts a thread with the current settings, records the thread boundary in the timeline and saves the new handle. A prompt on the next line runs only after the switch succeeds. Other providers keep their existing behavior.

An empty thread returned by `thread/start` alone could not be resumed after restarting Codex CLI 0.177.4. The prototype uses an empty developer item to initialize a rollout without a model turn. Is there a preferred API for making a fresh thread resumable?

To reproduce, send a message, run `/clear`, restart the daemon, then send another message in the same tab. The agent ID should stay the same, the old messages should remain visible, and only the new thread should receive the last message.

This change is independent of the tab-close archive policy.
