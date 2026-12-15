"""Command-line interface for local usage analytics and Development Wrapped."""

from __future__ import annotations

import argparse
import csv
import io
import json
import os
import sqlite3
import sys
from contextlib import closing
from datetime import date, datetime, time, tzinfo
from decimal import Decimal
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any

from usage_events import digest, object_value
from usage_git import git_activity
from usage_reports import GROUPS, PERIODS, bounds, markdown, report_zone, summarize, wrapped
from usage_store import (
    ProjectResolver,
    backup_store,
    import_logs,
    latest_event_timestamps,
    load_adapters,
    open_store,
)
from usage_wrapped_html import LANGUAGES, wrapped_html


def _query_arguments(parser: argparse.ArgumentParser) -> None:
    """Add the time range and filters accepted by analytics queries."""
    parser.add_argument("--period", choices=PERIODS, default="all")
    parser.add_argument("--start", type=date.fromisoformat)
    parser.add_argument("--end", type=date.fromisoformat, help="Exclusive local date")
    parser.add_argument("--timezone", default="Asia/Tokyo")
    parser.add_argument("--group-by", choices=GROUPS)
    for dimension in ("adapter", "provider", "model", "project", "session", "subagent", "weekday", "hour"):
        parser.add_argument(f"--{dimension}")
    parser.add_argument("--pricing", action="store_true")
    _currency_argument(parser)
    parser.add_argument("--pricing-date", type=date.fromisoformat)
    parser.add_argument("--limit", type=int, choices=range(1, 1201), metavar="1..1200", default=400)


def _currency_argument(parser: argparse.ArgumentParser) -> None:
    """Let users choose a display currency independently of language and timezone."""
    parser.add_argument("--currency", choices=("USD", "JPY", "EUR", "GBP"), default="USD")


def _report_output_arguments(parser: argparse.ArgumentParser) -> None:
    """Add the output options shared by generated and saved Wrapped reports."""
    parser.add_argument("--format", choices=("json", "html", "png"), default="json")
    parser.add_argument("--language", choices=LANGUAGES, default="en", help="Language of the HTML document")
    parser.add_argument("--output", type=Path)


