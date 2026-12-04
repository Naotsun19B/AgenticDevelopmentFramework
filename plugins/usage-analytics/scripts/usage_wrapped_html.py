"""Render Development Wrapped as a standalone English or Japanese HTML document.

The document needs no network access. Styles are inline, and the optional motion script is
allowed by a Content-Security-Policy hash instead of permitting inline scripts in general.
Every value read from a report is escaped before it reaches the markup.
"""

from __future__ import annotations

import base64
import hashlib
import re
from collections.abc import Callable, Mapping
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
from html import escape
from pathlib import Path
from typing import Any, Final

LANGUAGES: Final = ("en", "ja")

# Template, styles and motion script are kept beside this module so that they stay readable.
_RESOURCES: Final = Path(__file__).resolve().parent

# Units for compact numbers, largest first. Japanese groups digits by ten thousands.
_COMPACT_UNITS: Final = {
    "en": (("T", 10**12), ("B", 10**9), ("M", 10**6), ("K", 10**3)),
    "ja": (("兆", 10**12), ("億", 10**8), ("万", 10**4)),
}

# Placeholders are replaced in a single pass, so report data that looks like one is never expanded.
_PLACEHOLDER: Final = re.compile(r"@@([A-Z_]+)@@")


def _escape(value: Any) -> str:
    """Escape a value for both element content and quoted attributes."""
    return escape(str(value), quote=True)


def _number(value: Any) -> str:
    """Format a count with digit grouping, or a dash when it is unavailable."""
    return ("—" if value is None else f"{value:,}")


def _share(part: Any, total: Any) -> str:
    """Format a part of a total as a percentage, or a dash when it cannot be computed."""
    return ("—" if part is None or not total else f"{part / total:.1%}")


def _money(value: Any, currency: str) -> str:
    """Format a decimal amount with the currency code; yen has no minor unit."""
    if value is None:
        return "—"

    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        return "—"
    if not amount.is_finite():
        return "—"

    precision = (0 if currency == "JPY" else 2)
    return f"{currency} {amount:,.{precision}f}"


def _resource(name: str) -> str:
    """Read a presentation resource with normalized line endings.

    The motion script's CSP hash must match the text the browser parses, and HTML parsing turns
    CRLF into LF, so the text is always read with universal newlines.
    """
    return (_RESOURCES / name).read_text(encoding="utf-8")


