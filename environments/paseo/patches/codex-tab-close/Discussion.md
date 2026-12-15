## Keep Codex threads available after closing a Paseo tab

I'd like to close finished tabs in Paseo while keeping the same conversations available in Codex and in Import session. I use several clients against the same Codex home. Closing a tab in one workspace currently removes that thread from the normal picker in the others.

I reproduced this on Windows with Paseo 0.21.3 and Codex CLI 0.177.4. The Codex thread was still available with the archived filter. Paseo's normal picker excluded it.

The attached patch adds an opt-in daemon setting, `PASEO_KEEP_CODEX_THREADS_ON_TAB_CLOSE=1`. Paseo still closes the runtime and archives its agent locally. The daemon skips the native Codex archive only for tab closes. Explicit archive actions, other providers, and the default behavior remain unchanged.

The single-tab request carries an optional `tabClose` flag. The existing bulk close request already identifies the operation. The change covers both loaded and stored agents. Matching client and daemon versions are needed for single-tab behavior.

I also built a temporary provider plugin using the stock Codex adapter. The plugin API doesn't convey the reason for archiving, so the workaround also suppresses explicit native archives. The core change preserves that distinction and avoids introducing a second provider identity.

I checked patch application against main at ce90837d. On v0.21.3, the tab-close suite passed 34 tests and the server passed four new cases plus the existing native archive and restore test. The main port has only been checked for patch application.

Related discussions are [#7024](https://github.com/getpaseo/paseo/discussions/7024) and [#8009](https://github.com/getpaseo/paseo/discussions/8009).