def _arguments() -> argparse.Namespace:
    """Describe the supported CLI commands."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path)
    parser.add_argument("--config", type=Path)
    commands = parser.add_subparsers(dest="command", required=True)

    import_command = commands.add_parser("import")
    import_command.add_argument("--source", action="append", default=[], metavar="ADAPTER=PATH")
    import_command.add_argument("--progress", action="store_true")
    import_command.add_argument(
        "--since-last-day",
        action="store_true",
        help="Read only log files modified since the start of each source's last imported local day",
    )
    import_command.add_argument("--timezone", default="Asia/Tokyo", help="Calendar that defines the last day")
    commands.add_parser("status")
    commands.add_parser("projects")
    sharing_command = commands.add_parser("set-project-sharing")
    sharing_command.add_argument("--project", required=True)
    sharing_command.add_argument("--enabled", choices=("yes", "no"), required=True)
    commands.add_parser("identify-projects", help="Read a JSON array of local Git directories from stdin")
    summary_command = commands.add_parser("summary")
    _query_arguments(summary_command)
    summary_command.add_argument("--format", choices=("json", "markdown"), default="json")
    export_command = commands.add_parser("export")
    _query_arguments(export_command)
    export_command.add_argument("--format", choices=("json", "markdown", "csv"), default="json")
    export_command.add_argument("--output", type=Path)

    backup_command = commands.add_parser("backup")
    backup_command.add_argument("--output", type=Path, required=True)
    wrapped_command = commands.add_parser("wrapped")
    wrapped_command.add_argument("--year", type=int)
    wrapped_command.add_argument("--start", type=date.fromisoformat)
    wrapped_command.add_argument("--end", type=date.fromisoformat)
    wrapped_command.add_argument("--timezone", default="Asia/Tokyo")
    wrapped_command.add_argument("--public", action="store_true")
    _currency_argument(wrapped_command)
    wrapped_command.add_argument("--save", action="store_true")
    _report_output_arguments(wrapped_command)

    options_command = commands.add_parser("filter-options", help="List the models and years that have usage")
    options_command.add_argument("--timezone", default="Asia/Tokyo")
    commands.add_parser("reports")
    delete_report = commands.add_parser("delete-report")
    delete_report.add_argument("--id", required=True)
    saved_report = commands.add_parser("report")
    saved_report.add_argument("--id", required=True)
    _currency_argument(saved_report)
    _report_output_arguments(saved_report)

    compare_command = commands.add_parser("compare")
    compare_command.add_argument("--years", type=lambda value: tuple(map(int, value.split(","))), required=True)
    compare_command.add_argument("--timezone", default="Asia/Tokyo")
    return parser.parse_args()


def _csv(report: dict[str, Any]) -> str:
    """Export dashboard groups and coverage counts in a spreadsheet-safe format."""
    stream = io.StringIO()
    writer = csv.writer(stream, lineterminator="\n")
    metrics = tuple(report["tokens"])
    pricing = report.get("pricing")
    price_columns = ("currency", "estimated_cost", "exchange_rate_date") if pricing is not None else ()
    writer.writerow(("group", "records", "sessions", *metrics, *(f"{metric}_known" for metric in metrics), *price_columns))
    prices_by_group = {group["key"]: group["estimated_cost"] for group in pricing["groups"]} if pricing else {}
    for group in report["groups"] or [{"key": None, **report}]:
        name = group["key"]
        if isinstance(name, str) and name.lstrip().startswith(("=", "+", "-", "@")):
            name = "'" + name
        price_values = ()
        if pricing is not None:
            estimate = prices_by_group.get(group["key"]) if report["groups"] else pricing["estimated_cost"]
            price_values = (pricing["currency"], estimate, pricing.get("exchange_rate_date"))
        writer.writerow((
            name, group["records"], group["sessions"], *(group["tokens"][metric] for metric in metrics),
            *(group["known_records"][metric] for metric in metrics),
            *price_values,
        ))

    return stream.getvalue()


def _source_roots(
    overrides: list[str], config: dict[str, Any], available: tuple[str, ...],
) -> dict[str, list[Path]]:
    """Select explicit overrides, configured paths, or adapter defaults."""
    if not overrides:
        return {
            key: [Path(path) for path in paths]
            for key, paths in object_value(config.get("sources")).items()
            if key in available and isinstance(paths, list)
        }

    result: dict[str, list[Path]] = {}
    for item in overrides:
        adapter, separator, path = item.partition("=")
        if not separator or adapter not in available or not path:
            raise ValueError("Use --source ADAPTER=PATH with an installed adapter")
        result.setdefault(adapter, []).append(Path(path))

    return result


def _status(database: sqlite3.Connection) -> dict[str, Any]:
    """Report observed time ranges and import issues without exposing log paths."""
    sources = {}
    for row in database.execute("""
        SELECT adapter, COUNT(*) AS files, SUM(issues) AS issues, SUM(tail > 0) AS partial_files
        FROM checkpoints GROUP BY adapter ORDER BY adapter
    """):
        sources[row["adapter"]] = dict(row)
    for row in database.execute("""
        SELECT adapter, COUNT(*) AS records, MIN(timestamp) AS first, MAX(timestamp) AS last
        FROM events GROUP BY adapter ORDER BY adapter
    """):
        sources.setdefault(row["adapter"], {}).update(dict(row))
    return {"sources": sources}


def _last_imported_days(database: sqlite3.Connection, zone: tzinfo) -> dict[str, date]:
    """Find each source's last local day that already has imported records.

    The last day is only partly recorded, so an import that continues from it starts at its
    midnight. A day after today, from a clock that ran ahead, is replaced by today so that
    the files written since then are still read.
    """
    today = datetime.now(zone).date()
    return {
        adapter: min(datetime.fromisoformat(timestamp).astimezone(zone).date(), today)
        for adapter, timestamp in latest_event_timestamps(database).items()
    }


def _import(database: sqlite3.Connection, options: argparse.Namespace, config: dict[str, Any]) -> dict[str, Any]:
    """Import every configured log file, or only the files changed since each source's last day."""
    adapters = load_adapters(Path(__file__).resolve().parent)
    if not adapters:
        raise ValueError("No usage adapters are installed")

    roots = _source_roots(options.source, config, tuple(adapter.ADAPTER_ID for adapter in adapters))
    progress = (_progress if options.progress else None)
    if not options.since_last_day:
        return {"sources": import_logs(database, adapters, roots, config, progress), "status": _status(database)}

    zone = report_zone(options.timezone)
    last_days = _last_imported_days(database, zone)
    # A source without imported records has no last day, so every one of its files is read.
    modified_since = {
        adapter: datetime.combine(day, time.min, tzinfo=zone).timestamp() for adapter, day in last_days.items()
    }
    sources = import_logs(database, adapters, roots, config, progress, modified_since)
    since_dates = {
        adapter: (last_days[adapter].isoformat() if adapter in last_days else None) for adapter in sources
    }
    return {
        "sources": sources,
        "status": _status(database),
        "since_last_day": {"timezone": options.timezone, "dates": since_dates},
    }