class _Renderer:
    """Render the repeated fragments of one document in its language."""

    def __init__(self, language: str) -> None:
        # Output language, one of LANGUAGES.
        self.language = language

    def text(self, english: str, japanese: str) -> str:
        """Choose the string for this document's language."""
        return (japanese if self.language == "ja" else english)

    def compact(self, value: Any) -> str:
        """Shorten a large count with the units readers of this language expect."""
        if value is None:
            return "—"

        for unit, scale in _COMPACT_UNITS[self.language]:
            if abs(value) >= scale:
                return f"{value / scale:,.2f}".rstrip("0").rstrip(".") + unit
        return _number(value)

    def tokens(self, value: Any, is_short: bool = False) -> str:
        """Describe a token count, compact or exact."""
        if value is None:
            return "—"

        amount = (self.compact(value) if is_short else _number(value))
        return amount + self.text(" tokens", " トークン")

    def name(self, value: Any) -> str:
        """Return a display name, or a placeholder when the source did not report one."""
        return (str(value) if value is not None and value != "" else self.text("Unknown", "不明"))

    def stat(self, label: str, value: Any, detail: str = "") -> str:
        """Render one labeled statistic card."""
        return (
            f'<div class="stat"><span>{_escape(label)}</span><strong>{_escape(_number(value))}</strong>'
            f"<small>{_escape(detail)}</small></div>"
        )

    def empty(self, english: str, japanese: str) -> str:
        """Render the note shown in place of a chart without data."""
        return f'<p class="empty">{_escape(self.text(english, japanese))}</p>'

    def ranking(
        self,
        rows: list[dict[str, Any]],
        total: Any,
        label: str,
        name_for: Callable[[Any], str] | None = None,
        unranked_rows: tuple[dict[str, Any], ...] = (),
    ) -> str:
        """Render ranked rows with bars relative to the largest row and shares of the total.

        ``name_for`` turns a row key into its display name; by default the key itself is shown.
        ``unranked_rows`` follow the ranking in a separate list without place numbers, for totals
        such as unclassified usage that are not candidates for a place.
        """
        if not rows and not unranked_rows:
            return self.empty("No observed records for this breakdown.", "この内訳の記録はありません。")

        display_name = name_for or self.name
        maximum = max((row.get("total") or 0 for row in (*rows, *unranked_rows)), default=0)

        def row_html(place: str, row: dict[str, Any]) -> str:
            value = row.get("total")
            width = (100 * value / maximum if maximum and value is not None else 0)
            return (
                f'<li class="rank-row"><span class="rank-no">{place}</span><div class="rank-main">'
                f'<div class="rank-label"><strong>{_escape(display_name(row.get("key")))}</strong>'
                f'<span title="{_escape(self.tokens(value))}">{_escape(self.compact(value))}</span></div>'
                f'<div class="track"><i style="--w:{width:.4f}%"></i></div></div>'
                f'<span class="rank-share">{_escape(_share(value, total))}</span></li>'
            )

        ranked = "".join(row_html(f"{index + 1:02}", row) for index, row in enumerate(rows))
        unranked = "".join(row_html("—", row) for row in unranked_rows)
        caption = self.text("Share of observed total", "記録された総量に占める割合")
        lists = (f'<ol class="ranking">{ranked}</ol>' if ranked else "")
        if unranked:
            lists += f'<ul class="ranking unranked">{unranked}</ul>'
        return f'<p class="muted">{_escape(label)} · {caption}</p>{lists}'

    def months(self, rows: list[dict[str, Any]]) -> str:
        """Render monthly totals as columns, marking the busiest month."""
        if not rows:
            return self.empty("No monthly records available.", "月別の記録はありません。")

        maximum = max((row.get("total") or 0 for row in rows), default=0)
        bars = []
        for row in rows:
            value = row.get("total")
            key = self.name(row.get("key"))
            height = (100 * value / maximum if maximum and value is not None else 0)
            bar_class = ("bar peak" if maximum and value == maximum else "bar")
            if value is None:
                bar_class += " unknown"
            bars.append(
                f'<div class="month-col" title="{_escape(key)}: {_escape(self.tokens(value))}">'
                f'<span class="bar-value">{_escape(self.compact(value))}</span>'
                f'<div class="bar-slot"><div class="{bar_class}" style="--h:{height:.5f}%"></div></div>'
                f'<span class="bar-label">{_escape(key)}</span></div>'
            )
        note = self.text(
            "Observed months only · Heights relative to the highest observed month · — = unavailable",
            "記録のある月のみ表示 · 棒の高さは最大の月を基準 · — は取得不可",
        )
        return (
            f'<div class="chart-scroll"><div class="month-chart" style="--count:{len(rows)}">{"".join(bars)}'
            f'</div></div><p class="muted">{note}</p>'
        )

    def hours(self, rows: list[dict[str, Any]]) -> str:
        """Render all 24 local hours, drawing hours without data as dotted placeholders."""
        if not rows:
            return self.empty("No hourly records available.", "時間帯別の記録はありません。")

        totals = {str(row.get("key")): row.get("total") for row in rows}
        maximum = max((value or 0 for value in totals.values()), default=0)
        bars = []
        for hour in range(24):
            key = f"{hour:02d}"
            value = totals.get(key)
            height = (100 * value / maximum if maximum and value is not None else 0)
            bar_class = "hour-bar"
            if maximum and value == maximum:
                bar_class += " hour-peak"
            if value is None:
                bar_class += " unknown"
            bars.append(
                f'<div class="hour" title="{key}:00 · {_escape(self.tokens(value))}"><div class="hour-slot">'
                f'<i class="{bar_class}" style="--h:{height:.5f}%"></i></div><span>{key}</span></div>'
            )
        note = self.text(
            "Tokens grouped by local response/event hour, not elapsed working time. Hover to inspect values; "
            "dotted bars indicate unavailable or unobserved hours.",
            "応答・利用イベントの現地時刻別のトークン数。実際の稼働時間ではありません。"
            "棒にカーソルを合わせると詳細を表示。点線は未観測または取得不可。",
        )
        return f'<div class="chart-scroll"><div class="hours">{"".join(bars)}</div></div><p class="muted">{note}</p>'


