# Usage Analytics and Development Wrapped

[日本語](README.md)

An ADF pack that aggregates usage and activity from local Claude Code and Codex histories. The CLI runs without starting an agent or Paseo. The Paseo plugin executes the same CLI on the selected host.

## Installation and Usage

Add `usage-analytics` to `packs` in your ADF deployment configuration. To use it in Paseo, also add `usage-analytics` to `environments.paseo.plugins`. Paseo 0.19.0 or later is required. See the [deployment guide (Japanese)](../../docs/deploy.md) for configuration and apply steps.

The UI switches between Japanese and English according to Paseo's display language. The cost currency can be chosen independently in the UI; the selected currency and the **Analytics** period button are persisted per device. Custom start/end dates are temporary filters that reset to the period button selection when you close the screen. Model and project filters and the Wrapped year are picked from lists of imported data, and dates are selected from a calendar. Use the **Public report** checkbox next to **Generate Report** to switch between public and private reports.

At the top of the screen, **Import Logs** scans all log files, while **Import New Logs** imports only log files modified on or after the last imported date (see Incremental Import below). Both buttons are disabled while an import is running.

**Automatically import new logs every 15 minutes on this host** is a per-host setting (off by default). When enabled, incremental imports run every 15 minutes as long as the host plugin is active, even after the UI is closed. The first run starts 15 minutes after enabling or host startup. Runs are skipped if an import is already in progress. Turning it off does not cancel an in-flight import.

### Weekly Quota Consumption and Limit Forecast

Weekly usage percentages, timestamps, reset times, plan names, and provider/account identifiers collected by Provider Status while subscribed are stored for the most recent 13 weeks in `state/usage-analytics/quota-history.json` on the host. This covers Claude, Codex, and Antigravity's Gemini weekly windows. If multiple accounts exist simultaneously for the same provider, new observations are paused because log attribution cannot be uniquely determined. If a history or weight file becomes unreadable (for example after an unexpected shutdown), it is moved aside to `<original-name>.damaged-<timestamp>.json` on the next write and recreated. Backed-up damaged files are not deleted automatically.

In Usage Analytics, click each window's header to expand or collapse it. The top bar chart compares the estimated token volume at 100% weekly quota across the last 12 weeks. The darker segment is observed usage and the lighter segment is the remaining estimate. The estimate divides cumulative tokens up to the point where the percentage rose by the observed percentage increase, then multiplies by 100. It is labeled as measured when 100% is reached, projected during the current week, or scaled for past incomplete weeks. Windows with fewer than 10 observed percentage points are shown as reference values. The detail line chart plots the current week's percentage on the horizontal axis and the 100%-scaled token estimate at each point on the vertical axis. It covers all projects and does not follow the aggregation filters below.

Comparisons against last week, two weeks ago, and the 4-week average appear only when matching weeks exist for the same plan. In weeks with an ad-hoc reset, each window is shown separately and the last window of the week is used for comparison. Windows previously confirmed to have reached 100% can be supplemented from an optional `quota-archive.json` in the same directory: an array of objects with `id`, `source`, `plan`, `start`, `at`, `reset` (Unix milliseconds), `used` (weighted token count), and `boundary` (normally `null`). Archived entries are labeled as research records and are excluded from weight estimation.

- Claude uses fixed weights: input `1`, cache read `0.1`, 5-minute cache write `1.25`, 1-hour cache write `2`, output `5`.
- For Codex and Antigravity, relative weights for cache read and output (with input including writes fixed at `1`) are estimated via least squares from non-overlapping measured intervals where weekly usage increased by at least 3 percentage points. Reasoning tokens already included in output are not double-counted. When 12 or more intervals exist, the oldest ~75% are used to fit and the remainder to validate; positive weights are adopted only if the mean absolute percentage error on usage is 20% or lower and improves on unweighted totals by at least 10%. Until weights are adopted (including when token distribution is too skewed to estimate), values are labeled as unweighted.
- Adopted weights are pinned per provider, account, and plan in `state/usage-analytics/weights-*.json`. Weights are investigative estimates. The same weights are applied to this week, last week, and recent burn rate. Week-over-week comparison is shown when both this week and last week have values.
- Plan changes and weekly reset schedules that deviate from the normal 7-day cycle are treated as separate windows. If usage drops while the reset schedule stays the same, that observation starts a new baseline. When a plan name is unavailable, unnamed records for the same account are grouped together, so plan changes that do not affect usage or reset time cannot be detected.