def _progress(adapter: str, current: int, total: int) -> None:
    """Report completed file checks on stderr while keeping stdout machine readable."""
    print(f"{adapter}: file {current:,} of {total:,}", file=sys.stderr, flush=True)


def _json(document: dict[str, Any]) -> str:
    """Serialize stable, diffable JSON for exports and saved reports."""
    return json.dumps(document, ensure_ascii=False, sort_keys=True, indent=2) + "\n"


def _string_array(config: dict[str, Any], key: str) -> tuple[str, ...]:
    """Validate lists that control access to project data."""
    values = config.get(key, [])
    if not isinstance(values, list) or any(not isinstance(value, str) or not value for value in values):
        raise ValueError(f"{key} must contain an array of nonempty strings")

    return tuple(values)


def _read_config(path: Path) -> dict[str, Any]:
    """Read local preferences without replacing an invalid configuration."""
    try:
        config = json.loads(path.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        return {}
    if not isinstance(config, dict):
        raise ValueError("Usage configuration must be a JSON object")
    return config


def _projects(database: sqlite3.Connection, config: dict[str, Any]) -> list[dict[str, Any]]:
    """Return imported projects with private labels and current sharing settings."""
    exclusions = set(_string_array(config, "exclude_projects"))
    shared = set(_string_array(config, "share_projects"))
    labels = object_value(config.get("project_labels"))
    projects = []
    for row in database.execute("""
        SELECT known.project, project_names.name
        FROM (SELECT DISTINCT project FROM events) AS known
        LEFT JOIN project_names ON known.project = project_names.id
    """):
        identifier = row["project"]
        if identifier not in exclusions:
            name = labels.get(identifier)
            projects.append({
                "id": identifier, "name": name if isinstance(name, str) and name else row["name"],
                "isShared": identifier in shared,
            })
    return sorted(projects, key=lambda item: ((item["name"] or item["id"] or "").casefold(), item["id"] or ""))


def _set_project_sharing(
    database: sqlite3.Connection, config_path: Path, identifier: str, is_enabled: bool,
) -> list[dict[str, Any]]:
    """Serialize sharing edits and atomically replace the host's settings file."""
    with database:
        database.execute("BEGIN IMMEDIATE")
        config = _read_config(config_path)
        if identifier in _string_array(config, "exclude_projects") or database.execute(
            "SELECT 1 FROM events WHERE project = ? LIMIT 1", (identifier,),
        ).fetchone() is None:
            raise ValueError("Only an imported, classified project can be shared")
        shared = set(_string_array(config, "share_projects"))
        if is_enabled:
            shared.add(identifier)
        else:
            shared.discard(identifier)
        config["share_projects"] = sorted(shared)
        config_path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=config_path.parent, mode="w", encoding="utf-8", newline="\n",
                                delete=False) as stream:
            stream.write(_json(config))
            temporary_path = Path(stream.name)
        try:
            temporary_path.replace(config_path)
        finally:
            temporary_path.unlink(missing_ok=True)
        return _projects(database, config)