class _Chapters:
    """Collect numbered chapters and the navigation links that point at them."""

    def __init__(self, overview_label: str) -> None:
        # Navigation entries as (anchor, label); the hero section comes first.
        self.navigation: list[tuple[str, str]] = [("top", overview_label)]

        # Rendered chapter sections in display order.
        self.sections: list[str] = []

    def add(self, anchor: str, label: str, heading: str, body: str, style_class: str = "") -> None:
        """Append a chapter. The heading is trusted markup; the label is escaped."""
        self.navigation.append((anchor, label))
        number = len(self.sections) + 1
        self.sections.append(
            f'<section id="{anchor}" class="chapter {style_class}"><div class="chapter-meta">'
            f'<span>{number:02} / {_escape(label)}</span><span class="chapter-mark">ADF<span>✳</span></span></div>'
            f"<h2>{heading}</h2>{body}</section>"
        )


def _period_label(overview: dict[str, Any], renderer: _Renderer) -> tuple[str, str]:
    """Return the report title and its period, shown with an inclusive end date."""
    start, end = overview.get("start"), overview.get("end")
    fallback = renderer.text("Period review", "期間レポート")
    try:
        first_day, end_day = date.fromisoformat(start), date.fromisoformat(end)
    except (TypeError, ValueError):
        exclusive_note = renderer.text(" (end exclusive)", "（終了日を含まない）")
        return fallback, f'{start or "—"} — {end or "—"}{exclusive_note}'

    is_calendar_year = (
        first_day.month == first_day.day == end_day.month == end_day.day == 1 and
        end_day.year == first_day.year + 1
    )
    title = (str(first_day.year) if is_calendar_year else fallback)
    return title, f"{first_day.isoformat()} — {(end_day - timedelta(days=1)).isoformat()}"


