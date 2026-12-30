# Usage Analytics (Paseo Plugin)

[日本語](README.md)

A Paseo plugin that runs ADF's `usage-analytics` CLI on the selected host to display Claude Code, Codex, and Antigravity usage summaries, weekly quota consumption forecasts, and Development Wrapped inside Paseo.

## Requirements and Installation

- **Paseo:** 0.19.0 or later
- **Installation:** Add `usage-analytics` to both `packs` and `environments.paseo.plugins` in your ADF deployment configuration (`~/.adf/config/deploy.json`), then apply the deployment (see [deployment guide (Japanese)](../../../../docs/deploy.md)).

## Key Features

- **Log Import:** Import local histories from **Import Logs** (full scan) or **Import New Logs** (incremental import), with an optional per-host 15-minute automatic incremental import toggle.
- **Analytics & Filters:** Filter by period, model, project, and display currency (`USD`, `JPY`, `EUR`, `GBP`), and export reports (CSV, JSON, PNG, etc.). UI language follows Paseo's display language (English / Japanese).
- **Weekly Quota Tracking:** Visualizes 12-week 100%-scaled token comparisons and current-week trajectories using weekly usage history recorded by `provider-status` (`state/usage-analytics/quota-history.json`).
- **Development Wrapped:** Generate yearly or custom-range reports, toggle **Public report**, export self-contained offline HTML, and manage saved reports.
- **Project Sharing:** Configure the `share_projects` allowlist per project under **Analytics → Projects & Sharing**.

## Full Documentation

For configuration (`config/usage-analytics.json`), CLI usage, weight estimation, and metric definitions, see the [Usage Analytics pack README](../../../../plugins/usage-analytics/README.en.md).