def _identify_projects(database: sqlite3.Connection, config: dict[str, Any]) -> dict[str, int]:
    """Backfill display names for known Git checkouts without re-reading event logs."""
    directories = json.load(sys.stdin)
    if not isinstance(directories, list) or any(not isinstance(directory, str) for directory in directories):
        raise ValueError("Expected an array of local directories")
    resolver = ProjectResolver(config)
    for directory in directories:
        resolver.resolve(directory)
    with database:
        resolver.save_names(database)
    projects = _projects(database, config)
    return {
        "named": sum(bool(project["name"]) for project in projects if project["id"] is not None),
        "classified": sum(project["id"] is not None for project in projects),
    }


def _save_report(root: Path, report: dict[str, Any]) -> str:
    """Store one immutable report by its content digest."""
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    content = _json(report)
    report_id = digest(content)
    path = root / f"{report_id}.json"
    if path.exists():
        if path.read_text(encoding="utf-8") != content:
            raise ValueError("Saved report contents do not match its ID")
        return report_id

    with NamedTemporaryFile(dir=root, mode="w", encoding="utf-8", newline="\n", delete=False) as stream:
        stream.write(content)
        temporary_path = Path(stream.name)
    try:
        temporary_path.replace(path)
    finally:
        temporary_path.unlink(missing_ok=True)
    return report_id


def _report_path(root: Path, report_id: str) -> Path:
    """Resolve a saved report by its content ID instead of accepting an arbitrary user path."""
    if len(report_id) != 64 or any(character not in "0123456789abcdef" for character in report_id):
        raise ValueError("Invalid saved report ID")

    return root / f"{report_id}.json"


def _read_report(root: Path, report_id: str) -> dict[str, Any]:
    """Open a report and verify that its contents still match its ID."""
    content = _report_path(root, report_id).read_text(encoding="utf-8")
    if digest(content) != report_id:
        raise ValueError("Saved report contents do not match its ID")
    return object_value(json.loads(content))


def _saved_reports(root: Path) -> list[dict[str, Any]]:
    """List saved reports from newest to oldest with the fields needed to choose one."""
    reports = []
    for path in sorted(root.glob("*.json"), key=lambda item: (item.stat().st_mtime_ns, item.name), reverse=True):
        saved = _read_report(root, path.stem)
        reports.append({
            "id": path.stem, "start": saved["overview"]["start"], "end": saved["overview"]["end"],
            "visibility": saved["visibility"],
        })
    return reports


def _delete_report(root: Path, report_id: str) -> list[dict[str, Any]]:
    """Remove one saved report and return the reports that remain.

    A report that is already gone counts as deleted, so two clients that delete the same
    report do not see an error for the second request.
    """
    _report_path(root, report_id).unlink(missing_ok=True)
    return _saved_reports(root)


def _filter_options(database: sqlite3.Connection, config: dict[str, Any], zone: tzinfo) -> dict[str, Any]:
    """List the models and local calendar years that analytics filters can choose from."""
    exclusions = _string_array(config, "exclude_projects")
    slots = ", ".join("?" for _ in exclusions)
    # The model index answers DISTINCT cheaply; the per-model EXISTS then stops at the first
    # event outside the excluded projects instead of scanning every event.
    visibility = (f"AND (events.project IS NULL OR events.project NOT IN ({slots}))" if exclusions else "")
    models = [
        row["model"]
        for row in database.execute(f"""
            SELECT known.model FROM (SELECT DISTINCT model FROM events WHERE model IS NOT NULL) AS known
            WHERE EXISTS (SELECT 1 FROM events WHERE events.model = known.model {visibility})
            ORDER BY known.model
        """, exclusions)
    ]
    first, last = database.execute("SELECT MIN(timestamp), MAX(timestamp) FROM events").fetchone()
    years: list[int] = []
    if first is not None and last is not None:
        first_year, last_year = (
            datetime.fromisoformat(timestamp).astimezone(zone).year for timestamp in (first, last)
        )
        years = list(range(last_year, first_year - 1, -1))
    return {"models": models, "years": years}