def _tokens_chapter(chapters: _Chapters, renderer: _Renderer, overview: dict[str, Any]) -> str:
    """Add the token breakdown chapter and return the formatted cache read ratio."""
    text = renderer.text
    tokens = overview["tokens"]
    known = overview.get("known_records", {})
    records = overview.get("records")
    breakdown = (
        (text("Total", "合計"), "total"),
        (text("Input", "通常入力"), "input"),
        (text("Output", "出力"), "output"),
        (text("Cache read", "キャッシュ読み込み"), "cache_read"),
        (text("Cache write", "キャッシュ書き込み"), "cache_write"),
        (text("Reasoning", "推論"), "reasoning"),
        (text("Without cache read", "読み込み除外"), "without_cache_read"),
    )
    metrics = "".join(
        f'<tr><th scope="row">{label}</th><td>{_escape(_number(tokens.get(key)))}</td>'
        f"<td>{_escape(_number(known.get(key)))} / {_escape(_number(records))}</td></tr>"
        for label, key in breakdown
    )
    ratio = overview.get("cache_read_ratio")
    ratio_label = ("—" if ratio is None else f"{ratio:.1%}")
    ring = ""
    if ratio is not None:
        ring = (
            f'<div class="ring" style="--p:{max(0, min(100, ratio * 100)):.5f}%"><div>'
            f'<strong>{_escape(ratio_label)}</strong><small>{text("cache read", "キャッシュ読み込み")}</small></div></div>'
        )
    without_cache_read = tokens.get("without_cache_read")
    body = (
        f'<div class="split"><div><div class="display">{_escape(renderer.compact(without_cache_read))}</div>'
        f'<p class="lede">{text("Tokens excluding cache reads", "キャッシュ読み込みを除いたトークン")}</p>'
        f'<p class="muted">{_escape(renderer.tokens(without_cache_read))} · '
        + text(
            "Cached context is still counted in the total; these metrics are not a measure of productivity.",
            "総量にはキャッシュ読み込みも含まれます。利用量は生産性そのものを示す指標ではありません。",
        )
        + f'</p></div>{ring}</div><div class="table-wrap"><table><thead><tr><th>{text("Metric", "指標")}</th>'
        f'<th>{text("Tokens", "トークン数")}</th><th>{text("Records with data", "取得済み記録数")}</th></tr></thead>'
        f'<tbody>{metrics}</tbody></table></div><p class="muted">'
        + text(
            "Counters may overlap (including reasoning). Missing values are not zero; "
            "partial coverage is shown per metric.",
            "推論などの指標には重複があり得ます。欠損値はゼロではありません。指標ごとに取得済み記録数を表示しています。",
        )
        + "</p>"
    )
    chapters.add(
        "tokens", text("Token anatomy", "トークンの内訳"),
        text("Not all tokens<br>are created equal.", "トークンの中身を<br>のぞいてみよう。"), body, "chapter-violet",
    )
    return ratio_label


def _timeline_chapter(chapters: _Chapters, renderer: _Renderer, report: dict[str, Any]) -> None:
    """Add monthly totals with the busiest day, week and month."""
    text = renderer.text
    peaks = []
    for axis, label in (
        ("day", text("Peak day", "最多利用日")),
        ("week", text("Peak week", "最多利用週")),
        ("month", text("Peak month", "最多利用月")),
    ):
        peak = report.get(f"peak_{axis}") or {}
        peaks.append(
            f'<div class="stat"><span>{label}</span><strong>{_escape(renderer.compact(peak.get("total")))}</strong>'
            f'<small>{_escape(peak.get("key") or "—")} · {_escape(renderer.tokens(peak.get("total")))}</small></div>'
        )
    chapters.add(
        "timeline", text("Timeline", "利用量の推移"), text("A year in motion.", "駆け抜けた、<br>AIとの一年。"),
        renderer.months(report.get("months", [])) + '<div class="stats three">' + "".join(peaks) + "</div>",
        "chapter-light",
    )


def _models_chapter(chapters: _Chapters, renderer: _Renderer, report: dict[str, Any], total: Any) -> None:
    """Add the model ranking, led by the most used model, and the leading model of each month."""
    text = renderer.text
    models = report.get("models", [])
    best = next((row for row in models if row.get("total") is not None), None)
    lead = ""
    if best is not None:
        lead = (
            f'<div class="winner"><span>01 / {text("Most used by observed total tokens", "総トークン数で最も利用したモデル")}'
            f'</span><strong>{_escape(renderer.name(best.get("key")))}</strong>'
            f'<div>{_escape(renderer.tokens(best.get("total"), True))} · {_escape(_share(best.get("total"), total))} '
            f'{text("of total", "（総量比）")}</div></div>'
        )
    evolution = "".join(
        f'<li><time>{_escape(row.get("month") or "—")}</time><span>{_escape(renderer.name(row.get("model")))}</span>'
        f'<strong>{_escape(renderer.compact(row.get("tokens")))}</strong></li>'
        for row in report.get("leading_models_by_month", [])
    )
    monthly = (
        f'<h3>{text("Leading model by month", "月ごとの最多利用モデル")}</h3><ul class="evolution">{evolution}</ul>'
        if evolution
        else ""
    )
    ranking = renderer.ranking(models, total, text("Top reported models by total tokens", "総トークン数による上位モデル"))
    chapters.add(
        "models", text("Model roster", "モデルランキング"), text("Meet your AI roster.", "今年の相棒たち。"),
        lead + ranking + monthly,
    )


