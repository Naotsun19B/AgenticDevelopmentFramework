"""Produce deterministic usage summaries and shareable development reports."""

from __future__ import annotations

import html
import json
import sqlite3
from datetime import date, datetime, time, timedelta, timezone, tzinfo
from decimal import Decimal, InvalidOperation
from typing import Any, Final
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from usage_events import TOKEN_FIELDS

PERIODS: Final = (
    "today", "yesterday", "this-week", "last-week", "last-7-days", "last-4-weeks",
    "this-month", "last-month", "this-year", "last-year", "all",
)
GROUPS: Final = (
    "day", "week", "month", "year", "hour", "weekday", "heatmap", "model",
    "project", "provider", "adapter", "session", "subagent",
)
_METRICS: Final = TOKEN_FIELDS + ("without_cache_read",)


def report_zone(name: str) -> tzinfo:
    """Resolve an IANA zone, including modern JST on systems lacking the zone database."""
    try:
        return ZoneInfo(name)
    except ZoneInfoNotFoundError as error:
        if name == "Asia/Tokyo":
            return timezone(timedelta(hours=9), "JST")
        if name == "UTC":
            return timezone.utc
        raise ValueError(f"Timezone data is unavailable for {name}") from error


def bounds(period: str, today: date, start: date | None, end: date | None) -> tuple[date | None, date | None]:
    """Resolve half-open local date bounds, including the whole current calendar period."""
    if start is not None or end is not None:
        if start is not None and end is not None and end <= start:
            raise ValueError("End date must follow the start date")
        return start, end

    week = today - timedelta(days=today.weekday())
    month = today.replace(day=1)
    year = today.replace(month=1, day=1)
    return {
        "today": (today, today + timedelta(days=1)),
        "yesterday": (today - timedelta(days=1), today),
        "this-week": (week, week + timedelta(days=7)),
        "last-week": (week - timedelta(days=7), week),
        "last-7-days": (today - timedelta(days=6), today + timedelta(days=1)),
        "last-4-weeks": (today - timedelta(days=27), today + timedelta(days=1)),
        "this-month": (month, (month + timedelta(days=32)).replace(day=1)),
        "last-month": ((month - timedelta(days=1)).replace(day=1), month),
        "this-year": (year, year.replace(year=year.year + 1)),
        "last-year": (year.replace(year=year.year - 1), year),
        "all": (None, None),
    }[period]


def _bucket(timestamp: str, group: str, zone: tzinfo) -> str:
    """Return sortable local calendar labels for a timestamp."""
    local = datetime.fromisoformat(timestamp).astimezone(zone)
    if group == "day":
        return local.date().isoformat()
    if group == "week":
        return (local.date() - timedelta(days=local.weekday())).isoformat()
    if group == "month":
        return f"{local.year:04d}-{local.month:02d}"
    if group == "year":
        return f"{local.year:04d}"
    if group == "hour":
        return f"{local.hour:02d}"
    if group == "weekday":
        return str(local.weekday())
    return f"{local.weekday()}:{local.hour:02d}"


def selection(
    date_bounds: tuple[date | None, date | None],
    zone: tzinfo,
    filters: dict[str, str | None],
    excluded_projects: tuple[str, ...],
    shared_projects: tuple[str, ...] | None = None,
) -> tuple[str, list[str]]:
    """Build SQL predicates from validated filter values and the publication allowlist."""
    predicates = []
    values = []
    start, end = date_bounds
    # A wide timestamp index traversal can fetch almost every event page in
    # random order. A scan is substantially cheaper for these reports.
    is_wide = start is None or end is None or (end - start).days >= 90
    timestamp_column = "+timestamp" if is_wide else "timestamp"
    for operator, point in zip((">=", "<"), date_bounds):
        if point is not None:
            timestamp = datetime.combine(point, time.min, zone).astimezone(timezone.utc)
            predicates.append(f"{timestamp_column} {operator} ?")
            values.append(timestamp.isoformat(timespec="microseconds"))

    for name in ("adapter", "provider", "model", "project", "session", "subagent", "weekday", "hour"):
        value = filters.get(name)
        if value is not None:
            expression = f"bucket(timestamp, '{name}')" if name in ("weekday", "hour") else name
            predicates.append(f"{expression} = ?")
            values.append(value)

    if excluded_projects:
        slots = ", ".join("?" for _ in excluded_projects)
        predicates.append(f"(project IS NULL OR project NOT IN ({slots}))")
        values.extend(excluded_projects)

    if shared_projects is not None:
        slots = ", ".join("?" for _ in shared_projects)
        predicates.append(f"project IN ({slots})" if shared_projects else "0")
        values.extend(shared_projects)

    return (" WHERE " + " AND ".join(predicates) if predicates else ""), values