def _render_png(report: dict[str, Any], output: Path) -> None:
    """Save a local summary card with the report's visibility and monthly token chart."""
    try:
        # PNG export alone uses Pillow; other formats and core operations use the standard library.
        from PIL import Image, ImageDraw, ImageFont
    except ImportError as error:
        raise ValueError("PNG export requires Pillow in the Python environment that runs ADF") from error

    image = Image.new("RGB", (1200, 760), "#101a24")
    drawing = ImageDraw.Draw(image)
    heading = ImageFont.load_default(size=53)
    number = ImageFont.load_default(size=76)
    label = ImageFont.load_default(size=24)
    overview = report["overview"]
    drawing.text((64, 54), "Development Wrapped", fill="#e7eef5", font=heading)
    period = f"{overview['start']} to {overview['end']}  |  {report['visibility']}"
    drawing.text((66, 133), period, fill="#b0bcc7", font=label)
    total = overview["tokens"]["total"]
    drawing.text((60, 181), f"{total:,}" if total is not None else "-", fill="#8de2c4", font=number)
    drawing.text((66, 281), "Observed tokens", fill="#b0bcc7", font=label)
    drawing.text((66, 341), f"{overview['active_days']} active days", fill="#e7eef5", font=label)
    drawing.text((450, 341), f"{report['longest_streak_days']} days in the longest streak", fill="#e7eef5", font=label)
    months = report["months"][-24:]
    if months:
        step = 1068 / len(months)
        maximum = max(1, *(row["total"] or 0 for row in months))
        for index, row in enumerate(months):
            left = int(66 + step * index)
            height = int(200 * (row["total"] or 0) / maximum)
            if height:
                drawing.rounded_rectangle((left, 647 - height, left + int(step * 0.72), 647), radius=6, fill="#8de2c4")
            if len(months) <= 12 or index % 3 == 0:
                drawing.text((left, 663), row["key"][5:], fill="#b0bcc7", font=label)
    with output.open("xb") as stream:
        image.save(stream, format="PNG")


def _report(
    database: sqlite3.Connection, options: argparse.Namespace, config: dict[str, Any],
) -> dict[str, Any]:
    """Dispatch reports using the same database and publication policy."""
    zone = report_zone(options.timezone)
    resolver = ProjectResolver(config)
    excluded = resolver.excluded_projects
    if options.command == "compare":
        return {
            "years": [
                {"year": year, **wrapped(database, (date(year, 1, 1), date(year + 1, 1, 1)), zone, excluded, None)}
                for year in options.years
            ],
        }

    if options.command == "wrapped":
        if options.year is not None:
            if options.start is not None or options.end is not None:
                raise ValueError("Choose a year or a start and end date")
            date_bounds = date(options.year, 1, 1), date(options.year + 1, 1, 1)
        elif options.start is not None and options.end is not None:
            date_bounds = bounds("all", datetime.now(zone).date(), options.start, options.end)
        else:
            raise ValueError("Specify --year or both --start and --end")
        shared = _string_array(config, "share_projects") if options.public else None
        report_rates, snapshot_date = _pricing(config, None) if shared is None else (None, None)
        result = wrapped(database, date_bounds, zone, excluded, shared, report_rates, snapshot_date)
        if shared is None:
            result["milestones"] = _milestones(config, date_bounds)
            repositories = object_value(config.get("git_repositories"))
            if repositories:
                result["git_activity"] = git_activity(repositories, date_bounds, zone, resolver)
        return result

    filters = {
        name: getattr(options, name)
        for name in ("adapter", "provider", "model", "project", "session", "subagent", "weekday", "hour")
    }
    rates = None
    pricing_date = options.pricing_date.isoformat() if options.pricing_date else None
    if options.pricing or options.pricing_date:
        rates, pricing_date = _pricing(config, pricing_date)
    date_bounds = bounds(options.period, datetime.now(zone).date(), options.start, options.end)
    return summarize(
        database, date_bounds, zone, filters, options.group_by, excluded,
        rates=rates, pricing_date=pricing_date, limit=options.limit,
    )