def _projects_chapter(
    chapters: _Chapters,
    renderer: _Renderer,
    report: dict[str, Any],
    total: Any,
    project_names: Mapping[str, str],
) -> None:
    """Add the private project ranking, naming only the projects that may be published.

    A document can leave the machine, so a project outside ``project_names`` is shown with a
    private label instead of its name or identifier, which may itself be a readable name.
    """
    text = renderer.text

    def project_name(key: Any) -> str:
        if key is None:
            return text("Unclassified", "未分類")
        return project_names.get(str(key)) or text("Private project", "非公開")

    # Reports saved before unclassified usage was kept apart may rank it among the projects.
    rows = report.get("projects", [])
    classified = [row for row in rows if row.get("key") is not None]
    unclassified = tuple(row for row in rows if row.get("key") is None)
    ranking = renderer.ranking(
        classified,
        total,
        text("Top reported projects by total tokens", "総トークン数による上位プロジェクト"),
        project_name,
        unclassified,
    )
    note = text(
        "Only projects allowed in public reports are shown by name; other projects are labeled private.",
        "公開用レポートへの掲載が許可されているプロジェクトのみ、名前を表示しています。それ以外は「非公開」と表示しています。",
    )
    chapters.add(
        "projects", text("Projects", "プロジェクト"), text("Where the tokens went.", "どんな開発に<br>力を注いだ？"),
        f'{ranking}<p class="muted">{note}</p>', "chapter-light",
    )


def _rhythm_chapter(chapters: _Chapters, renderer: _Renderer, report: dict[str, Any], is_private: bool) -> None:
    """Add activity counts, the longest private session span and the hourly pattern."""
    text = renderer.text
    overview = report["overview"]
    cards = "".join(
        renderer.stat(text(english, japanese), value, text(english_detail, japanese_detail))
        for english, japanese, value, english_detail, japanese_detail in (
            ("Active days", "活動日数", overview.get("active_days"), "Days with imported observations", "記録がある日数"),
            (
                "Longest streak", "最長連続活動日数", report.get("longest_streak_days"),
                "Consecutive observed days", "記録が連続した日数",
            ),
            ("Sessions", "セッション数", overview.get("sessions"), "Distinct reported sessions", "重複を除いたセッション"),
            (
                "Response records", "応答記録", overview.get("responses"),
                "Response-granularity records", "応答単位の記録",
            ),
            ("Usage events", "利用イベント", overview.get("usage_events"), "Event-granularity records", "イベント単位の記録"),
            (
                "Subagent sessions", "サブエージェント", overview.get("subagent_sessions"),
                "Distinct reported subagent sessions", "重複を除いたサブエージェントセッション",
            ),
        )
    )
    span = ((report.get("longest_observed_session_span") or {}).get("seconds") if is_private else None)
    span_card = ""
    if span is not None:
        span_card = (
            f'<div class="stat"><span>{text("Longest observed session span", "最長セッションの観測間隔")}</span>'
            f'<strong>{span / 3600:,.1f} {text("h", "時間")}</strong>'
            f'<small>{text("Elapsed first-to-last event, not active time", "最初と最後の記録の間隔。実稼働時間ではありません。")}'
            "</small></div>"
        )
    hours_heading = f'{text("24 hours of activity", "24時間の活動パターン")} · {_escape(overview.get("timezone", ""))}'
    chapters.add(
        "rhythm", text("Activity rhythm", "活動リズム"), text("Find your rhythm.", "あなたの開発リズム。"),
        f'<div class="stats three">{cards}{span_card}</div><h3>{hours_heading}</h3>'
        + renderer.hours(report.get("hours", [])),
        "chapter-violet",
    )