def _metrics_sql() -> str:
    """Keep missing values visible even when some records carry the metric."""
    return ", ".join(
        f"SUM({metric}) AS {metric}, COUNT({metric}) AS {metric}_known"
        for metric in _METRICS
    )


def _aggregate(row: sqlite3.Row) -> dict[str, Any]:
    """Expose every metric alongside its coverage and event granularity."""
    total = row["total"]
    days = row["active_days"]
    weeks = row["active_weeks"]
    return {
        "records": row["records"], "responses": row["responses"], "usage_events": row["usage_events"],
        "sessions": row["sessions"], "active_days": days, "subagent_sessions": row["subagent_sessions"],
        "tokens_per_active_day": total / days if total is not None and days else None,
        "tokens_per_active_week": total / weeks if total is not None and weeks else None,
        "tokens": {metric: row[metric] for metric in _METRICS},
        "known_records": {metric: row[f"{metric}_known"] for metric in _METRICS},
        "cache_read_ratio": row["cache_read_ratio"], "first": row["first"], "last": row["last"],
    }


def _request_cost(row: sqlite3.Row, rate: dict[str, Any]) -> tuple[Decimal, Decimal]:
    """Rate a request when each charged component and its applicable rate are known."""
    inputs = row["input"], row["cache_read"], row["cache_write"]
    output = row["output"]
    if any(value is None for value in (*inputs, output)):
        raise ValueError("Missing token accounting")

    ordinary, cached, written = inputs
    long_context = rate.get("long_context", {})
    if long_context and sum(inputs) > long_context["over_input"]:
        applicable = {**rate, **long_context}
    else:
        applicable = rate

    def price(field: str, quantity: int) -> Decimal:
        """Apply an available unit price only when the component was used."""
        if quantity == 0:
            return Decimal(0)
        amount = Decimal(str(applicable[field]))
        if not amount.is_finite() or amount < 0:
            raise ValueError("Invalid rate")
        return quantity * amount

    write_cost = Decimal(0)
    if written:
        durations = applicable.get("write_durations")
        if durations:
            counters = json.loads(row["source_counters"])
            portions = [(price_key, counters.get(counter_key)) for counter_key, price_key in durations.items()]
            if any(quantity is None for _, quantity in portions) or sum(quantity for _, quantity in portions) != written:
                raise ValueError("Unknown cache retention")
            write_cost = sum((price(price_key, quantity) for price_key, quantity in portions), Decimal(0))
        else:
            write_cost = price("cache_write", written)

    cost = price("input", ordinary) + price("output", output) + price("cache_read", cached) + write_cost
    savings = price("input", cached + written) - price("cache_read", cached) - write_cost
    return cost / 1_000_000, savings / 1_000_000


def _price_records(
    database: sqlite3.Connection,
    condition: str,
    parameters: list[str],
    rates: list[dict[str, Any]],
    pricing_date: str | None,
    group: str | None,
    zone: tzinfo,
) -> dict[str, Any]:
    """Apply dated per-million USD rates to rows having complete applicable counters."""
    priced = 0
    unpriced = 0
    subtotals: dict[str | None, tuple[Decimal, Decimal]] = {}
    model_rates: dict[tuple[object, object], list[dict[str, Any]]] = {}
    for rate in rates:
        model_rates.setdefault((rate.get("provider"), rate.get("model")), []).append(rate)

    for row in database.execute(
        f"SELECT *, date(timestamp) AS usage_date FROM events{condition}", parameters,
    ):
        effective_date = pricing_date or row["usage_date"]
        candidates = [
            rate for rate in model_rates.get((row["provider"], row["model"]), [])
            if isinstance(rate.get("from"), str) and rate["from"] <= effective_date and
            (rate.get("until") is None or effective_date < rate["until"])
        ]
        rate = max(candidates, key=lambda entry: entry["from"], default=None)
        if rate is None:
            unpriced += 1
            continue

        try:
            cost, savings = _request_cost(row, rate)
        except (KeyError, InvalidOperation, ValueError):
            unpriced += 1
            continue

        if group in GROUPS[:7]:
            key = _bucket(row["timestamp"], group, zone)
        else:
            key = row[group] if group is not None else None
        current_cost, current_savings = subtotals.get(key, (Decimal(0), Decimal(0)))
        subtotals[key] = (current_cost + cost, current_savings + savings)
        priced += 1

    return {
        "currency": "USD", "priced_records": priced, "unpriced_records": unpriced, "rate_date": pricing_date,
        "estimated_cost": str(sum(cost for cost, _ in subtotals.values())) if priced else None,
        "estimated_cache_savings": str(sum(savings for _, savings in subtotals.values())) if priced else None,
        "groups": [
            {"key": key, "estimated_cost": str(cost), "estimated_cache_savings": str(savings)}
            for key, (cost, savings) in sorted(subtotals.items(), key=lambda pair: str(pair[0]))
        ],
    }