def _run(options: argparse.Namespace, data_root: Path) -> str:
    """Execute a command and return its UTF-8 payload for stdout or a local file."""
    config_path = options.config or data_root / "config" / "usage-analytics.json"
    config = _read_config(config_path)
    for key in ("exclude_projects", "exclude_directories", "share_projects"):
        _string_array(config, key)
    rates = config.get("rates", [])
    if not isinstance(rates, list) or any(not isinstance(rate, dict) for rate in rates):
        raise ValueError("rates must contain an array of objects")

    report_root = data_root / "state" / "usage-analytics" / "reports"
    database_path = options.database or data_root / "state" / "usage-analytics" / "usage.sqlite3"
    if options.command == "reports":
        return _json({"reports": _saved_reports(report_root)})
    if options.command == "delete-report":
        return _json({"reports": _delete_report(report_root, options.id)})
    if options.command == "report":
        saved = _read_report(report_root, options.id)
        _convert_currency(saved, options.currency)
        return _format_wrapped(saved, options, database_path, config)

    with closing(open_store(database_path)) as database:
        if options.command == "projects":
            return _json({"projects": _projects(database, config)})
        if options.command == "set-project-sharing":
            return _json({"projects": _set_project_sharing(database, config_path, options.project,
                                                          options.enabled == "yes")})
        if options.command == "identify-projects":
            return _json(_identify_projects(database, config))
        if options.command == "filter-options":
            return _json(_filter_options(database, config, report_zone(options.timezone)))

        if options.command == "backup":
            backup_store(database, options.output)
            return ""

        if options.command == "import":
            report = _import(database, options, config)
            # A read-only connection can create a fresh WAL without importing any logs.
            with database:
                database.execute("CREATE TABLE IF NOT EXISTS last_import (completed_ms INTEGER NOT NULL)")
                database.execute("DELETE FROM last_import")
                database.execute("INSERT INTO last_import VALUES (?)", (int(datetime.now().timestamp() * 1000),))
        elif options.command == "status":
            report = _status(database)
        else:
            with database:
                database.execute("BEGIN")
                report = _report(database, options, config)
                if options.command in ("summary", "export"):
                    report["coverage"] = config.get("coverage_gaps", [])

    output_format = getattr(options, "format", "json")
    if options.command == "wrapped":
        if options.save:
            report["id"] = _save_report(report_root, report)
        _convert_currency(report, options.currency)
        return _format_wrapped(report, options, database_path, config)

    _convert_currency(report, getattr(options, "currency", "USD"))
    if output_format == "csv":
        return _csv(report)
    if output_format == "markdown":
        return markdown(report)
    return _json(report)


def _convert_currency(report: dict[str, Any], currency: str) -> None:
    """Convert USD estimates after aggregation and preserve canonical USD in saved reports."""
    pricing = report.get("pricing")
    if pricing is None or currency == "USD":
        return

    exchange = json.loads(Path(__file__).with_name("exchange_rates.json").read_text(encoding="utf-8"))
    rates = exchange["units_per_euro"]
    multiplier = Decimal(rates[currency]) / Decimal(rates["USD"])
    for amounts in (pricing, *pricing.get("groups", [])):
        for metric in ("estimated_cost", "estimated_cache_savings"):
            if amounts.get(metric) is not None:
                amounts[metric] = str(Decimal(amounts[metric]) * multiplier)
    pricing.update({"currency": currency, "exchange_rate_date": exchange["date"], "exchange_rate_source": exchange["source"]})