def _cost_chapter(chapters: _Chapters, renderer: _Renderer, pricing: dict[str, Any]) -> None:
    """Add the hypothetical API bill of a private report."""
    text = renderer.text
    currency = pricing.get("currency", "USD")
    unpriced = _number(pricing.get("unpriced_records"))
    priced = renderer.stat(
        text("Priced records", "料金換算済み記録"), pricing.get("priced_records"),
        text(f"{unpriced} unpriced records", f"換算対象外: {unpriced} 件"),
    )
    rate_date = pricing.get("rate_date") or text("Usage-date rates / unspecified", "利用日別料金 / 未指定")
    exchange_date = pricing.get("exchange_rate_date") or text("Not supplied", "情報なし")
    body = (
        f'<p class="eyebrow">{text("Estimated API equivalent · Not actual spend", "推定API料金 · 実際の支払額ではありません")}</p>'
        f'<div class="display cost">{_escape(_money(pricing.get("estimated_cost"), currency))}</div>'
        f'<div class="stats two"><div class="stat"><span>{text("Estimated cache savings", "キャッシュによる推定削減額")}</span>'
        f'<strong>{_escape(_money(pricing.get("estimated_cache_savings"), currency))}</strong>'
        f'<small>{text("For priced records only", "料金換算できた記録のみ")}</small></div>{priced}</div>'
        f'<p class="muted">{text("Rate date:", "料金基準日:")} {_escape(rate_date)} · '
        f'{text("Exchange rate date:", "為替基準日:")} {_escape(exchange_date)}<br>'
        + text(
            "Hypothetical standard API rates. Incomplete pricing is excluded; this is not a subscription invoice.",
            "標準API料金で仮想的に計算しています。換算できない記録は除外しており、サブスクリプションの請求額ではありません。",
        )
        + "</p>"
    )
    chapters.add(
        "cost", text("API equivalent", "API料金換算"), text("The hypothetical bill.", "もしAPI従量課金<br>だったなら。"),
        body, "chapter-light",
    )


def _private_story_chapters(chapters: _Chapters, renderer: _Renderer, report: dict[str, Any]) -> None:
    """Add user-entered milestones and local Git activity, which only private reports carry."""
    text = renderer.text
    if report.get("milestones"):
        items = "".join(
            f'<li><time>{_escape(row.get("date"))}</time><strong>{_escape(row.get("title"))}</strong></li>'
            for row in report["milestones"]
        )
        chapters.add(
            "milestones", text("Milestones", "マイルストーン"), text("More than numbers.", "数字にはない、<br>一年の記憶。"),
            f'<ul class="events">{items}</ul>',
        )

    repositories = report.get("git_activity", {}).get("projects")
    if repositories:
        items = "".join(
            f'<li><strong>{_escape(row.get("project"))}</strong>'
            f'<span>{_escape(_number(row.get("commits")))} {text("commits", "コミット")}</span></li>'
            for row in repositories
        )
        note = text(
            "Local Git commit counts are not a measure of AI authorship or productivity.",
            "ローカルGitのコミット数はAIによる実装量や生産性そのものを示すものではありません。",
        )
        chapters.add(
            "git", text("Git activity", "Gitの活動"), text("A record of building.", "積み重ねた開発の記録。"),
            f'<ul class="events git">{items}</ul><p class="muted">{note}</p>',
        )