def summarize(
    database: sqlite3.Connection,
    date_bounds: tuple[date | None, date | None],
    zone: tzinfo,
    filters: dict[str, str | None],
    group: str | None = None,
    excluded_projects: tuple[str, ...] = (),
    shared_projects: tuple[str, ...] | None = None,
    rates: list[dict[str, Any]] | None = None,
    pricing_date: str | None = None,
    limit: int = 400,
) -> dict[str, Any]:
    """Summarize observed records over the requested dates and grouping."""
    database.create_function("bucket", 2, lambda stamp, unit: _bucket(stamp, unit, zone), deterministic=True)
    condition, parameters = selection(date_bounds, zone, filters, excluded_projects, shared_projects)
    query = f"""
        WITH selected AS (
            SELECT *,
                CASE WHEN total >= cache_read THEN total - cache_read END AS without_cache_read
            FROM events{condition}
        )
        SELECT {{group_key}} COUNT(*) AS records,
            COUNT(CASE WHEN granularity = 'response' THEN 1 END) AS responses,
            COUNT(CASE WHEN granularity = 'usage_event' THEN 1 END) AS usage_events,
            COUNT(DISTINCT adapter || ':' || session) AS sessions,
            COUNT(DISTINCT CASE WHEN subagent THEN adapter || ':' || session END) AS subagent_sessions,
            COUNT(DISTINCT bucket(timestamp, 'day')) AS active_days,
            COUNT(DISTINCT bucket(timestamp, 'week')) AS active_weeks,
            MIN(timestamp) AS first,
            MAX(timestamp) AS last,
            1.0 * SUM(CASE WHEN total >= cache_read THEN cache_read END) /
                NULLIF(SUM(CASE WHEN total >= cache_read THEN total END), 0) AS cache_read_ratio,
            {_metrics_sql()}
        FROM selected
    """
    result = _aggregate(database.execute(query.format(group_key=""), parameters).fetchone())
    result["start"], result["end"] = (point.isoformat() if point else None for point in date_bounds)
    result["timezone"] = str(zone)
    result["period_open"] = date_bounds[1] is None or date_bounds[1] > datetime.now(zone).date()
    result["groups"] = []
    if group is not None and group in GROUPS:
        is_calendar_group = group in GROUPS[:7]
        expression = f"bucket(timestamp, '{group}')" if is_calendar_group else group
        grouped = query.format(group_key=f"{expression} AS group_key,")
        ordering = "group_key" if is_calendar_group else "total DESC, records DESC, group_key"
        rows = database.execute(f"{grouped} GROUP BY group_key ORDER BY {ordering} LIMIT ?", (*parameters, limit + 1))
        groups = [{"key": row["group_key"], **_aggregate(row)} for row in rows]
        result["groups"] = groups[:limit]
        result["groups_truncated"] = len(groups) > limit

    if rates is not None:
        result["pricing"] = (
            _price_records(database, condition, parameters, rates, pricing_date, group, zone)
            if rates else {
                "currency": "USD", "priced_records": 0, "unpriced_records": result["records"],
                "estimated_cost": None, "estimated_cache_savings": None, "groups": [], "rate_date": pricing_date,
            }
        )

    return result