def _publishable_project_names(database_path: Path, config: dict[str, Any]) -> dict[str, str]:
    """Map the projects currently allowed in public reports to the names a document may show.

    The current sharing settings apply even to a saved report, so withdrawing a project's
    permission also hides its name when an older report is exported again.
    """
    with closing(open_store(database_path)) as database:
        projects = _projects(database, config)
    return {
        project["id"]: project["name"] or project["id"]
        for project in projects
        if project["isShared"] and project["id"] is not None
    }


def _format_wrapped(
    report: dict[str, Any],
    options: argparse.Namespace,
    database_path: Path,
    config: dict[str, Any],
) -> str:
    """Render a generated or saved report through a single entry point."""
    if options.format == "html":
        project_names = _publishable_project_names(database_path, config)
        return wrapped_html(report, options.language, project_names=project_names)
    if options.format == "png":
        if options.output is None:
            raise ValueError("PNG export requires --output")
        _render_png(report, options.output)
        return ""

    return _json(report)


def _standard_rates() -> tuple[list[dict[str, Any]], str]:
    """Load the documented standard-rate snapshot used for a current-price estimate."""
    path = Path(__file__).with_name("standard_rates.json")
    snapshot = json.loads(path.read_text(encoding="utf-8"))
    rules = []
    for entry in snapshot["rates"]:
        durations = (
            {"ephemeral_5m_input_tokens": "write_short", "ephemeral_1h_input_tokens": "write_long"}
            if entry["provider"] == "anthropic"
            else {"ttl_30m_tokens": "write_short", "ttl_12h_tokens": "write_long"}
        )
        for model in entry["models"]:
            rules.append({**entry, "model": model, "from": snapshot["snapshot"], "write_durations": durations})
    return rules, snapshot["snapshot"]


def _milestones(
    config: dict[str, Any], date_bounds: tuple[date | None, date | None],
) -> list[dict[str, str]]:
    """Attach private user-entered milestones within the requested report period."""
    milestones = config.get("milestones", [])
    if not isinstance(milestones, list):
        raise ValueError("milestones must contain an array of dated titles")

    result = []
    start, end = date_bounds
    for entry in milestones:
        if not isinstance(entry, dict) or not isinstance(entry.get("date"), str) or not isinstance(entry.get("title"), str):
            raise ValueError("Each milestone needs an ISO date and a title")
        moment = date.fromisoformat(entry["date"])
        if (start is None or start <= moment) and (end is None or moment < end):
            result.append({"date": moment.isoformat(), "title": entry["title"]})
    return sorted(result, key=lambda entry: (entry["date"], entry["title"]))


def _pricing(config: dict[str, Any], pricing_date: str | None) -> tuple[list[dict[str, Any]], str | None]:
    """Prefer configured historical prices and otherwise use the dated standard-rate snapshot."""
    if "rates" in config:
        return config["rates"], pricing_date

    rates, snapshot_date = _standard_rates()
    return rates, pricing_date or snapshot_date


def main() -> int:
    """Run usage analytics without starting an agent or calling a network service."""
    options = _arguments()
    data_root = Path(os.environ.get("ADF_HOME") or Path.home() / ".adf")
    try:
        payload = _run(options, data_root)
        if payload:
            output = getattr(options, "output", None)
            if output is not None:
                with output.open("x", encoding="utf-8", newline="\n") as stream:
                    stream.write(payload)
            else:
                sys.stdout.buffer.write(payload.encode("utf-8"))
    except (OSError, RuntimeError, ValueError, sqlite3.Error) as error:
        print(f"usage-analytics: {error}", file=sys.stderr)
        return 1

    return 0


if __name__ == "__main__":
    sys.exit(main())