def wrapped_html(
    report: dict[str, Any],
    language: str = "en",
    *,
    is_animated: bool = True,
    project_names: Mapping[str, str] | None = None,
) -> str:
    """Render a schema version 1 Wrapped report as one self-contained HTML document.

    Private-only chapters (projects, session span, pricing, milestones and Git activity) are
    rendered only for private reports, even if a public report happens to carry those fields.
    ``project_names`` maps the IDs of projects allowed in public reports to their display names;
    every other project is labeled private, which is also what happens when it is omitted.
    """
    if language not in LANGUAGES:
        raise ValueError(f"language must be one of {', '.join(LANGUAGES)}")

    renderer = _Renderer(language)
    text = renderer.text
    overview = report["overview"]
    total = overview["tokens"].get("total")
    is_private = report.get("visibility") == "private"
    title, period = _period_label(overview, renderer)
    if is_private and overview.get("first") and overview.get("last"):
        observed = (
            text("Observed timestamps (UTC or source offset): ", "記録された時刻（UTCまたは元のオフセット）: ")
            + f"{overview['first']} — {overview['last']}"
        )
    else:
        observed = text(
            "Only imported observations are represented; coverage may be incomplete.",
            "取り込んだ記録のみを対象としています。履歴に欠落がある可能性があります。",
        )

    chapters = _Chapters(text("Overview", "概要"))
    ratio_label = _tokens_chapter(chapters, renderer, overview)
    _timeline_chapter(chapters, renderer, report)
    _models_chapter(chapters, renderer, report, total)
    if is_private and "projects" in report:
        _projects_chapter(chapters, renderer, report, total, project_names or {})
    _rhythm_chapter(chapters, renderer, report, is_private)
    if is_private and report.get("pricing"):
        _cost_chapter(chapters, renderer, report["pricing"])
    if is_private:
        _private_story_chapters(chapters, renderer, report)

    style = _resource("wrapped.css")
    motion_script = ""
    motion_policy = ""
    motion_button = ""
    if is_animated:
        script = _resource("wrapped_motion.js")
        digest = base64.b64encode(hashlib.sha256(script.encode("utf-8")).digest()).decode("ascii")
        style += _resource("wrapped_motion.css")
        motion_script = f"<script>{script}</script>"
        motion_policy = f"; script-src 'sha256-{digest}'"
        motion_button = (
            f'<button class="motion-toggle" type="button" hidden aria-pressed="true">{text("Motion", "アニメーション")}'
            "</button>"
        )

    values = {
        "LANG": language,
        "TITLE": _escape(title),
        "PERIOD": _escape(period),
        "ZONE": _escape(overview.get("timezone", "")),
        "VISIBILITY": (
            text("PRIVATE REPORT", "個人用レポート")
            if is_private
            else text("PUBLIC REPORT", "公開用レポート")
        ),
        "TOTAL": _escape(renderer.compact(total)),
        "EXACT": _escape(renderer.tokens(total)),
        "DAYS": _escape(_number(overview.get("active_days"))),
        "RECORDS": _escape(_number(overview.get("records"))),
        "RATIO": _escape(ratio_label),
        "OBSERVED": _escape(observed),
        "NAV": "".join(f'<a href="#{anchor}">{_escape(label)}</a>' for anchor, label in chapters.navigation),
        "CHAPTERS": "".join(chapters.sections),
        "NAV_LABEL": text("Report sections", "レポートの目次"),
        "HERO": text("Your year<br>in <em>AI.</em>", "あなたと<em>AI</em>の<br>一年間。"),
        "OBSERVED_LABEL": text("Observed tokens", "記録された総トークン数"),
        "RECORD_NOTE": text(" across imported records", "（取り込み済み記録）"),
        "SCROLL": text("Scroll to explore ↓", "スクロールして振り返る ↓"),
        "ACTIVE_DAYS": text("Active days", "活動日数"),
        "RECORD_LABEL": text("Observed records", "記録件数"),
        "CACHE_LABEL": text("Cache read ratio", "キャッシュ読み込み率"),
        "FOOTNOTE": text(
            "Report period is inclusive on screen (source end date is exclusive). Observed activity may be "
            "incomplete. ADF does not measure productivity or actual subscription spend here.",
            "画面上の期間は終了日を含みます（元データの終了日は排他的）。記録には欠落がある可能性があります。"
            "ADFは生産性や実際の契約料金を計測していません。",
        ),
        "STYLE": style,
        "MOTION_CSP": motion_policy,
        "MOTION_BUTTON": motion_button,
        "MOTION_SCRIPT": motion_script,
    }
    return _PLACEHOLDER.sub(lambda match: values[match.group(1)], _resource("wrapped_template.html"))