def markdown(summary: dict[str, Any]) -> str:
    """Render a concise usage summary with explicit missing counters."""
    output = ["# Usage Analytics", "", f"Observed records: {summary['records']:,}", "",
              "| Token metric | Count | Records with data |", "|---|---:|---:|"]
    for metric, total in summary["tokens"].items():
        label = f"{total:,}" if total is not None else "—"
        output.append(f"| {metric} | {label} | {summary['known_records'][metric]:,} |")

    if summary["groups"]:
        output.extend(("", "| Group | Total tokens | Observed records |", "|---|---:|---:|"))
        for row in summary["groups"]:
            name = str(row["key"] if row["key"] is not None else "Unknown").replace("|", "\\|")
            total = row["tokens"]["total"]
            output.append(f"| {name} | {total if total is not None else '—'} | {row['records']:,} |")

    pricing = summary.get("pricing")
    if pricing and pricing["estimated_cost"] is not None:
        output.extend(("", f"Estimated API cost: {pricing['currency']} {pricing['estimated_cost']}"))
        if pricing.get("exchange_rate_date"):
            output.append(f"Exchange rate date: {pricing['exchange_rate_date']}")
    return "\n".join(output) + "\n"


def wrapped(
    database: sqlite3.Connection,
    date_bounds: tuple[date | None, date | None],
    zone: tzinfo,
    excluded_projects: tuple[str, ...],
    shared_projects: tuple[str, ...] | None,
    rates: list[dict[str, Any]] | None = None,
    pricing_date: str | None = None,
) -> dict[str, Any]:
    """Build a report from the same aggregates the daily analytics view uses."""
    summary = summarize(database, date_bounds, zone, {}, excluded_projects=excluded_projects,
                        shared_projects=shared_projects)
    condition, parameters = selection(date_bounds, zone, {}, excluded_projects, shared_projects)

    def series(axis: str) -> list[dict[str, Any]]:
        """Compute only the measures needed by Wrapped's charts and rankings."""
        is_calendar = axis in GROUPS[:7]
        expression = f"bucket(timestamp, '{axis}')" if is_calendar else axis
        ordering = "key" if is_calendar else "total DESC, records DESC, key LIMIT 10"
        rows = database.execute(f"""
            SELECT {expression} AS key, SUM(total) AS total, COUNT(*) AS records
            FROM events{condition} GROUP BY key ORDER BY {ordering}
        """, parameters)
        return [dict(row) for row in rows]

    breakdowns = {axis: series(axis) for axis in ("day", "week", "month", "model", "hour")}
    previous = None
    streak = 0
    longest_streak = 0
    for row in breakdowns["day"]:
        day = date.fromisoformat(row["key"])
        streak = streak + 1 if previous is not None and day - previous == timedelta(days=1) else 1
        longest_streak = max(streak, longest_streak)
        previous = day

    overview = {key: value for key, value in summary.items() if key not in ("groups", "period_open")}
    public = shared_projects is not None
    if public:
        overview.pop("first")
        overview.pop("last")

    report: dict[str, Any] = {
        "schema_version": 1, "visibility": "public" if public else "private",
        "overview": overview, "longest_streak_days": longest_streak,
        "ranking_metric": "total_tokens", "months": breakdowns["month"], "models": breakdowns["model"],
        "hours": breakdowns["hour"],
    }
    monthly_models = database.execute(f"""
        WITH model_usage AS (
            SELECT bucket(timestamp, 'month') AS month, model, SUM(total) AS tokens
            FROM events{condition}
            GROUP BY month, model
        ), ranked AS (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY month ORDER BY tokens DESC, model) AS position
            FROM model_usage WHERE model IS NOT NULL AND tokens IS NOT NULL
        )
        SELECT month, model, tokens FROM ranked WHERE position = 1 ORDER BY month
    """, parameters)
    report["leading_models_by_month"] = [dict(row) for row in monthly_models]
    for axis in ("day", "week", "month"):
        candidates = [row for row in breakdowns[axis] if row["total"] is not None]
        report[f"peak_{axis}"] = max(candidates, key=lambda row: row["total"], default=None)

    if not public:
        report["projects"] = series("project")
        longest = database.execute(f"""
            SELECT MIN(timestamp) AS first, MAX(timestamp) AS last,
                  (julianday(MAX(timestamp)) - julianday(MIN(timestamp))) * 86400.0 AS seconds
            FROM events{condition}
            {"AND" if condition else "WHERE"} session IS NOT NULL
            GROUP BY adapter, session HAVING COUNT(*) > 1
            ORDER BY seconds DESC, first, adapter, session LIMIT 1
        """, parameters).fetchone()
        report["longest_observed_session_span"] = dict(longest) if longest is not None else None
        if rates:
            report["pricing"] = _price_records(database, condition, parameters, rates, pricing_date, None, zone)

    return report