In Provider Status details, the estimated time to reach 100% multiplies this week's average by the remaining percentage and divides by the average rate over the last 3 hours (or since reset if more recent), including idle time. No forecast is shown if the usage reading or import is more than 1 hour old, if no average is available, or if there has been no recent consumption. Forecasts vary with usage on other devices, model-specific burn rates, and missing logs.

Exported filenames include descriptors so changing options does not overwrite previous files:

- Analytics: `usage-<period>-<group-by>-<currency>.<ext>` (for example, `usage-this-month-day-JPY.csv`; custom date ranges use `2026-04-01_2026-05-01` with an exclusive end date).
- Wrapped: `development-wrapped-<year-or-range>-<public|private>[-<language>][-<currency>].<ext>` (for example, `development-wrapped-2026-private-en-USD.html`). Language is included only for HTML exports, and currency only for private reports that include cost.

You can run the CLI directly from PowerShell (if `ADF_HOME` is customized, use the launcher in that directory):

```powershell
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py import --progress
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py import --since-last-day --progress
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py status
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py summary --period last-4-weeks --group-by model --pricing
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py export --period this-year --group-by month --format csv
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py wrapped --year 2026 --save --format html --language en --output wrapped-2026.html
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py reports
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py filter-options
python "$HOME/.adf/bin/adf_launch.py" usage-analytics scripts/usage.py compare --years 2025,2026
```

- `--start` is inclusive and `--end` is exclusive. The default timezone is `Asia/Tokyo` and weeks start on Monday.
- `import --source ADAPTER=PATH` restricts import to explicit paths (repeatable). You can pass current log directories, archive locations, or individual JSONL files.
- `import --since-last-day` runs an incremental import (see Incremental Import below).
- Both the Paseo import UI and CLI `--progress` update per-source scanned file counts roughly every 2 seconds. Incremental imports count only the selected files.
- Commands that accept `--output` create new files. PNG export requires `--format png --output <file>.png` and a Pillow installation that supports sized default fonts.
- `backup --output <file>.sqlite3` creates a consistent SQLite snapshot. You can inspect or restore from a copied backup using the common `--database` option.
- Reports saved with `wrapped --save` can be listed with `reports`, viewed or re-exported with `report --id`, and deleted with `delete-report --id` (irreversible). In Paseo, you can also delete entries from **Saved reports** via the trash button after confirmation.
- `--format html` produces a self-contained offline HTML file. Choose the document language with `--language en|ja` (default: `en`). Paseo's **Export HTML** uses the current UI display language. Chapter animations respect `prefers-reduced-motion` and can be paused from the top-right button. Only a single inline script allowed by a Content-Security-Policy hash is executed. In the Projects chapter of a private report, only projects listed in `share_projects` show their names; others are masked as private. Unclassified usage is excluded from rankings and shown separately after the top 10 projects. Name masking is evaluated at export time, so re-exporting a saved report applies your current settings.
- `filter-options` returns selectable models and active years (in the `--timezone` calendar). Models used only in `exclude_projects` are omitted.

### Incremental Import

Regular `import` resumes each file from its last read offset, but still opens every log file to check for changes. When log directories grow large, use `import --since-last-day` (**Import New Logs** in Paseo) to read only recent logs:

- For each source (Claude Code, Codex, etc.), the latest imported timestamp is converted to a calendar date in `--timezone` (default: `Asia/Tokyo`; Paseo uses the default), and only log files modified at or after 00:00 on that date are opened. The last day is included because it may have been only partially recorded, and each file on that day resumes from its previous offset.
- Sources with no imported records yet scan all files.
- The output JSON includes `since_last_day` with the timezone used and per-source cutoff dates (`dates`, or `null` when all files were scanned). Each source reports `scanned_files` (opened) and `skipped_files` (skipped because mtime predated the cutoff).
- Selection relies solely on file modification time. If you copy older logs into an archive while preserving mtime, or add a new search directory via `--source` or `sources` for a source that already has records, run a full `import` once.

## Local Configuration

Configuration is stored in `config/usage-analytics.json` under the ADF data directory. The SQLite database and saved reports are stored under `state/usage-analytics/`.

```json
{
  "projects": {
    "D:/Repos/Example": "example",
    "/work/Example": "example"
  },
  "exclude_directories": ["D:/Repos/Restricted"],
  "exclude_projects": ["internal"],
  "share_projects": ["example"],
  "coverage_gaps": [
    { "source": "claude-code", "start": "2026-01-01", "end": "2026-01-15" }
  ]
}
```

- `projects` maps working directories to canonical project IDs. Automatic detection hashes the Git remote or common root directory; unidentifiable activity remains unclassified.
- Subdirectories under an explicit mapping are aggregated into the same project. Roots are also detected from Lore (`.lore/`), Perforce (`.p4config` or `P4CONFIG`), and Unreal / UEFN project files. Existing unclassified records can be reclassified by running **Import Logs** while the original logs are still readable.
- `exclude_directories` skips matching directories and their subtrees on future imports. To exclude already-imported data from summaries, add the corresponding ID to `exclude_projects`.
- `share_projects` is an allowlist of projects included in public reports (empty by default). Filtering is applied before totals, peaks, and rankings are computed. Public reports never output project IDs, session IDs, local paths, or costs.
- In Paseo, you can toggle this allowlist per project under **Analytics → Projects & Sharing**. Saved reports preserve the aggregates captured at generation time. Display names are derived from Git and can be overridden in `project_labels`.
- `sources` (e.g. `{"claude-code":["D:/Backup/Claude"],"codex":["D:/Backup/Codex"]}`) overrides the default log search paths.
- `rates` defines per-date API pricing overrides. Each entry has `provider`, `model`, `from`, optional `until`, and USD per million tokens for `input`, `output`, `cache_read`, and `cache_write`. Use `--pricing-date` to apply rates for a specific date.
- `milestones` adds `date` and `title` entries to the private Wrapped timeline when the date falls within the report range.
- `git_repositories` optionally maps project IDs to arrays of local repository paths to include monthly commit counts in private Wrapped reports.

## Reading the Metrics

- Claude Code records are deduplicated by response ID; legacy Codex records are deduplicated by session, timestamp, and cumulative counter. Codex usage event counts and response counts are reported separately.
- Unavailable values are emitted as JSON `null`, alongside the count of records that have data for each metric. Active start and end dates reflect the imported range; known gaps can be documented in `coverage_gaps`.
- API cost estimates are hypothetical standard-rate figures. When no custom historical rates are configured, a bundled standard rate snapshot is used and its date is displayed. Usage where cache TTL, long-context tiers, or model pricing cannot be determined is excluded from cost estimation. Actual billed amounts and wall-clock work hours are not computed from logs.
- Choose `USD`, `JPY`, `EUR`, or `GBP` via **Cost currency** or CLI `--currency`. Currency is independent of UI language; non-USD currencies display the reference date of the bundled ECB exchange rate.
- The statistics database never stores conversation text, source code, tool outputs, or credentials. Source logs are opened read-only, and imported records remain even if the original logs are later deleted.

Pricing sources: [Claude Platform Pricing](https://platform.claude.com/docs/en/about-claude/pricing), [GPT-5.6 Sol Pricing](https://developers.openai.com/api/docs/models/gpt-5.6-sol), and [GPT-6.2 Sol Pricing](https://developers.openai.com/api/docs/models/gpt-6.2-sol).
