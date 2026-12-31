# Code Graph (`unreal-code-graph` / Paseo Plugin)

[日本語](README.md)

A Paseo plugin for browsing [UnrealCodeGraph (UCG)](https://github.com/Naotsun19B/UnrealCodeGraph) indexes in a workspace tab or the Explorer sidebar, and sharing verified symbol references into chat drafts. Both desktop and mobile clients use the same native Paseo UI: the daemon passes `UCG_EMBED_DATA_ONLY=1` to UCG and exchanges structured data only (no embedded HTML is executed).

## Requirements and Installation

- **Paseo:** 0.22.1 or later
- **UnrealCodeGraph:** **UCG v0.2.0 or later** (or a `master` build supporting `UCG_EMBED_DATA_ONLY=1`, AI exploration activity, and `ucg://` citation links). Provide the Windows x64 portable package (`bin/ucg.exe`, `bin/ucg-desktop.exe`, and bundled `lib/`). UCG binaries and indexes are not bundled with ADF.
- **GUI Registration:** Requires the Paseo daemon to run on an interactive Windows desktop (manual JSON configuration is also supported).
- **Installation:** Add `unreal-code-graph` to `environments.paseo.plugins` in your ADF deployment configuration (`~/.adf/config/deploy.json`), apply the deployment, and approve the plugin permissions in Paseo.

## Access Control and Registration

**Register an index only if you are willing to expose the target source code and any linked engine source to every authenticated client connected to that daemon.** Paseo SDK 0.22.1 does not expose per-caller identities to RPC handlers; responses and subscriptions are isolated per subscription token. If you need per-user access control, run a separate daemon.

### GUI Registration (Windows)

1. Open **Code Graph** from the workspace `+` button or the Explorer sidebar (or **Settings → Plugins → Code Graph**).
2. Enter the absolute paths on the daemon for `bin/ucg.exe` and the index database (or choose **Browse** / **New DB**).
3. Click **Test connection** and approve the confirmation dialog on the Windows daemon desktop. Pick an existing label or enter a new one. Test results remain valid for 10 minutes.
4. Review the visibility scope and click **Register and open**, then approve exposure on the daemon desktop.

If you place the database inside a Git repository (e.g. `.agents/unreal-code-graph/`), add `/.agents/unreal-code-graph/` to `.git/info/exclude` beforehand. Keep UCG binaries and libraries outside the repository.

### Manual Configuration

Registrations are stored in `~/.adf/config/unreal-code-graph.json` (or under `$ADF_HOME/config/`):

```json
[
  {
    "daemon": "srv_example",
    "workspace": "wks_example",
    "root": "D:/Work/Demo",
    "bin": "D:/Tools/UnrealCodeGraph/bin",
    "database": "D:/Indexes/Demo.db",
    "label": "Demo",
    "allowAuthenticatedReaders": true,
    "allowIndex": false
  }
]
```

- Match `daemon` to `paseo daemon status` (`serverId`), and `workspace` / `root` to `paseo workspace ls`.
- For a shared engine index, add `"engine": { "label": "Engine", "root": "D:/Engines/Example" }` to explicitly authorize reading both roots.
- Set `allowIndex` to `true` only if authenticated clients may trigger `ucg index` updates from the panel (automatic analysis and builds are never triggered).

## Browsing, Sharing, and History

- **Search & Navigation:** Search by symbol name or paste a `ucg://` link in **Definitions**, **Calls**, or **Related** mode. Drag to pan; zoom with the bottom-right controls (`-`, `100%`, `+`, `Fit`), `Ctrl + wheel` on desktop, or pinch on mobile. On caller/callee nodes, clicking the function name jumps to its definition, while clicking the file/line keeps the current definition centered and previews the call site below.
- **Open Source:** The node menu opens the file at the indexed line: in VS Code, Rider, or Visual Studio on the PC running the daemon for desktop clients, or in a Paseo file tab on phones. The daemon only opens files from the latest search that are inside the registered roots.
- **Compare:** Shows the call graphs of a frozen index and the current one side by side (stacked on narrow screens) on a shared row order. Only labels in the same DB that index the same project are offered. Requires a UCG version with `graph-diff`; freeze the index on the daemon PC before making changes.
- **Share to Unsent Draft:** Open the context menu via right-click (desktop), long-press (mobile), or the `⋯` button, and choose **Share to chat…**. After re-verifying the source hash, you can toggle optional BLAKE3 `hash`/`line`/`column` pinning, copy the link, or append to a new or existing chat draft without auto-sending.
- **Citation Cards:** When a completed AI reply contains `ucg://v1/` links, a **Code Graph** card appears beneath the reply (shared with `command-buttons`). Tapping it re-verifies the reference and jumps directly to the definition and line on both desktop and mobile. You can also use **Open UCG link** from the chat Command Center.
- **Search History (`◷`):** Stores up to 30 manual searches and the last selected position in `~/.adf/state/unreal-code-graph/<id>.json` (shared among authenticated clients authorized for that registration) plus local device storage. Supports automatic restore on reopen and opt-in per-tab **Follow other devices in this tab** (off by default). Never stores source text or chat bodies.
- **AI Exploration Activity (`Activity`):** When both MCP activity recording and embedded viewing are enabled in standalone UCG (`%USERPROFILE%\.unrealcodegraph\*.activity.db`, both off by default), you can replay AI MCP lookups on the graph and jump back to matched investigation chats.

## Tests

Run from the repository root (host tests run when `ADF_TEST_GRAPH_PLUGIN` and `ADF_TEST_UCG_BIN` are set; otherwise they are skipped):

```bash
node --import ./tests/support/resolve-ts.mjs --test environments/paseo/tests/unreal-code-graph.test.ts environments/paseo/tests/unreal-code-graph-host.test.ts environments/paseo/tests/unreal-code-graph-setup.test.ts
```

## Related Documentation

- Detailed Paseo guide (Japanese): [docs/paseo-code-graph.md](../../../../docs/paseo-code-graph.md)
- Per-project MCP & auto-index setup (Japanese): [docs/unreal-code-graph.md](../../../../docs/unreal-code-graph.md)
- Upstream UnrealCodeGraph documentation: [UnrealCodeGraph README](https://github.com/Naotsun19B/UnrealCodeGraph/blob/master/README.md)