def wrapped_html(report: dict[str, Any]) -> str:
    """Produce a standalone, responsive report with native section navigation."""
    total = report["overview"]["tokens"]["total"]
    token_label = f"{total:,}" if total is not None else "—"
    overview = report["overview"]
    period = html.escape(f"{overview['start']} → {overview['end']} · {overview['timezone']}")
    pricing = report.get("pricing")
    cost_summary = ""
    if report["visibility"] == "private" and pricing and pricing["estimated_cost"] is not None:
        estimate = Decimal(pricing["estimated_cost"])
        precision = 0 if pricing["currency"] == "JPY" else 2
        amount = html.escape(f"{pricing['currency']} {estimate:,.{precision}f}")
        cost_summary = f"<p>Estimated API cost: {amount}</p>"
        if pricing.get("exchange_rate_date"):
            cost_summary += f"<p>Exchange rate date: {html.escape(pricing['exchange_rate_date'])}</p>"
    months = report["months"]
    maximum = max((row["total"] or 0 for row in months), default=0)
    bars = "".join(
        f"<li><span>{html.escape(row['key'])}</span><meter min='0' max='{maximum or 1}' "
        f"value='{row['total'] or 0}'></meter><strong>{row['total'] if row['total'] is not None else '—'}</strong></li>"
        for row in months
    )
    models = "".join(
        f"<li>{html.escape(str(row['key'] or 'Unknown'))} · {row['total'] if row['total'] is not None else '—'}</li>"
        for row in report["models"]
    )
    evolution = "".join(
        f"<li>{html.escape(row['month'])} · {html.escape(row['model'])}</li>"
        for row in report.get("leading_models_by_month", [])
    )
    milestones = "".join(
        f"<li><time>{html.escape(row['date'])}</time> · {html.escape(row['title'])}</li>"
        for row in report.get("milestones", [])
    )
    milestone_section = (
        f"<section id='milestones'><h2>Milestones</h2><ul>{milestones}</ul></section>" if milestones else ""
    )
    commits = "".join(
        f"<li>{html.escape(row['project'])} · {row['commits']} commits</li>"
        for row in report.get("git_activity", {}).get("projects", [])
    )
    git_section = f"<section id='git'><h2>Local Git activity</h2><ul>{commits}</ul></section>" if commits else ""
    return f"""<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>ADF Development Wrapped</title>
<style>
body{{margin:0;background:#101a24;color:#e7eef5;font:1rem system-ui,sans-serif}}
main{{max-width:55rem;margin:auto;padding:clamp(1rem,5vw,4rem)}}
nav{{display:flex;gap:1.1rem;flex-wrap:wrap}}a{{color:#8de2c4}}
section{{min-height:60vh;padding:2rem 0;border-bottom:1px solid #43566a}}
h1{{font-size:clamp(2.5rem,10vw,6rem);line-height:1.02}}h2{{font-size:2rem}}
.number{{font-size:clamp(2rem,8vw,5rem);color:#8de2c4;overflow-wrap:anywhere}}
ul{{padding:0;list-style:none}}li{{margin:.65rem 0}}
.months li{{display:grid;grid-template-columns:auto 1fr auto;gap:.7rem;align-items:center}}
meter{{width:100%;height:1.4rem}}strong{{font-variant-numeric:tabular-nums}}
</style>
<main><nav><a href="#overview">Overview</a><a href="#months">Timeline</a><a href="#models">Models</a></nav>
<section id="overview"><h1>Development Wrapped</h1><p>{period}</p>
<strong class="number">{token_label}</strong><p>Observed tokens</p>
<p>{overview['active_days']} active days · {report['longest_streak_days']} days in the longest streak</p>
{cost_summary}</section>
<section id="months"><h2>Month by month</h2><ul class="months">{bars}</ul></section>
<section id="models"><h2>Models by total tokens</h2><ol>{models}</ol>
<h3>Leading model by month</h3><ol>{evolution}</ol></section>{milestone_section}{git_section}</main></html>
"""
