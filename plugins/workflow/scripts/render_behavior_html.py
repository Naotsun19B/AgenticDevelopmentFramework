#!/usr/bin/env python3
"""Render a workflow Behavior.md into a single self-contained HTML review page.

The renderer is *structure aware*: it recognises the section layout defined in
plugins/workflow/lib/behavior-doc.md and gives each section a dedicated
presentation (scenario steppers, branch/error cards, scope chips, history
table). Headings that do not match the template still render, through a generic
markdown fallback, and are reported as warnings.

The output is deterministic - it depends only on the input document, so
regenerating an unchanged Behavior.md produces a byte-identical Behavior.html and never
shows up as noise in git.

Usage:
    python render_behavior_html.py <path/to/Behavior.md> [-o <output.html>] [--no-mermaid]
"""

from __future__ import annotations

import argparse
import html
import re
import sys
from pathlib import Path

MERMAID_CDN = "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js"

# --------------------------------------------------------------------------
# Inline markdown
# --------------------------------------------------------------------------

# Underscore emphasis is deliberately unsupported: identifiers such as
# render_behavior_html.py or depends_on appear in these documents and would be
# mangled by it.
_INLINE_RE = re.compile(
    r"(?P<code_fence>`+)(?P<code>.+?)(?P=code_fence)"
    r"|!\[(?P<img_alt>[^\]]*)\]\((?P<img_src>[^)\s]+)\)"
    r"|\[(?P<link_text>[^\]]+)\]\((?P<link_href>[^)\s]+)\)"
    r"|\*\*(?P<strong>.+?)\*\*"
    r"|~~(?P<strike>.+?)~~"
    r"|\*(?P<em>[^*\s](?:.*?[^*\s])?)\*",
    re.DOTALL,
)

_SAFE_HREF_RE = re.compile(r"^(?:https?:|mailto:|#|\.{0,2}/|[A-Za-z0-9._-]+(?:/|$))")


def _safe_href(raw: str) -> str:
    """Allow only hrefs that cannot execute script."""
    return raw if _SAFE_HREF_RE.match(raw) else "#"


def render_inline(text: str) -> str:
    out = []
    pos = 0
    for match in _INLINE_RE.finditer(text):
        out.append(html.escape(text[pos:match.start()]))
        if match.group("code") is not None:
            out.append(f"<code>{html.escape(match.group('code').strip())}</code>")
        elif match.group("img_src") is not None:
            src = html.escape(_safe_href(match.group("img_src")), quote=True)
            alt = html.escape(match.group("img_alt"), quote=True)
            out.append(f'<img src="{src}" alt="{alt}">')
        elif match.group("link_href") is not None:
            href = html.escape(_safe_href(match.group("link_href")), quote=True)
            out.append(f'<a href="{href}">{render_inline(match.group("link_text"))}</a>')
        elif match.group("strong") is not None:
            out.append(f"<strong>{render_inline(match.group('strong'))}</strong>")
        elif match.group("strike") is not None:
            out.append(f"<del>{render_inline(match.group('strike'))}</del>")
        else:
            out.append(f"<em>{render_inline(match.group('em'))}</em>")
        pos = match.end()
    out.append(html.escape(text[pos:]))
    return "".join(out)


def strip_inline(text: str) -> str:
    """Plain-text form of an inline string, for heuristics and attributes."""
    text = re.sub(r"`+(.+?)`+", r"\1", text, flags=re.DOTALL)
    text = re.sub(r"!?\[([^\]]*)\]\([^)\s]+\)", r"\1", text)
    text = re.sub(r"\*\*(.+?)\*\*", r"\1", text, flags=re.DOTALL)
    text = re.sub(r"~~(.+?)~~", r"\1", text, flags=re.DOTALL)
    text = re.sub(r"\*(.+?)\*", r"\1", text, flags=re.DOTALL)
    return text.strip()


# --------------------------------------------------------------------------
# Block markdown
# --------------------------------------------------------------------------

_FENCE_RE = re.compile(r"^(?P<indent>\s*)(?P<fence>```+|~~~+)(?P<info>[^`]*)$")
_HEADING_RE = re.compile(r"^(?P<hashes>#{1,6})\s+(?P<text>.*)$")
_LIST_ITEM_RE = re.compile(r"^(?P<indent>[ \t]*)(?P<marker>[-*+]|\d+[.)])[ \t]+(?P<body>.*)$")
_HR_RE = re.compile(r"^\s*(?:-{3,}|\*{3,}|_{3,})\s*$")
_TABLE_SEP_RE = re.compile(r"^\s*\|?(?:\s*:?-{2,}:?\s*\|)+\s*:?-{2,}:?\s*\|?\s*$")
_QUOTE_RE = re.compile(r"^\s*>\s?(.*)$")

_diagram_counter = [0]


def _indent_width(raw: str) -> int:
    """Width of the leading whitespace only."""
    expanded = raw.expandtabs(4)
    return len(expanded) - len(expanded.lstrip(" "))


def _dedent(raw: str, amount: int) -> str:
    expanded = raw.expandtabs(4)
    strip = min(amount, len(expanded) - len(expanded.lstrip(" ")))
    return expanded[strip:]


def _first_content_line(lines: list[str]) -> int:
    for index, line in enumerate(lines):
        if line.strip():
            return index
    return len(lines)


def _render_code(info: str, body: list[str], allow_mermaid: bool) -> str:
    lang = info.strip().split()[0].lower() if info.strip() else ""
    code = "\n".join(body)
    if lang == "mermaid":
        _diagram_counter[0] += 1
        cls = "mermaid" if allow_mermaid else "mermaid mermaid-off"
        return (
            f'<figure class="diagram"><pre class="{cls}" '
            f'id="diagram-{_diagram_counter[0]}">{html.escape(code)}</pre></figure>'
        )
    lang_attr = f' class="language-{html.escape(lang, quote=True)}"' if lang else ""
    return f"<pre class=\"code\"><code{lang_attr}>{html.escape(code, quote=False)}</code></pre>"


def _split_table_row(line: str) -> list[str]:
    stripped = line.strip()
    if stripped.startswith("|"):
        stripped = stripped[1:]
    if stripped.endswith("|"):
        stripped = stripped[:-1]
    return [cell.strip() for cell in stripped.split("|")]


def _render_table(rows: list[str], extra_class: str = "") -> str:
    header = _split_table_row(rows[0])
    body_rows = [_split_table_row(row) for row in rows[2:]]
    cls = f' class="{extra_class}"' if extra_class else ""
    out = [f"<table{cls}><thead><tr>"]
    out.extend(f"<th>{render_inline(cell)}</th>" for cell in header)
    out.append("</tr></thead><tbody>")
    for row in body_rows:
        out.append("<tr>")
        out.extend(f"<td>{render_inline(cell)}</td>" for cell in row)
        out.append("</tr>")
    out.append("</tbody></table>")
    return "".join(out)


def _collect_list_items(lines: list[str], start: int) -> tuple[list[dict], int]:
    items: list[dict] = []
    index = start
    while index < len(lines):
        line = lines[index]
        match = _LIST_ITEM_RE.match(line)
        if match and not _HR_RE.match(line):
            items.append(
                {
                    "indent": _indent_width(match.group("indent")),
                    "ordered": match.group("marker")[-1] in ".)",
                    "lines": [match.group("body")],
                }
            )
            index += 1
            continue
        if not line.strip():
            look = index + 1
            while look < len(lines) and not lines[look].strip():
                look += 1
            follows_list = look < len(lines) and (
                _LIST_ITEM_RE.match(lines[look]) or _indent_width(lines[look]) >= 2
            )
            if items and follows_list:
                items[-1]["lines"].append("")
                index = look
                continue
            break
        if items and _indent_width(line) >= 2:
            items[-1]["lines"].append(_dedent(line, items[-1]["indent"] + 2))
            index += 1
            continue
        break
    return items, index


def _render_list(items: list[dict], pos: int, indent: int, allow_mermaid: bool) -> tuple[str, int]:
    ordered = items[pos]["ordered"]
    entries: list[str] = []
    while pos < len(items) and items[pos]["indent"] >= indent:
        item = items[pos]
        if item["indent"] == indent and item["ordered"] != ordered:
            break
        if item["indent"] > indent:
            nested, pos = _render_list(items, pos, item["indent"], allow_mermaid)
            if entries:
                entries[-1] += nested
            else:
                entries.append(nested)
            continue
        entries.append(render_blocks(item["lines"], allow_mermaid, tight=True))
        pos += 1
    tag = "ol" if ordered else "ul"
    body = "".join(f"<li>{entry}</li>" for entry in entries)
    return f"<{tag}>{body}</{tag}>", pos


def render_blocks(lines: list[str], allow_mermaid: bool = True, tight: bool = False) -> str:
    parts: list[str] = []
    index = 0
    total = len(lines)
    while index < total:
        line = lines[index]
        if not line.strip():
            index += 1
            continue

        fence = _FENCE_RE.match(line)
        if fence:
            marker = fence.group("fence")
            closer = re.compile(rf"^\s*{re.escape(marker[0])}{{{len(marker)},}}\s*$")
            body: list[str] = []
            index += 1
            while index < total and not closer.match(lines[index]):
                body.append(lines[index])
                index += 1
            index += 1
            parts.append(_render_code(fence.group("info"), body, allow_mermaid))
            continue

        if _HR_RE.match(line) and not _LIST_ITEM_RE.match(line):
            parts.append("<hr>")
            index += 1
            continue

        heading = _HEADING_RE.match(line)
        if heading:
            level = min(len(heading.group("hashes")) + 2, 6)
            parts.append(f"<h{level}>{render_inline(heading.group('text').strip())}</h{level}>")
            index += 1
            continue

        if _QUOTE_RE.match(line):
            quoted: list[str] = []
            while index < total and (_QUOTE_RE.match(lines[index]) or lines[index].strip()):
                match = _QUOTE_RE.match(lines[index])
                if not match:
                    break
                quoted.append(match.group(1))
                index += 1
            parts.append(f"<blockquote>{render_blocks(quoted, allow_mermaid)}</blockquote>")
            continue

        if "|" in line and index + 1 < total and _TABLE_SEP_RE.match(lines[index + 1]):
            rows = [lines[index], lines[index + 1]]
            index += 2
            while index < total and "|" in lines[index] and lines[index].strip():
                rows.append(lines[index])
                index += 1
            parts.append(_render_table(rows))
            continue

        if _LIST_ITEM_RE.match(line):
            items, index = _collect_list_items(lines, index)
            cursor = 0
            while cursor < len(items):
                rendered, cursor = _render_list(items, cursor, items[cursor]["indent"], allow_mermaid)
                parts.append(rendered)
            continue

        paragraph: list[str] = []
        while index < total and lines[index].strip():
            candidate = lines[index]
            if paragraph and (
                _FENCE_RE.match(candidate)
                or _HEADING_RE.match(candidate)
                or _LIST_ITEM_RE.match(candidate)
                or _QUOTE_RE.match(candidate)
                or _HR_RE.match(candidate)
            ):
                break
            paragraph.append(candidate.strip())
            index += 1
        parts.append(f"<p>{render_inline(' '.join(paragraph))}</p>")

    if tight and len(parts) == 1 and parts[0].startswith("<p>") and parts[0].endswith("</p>"):
        return parts[0][3:-4]
    return "".join(parts)


# --------------------------------------------------------------------------
# Document model
# --------------------------------------------------------------------------

_SECTION_RE = re.compile(r"^##\s+(?:(?P<number>\d+)\.\s*)?(?P<title>.+?)\s*$")
_SUBSECTION_RE = re.compile(r"^###\s+(?P<title>.+?)\s*$")
_META_RE = re.compile(r"^\*\*(?P<key>[^*]+)\*\*\s*[:：]\s*(?P<value>.*)$")
_FIELD_RE = re.compile(r"^[-*]\s+\*\*(?P<key>[^*]+)\*\*\s*[:：]\s*(?P<value>.*)$")
_INLINE_FIELD_RE = re.compile(r"^\*\*(?P<key>[^*]+)\*\*\s*[:：]?\s*(?P<value>.*)$")

# Section number -> (slot, keywords that confirm the mapping)
_KNOWN_SECTIONS = {
    "1": ("overview", ("できること", "概要")),
    "2": ("audience", ("利用者", "ユーザー")),
    "3": ("scenarios", ("基本の流れ", "流れ")),
    "4": ("branches", ("条件", "変わる")),
    "5": ("errors", ("うまくいかない", "失敗")),
    "6": ("scope", ("やらないこと", "スコープ")),
    "7": ("history", ("改訂記録", "履歴")),
}

_USER_ACTORS = ("ユーザー", "利用者", "開発者", "運用者", "管理者", "オペレーター")
_SYSTEM_ACTORS = ("システム", "サーバー", "アプリ", "エディタ", "ツール", "スクリプト", "CLI", "Claude")


class Section:
    def __init__(self, number: str | None, title: str, lines: list[str]):
        self.number = number
        self.title = title
        self.lines = lines
        self.slot = "generic"
        self.anchor = ""
        self.entries: list[tuple[str, str]] = []  # (anchor, label) for the TOC


def parse_document(text: str) -> tuple[str, dict[str, str], list[Section], list[str]]:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    title = ""
    meta: dict[str, str] = {}
    sections: list[Section] = []
    warnings: list[str] = []

    index = 0
    while index < len(lines) and not lines[index].startswith("## "):
        line = lines[index]
        if not title and line.startswith("# "):
            title = line[2:].strip()
        else:
            match = _META_RE.match(line.strip())
            if match:
                meta[match.group("key").strip()] = match.group("value").strip()
        index += 1

    current: Section | None = None
    for line in lines[index:]:
        match = _SECTION_RE.match(line)
        if match:
            current = Section(match.group("number"), match.group("title"), [])
            sections.append(current)
            continue
        if current is not None:
            current.lines.append(line)

    for position, section in enumerate(sections):
        section.anchor = f"sec-{position}"
        if section.number and section.number in _KNOWN_SECTIONS:
            slot, keywords = _KNOWN_SECTIONS[section.number]
            if any(keyword in section.title for keyword in keywords):
                section.slot = slot
            else:
                warnings.append(
                    f"見出し「{section.number}. {section.title}」は "
                    f"テンプレートの {section.number} 番（{keywords[0]}）と一致しないため素の描画にしました"
                )
        elif "位置付け" in section.title:
            section.slot = "note"
        else:
            label = f"{section.number}. {section.title}" if section.number else section.title
            warnings.append(f"見出し「{label}」はテンプレート外のため素の描画にしました")

    if not title:
        warnings.append("先頭の `# 見出し` が見つかりませんでした")

    return title, meta, sections, warnings


def split_subsections(lines: list[str]) -> tuple[list[str], list[tuple[str, list[str]]]]:
    """Split a section body into (lead lines, [(subsection title, lines)])."""
    lead: list[str] = []
    subsections: list[tuple[str, list[str]]] = []
    current: tuple[str, list[str]] | None = None
    in_fence = False
    fence_marker = ""
    for line in lines:
        fence = _FENCE_RE.match(line)
        if fence and not in_fence:
            in_fence, fence_marker = True, fence.group("fence")
        elif in_fence and re.match(rf"^\s*{re.escape(fence_marker[0])}{{{len(fence_marker)},}}\s*$", line):
            in_fence = False
        if not in_fence:
            match = _SUBSECTION_RE.match(line)
            if match:
                current = (match.group("title"), [])
                subsections.append(current)
                continue
        if current is None:
            lead.append(line)
        else:
            current[1].append(line)
    return lead, subsections


def extract_fields(lines: list[str]) -> tuple[list[tuple[str, str]], list[str]]:
    """Pull `- **key**: value` / `**key**: value` pairs out of a block."""
    fields: list[tuple[str, str]] = []
    rest: list[str] = []
    for line in lines:
        match = _FIELD_RE.match(line.strip()) or _INLINE_FIELD_RE.match(line.strip())
        if match and match.group("value").strip():
            fields.append((match.group("key").strip(), match.group("value").strip()))
        else:
            rest.append(line)
    return fields, rest


def top_level_items(lines: list[str]) -> list[dict]:
    """Top-level list items of a block, with deeper items folded back into them."""
    start = _first_content_line(lines)
    if start >= len(lines):
        return []
    items, _ = _collect_list_items(lines, start)
    if not items:
        return []
    base = items[0]["indent"]
    grouped: list[dict] = []
    for item in items:
        if item["indent"] > base and grouped:
            marker = "1." if item["ordered"] else "-"
            body = item["lines"]
            grouped[-1]["lines"].append(f"  {marker} {body[0]}")
            grouped[-1]["lines"].extend(f"    {line}" for line in body[1:])
            continue
        grouped.append({"lines": list(item["lines"]), "ordered": item["ordered"]})
    return grouped


def _actor_class(text: str) -> str:
    plain = strip_inline(text)
    if any(plain.startswith(actor) for actor in _USER_ACTORS):
        return "step-user"
    if any(plain.startswith(actor) for actor in _SYSTEM_ACTORS):
        return "step-system"
    return "step-neutral"


# --------------------------------------------------------------------------
# Section renderers
# --------------------------------------------------------------------------


def render_note(section: Section, allow_mermaid: bool) -> str:
    body = render_blocks(section.lines, allow_mermaid)
    return (
        f'<details class="doc-note"><summary>{html.escape(section.title)}</summary>'
        f"{body}</details>"
    )


def render_overview(section: Section, allow_mermaid: bool) -> str:
    lead, subsections = split_subsections(section.lines)
    parts = [render_blocks(lead, allow_mermaid)] if lead and any(l.strip() for l in lead) else []
    for title, body in subsections:
        if "ひとこと" in title or "サマリー" in title:
            summary = render_blocks(body, allow_mermaid, tight=True)
            parts.append(f'<p class="lead">{summary}</p>')
            continue
        if "導入前" in title or "課題" in title:
            fields, rest = extract_fields(body)
            mapped = {key: value for key, value in fields}
            before = mapped.get("導入前") or mapped.get("Before") or mapped.get("before")
            after = mapped.get("導入後") or mapped.get("After") or mapped.get("after")
            if before and after:
                parts.append(
                    '<div class="ba-grid">'
                    f'<div class="ba-card ba-before"><span class="ba-label">導入前</span>'
                    f"<div>{render_inline(before)}</div></div>"
                    '<div class="ba-arrow" aria-hidden="true">→</div>'
                    f'<div class="ba-card ba-after"><span class="ba-label">導入後</span>'
                    f"<div>{render_inline(after)}</div></div></div>"
                )
                if any(line.strip() for line in rest):
                    parts.append(render_blocks(rest, allow_mermaid))
                continue
        parts.append(f"<h3>{render_inline(title)}</h3>")
        parts.append(render_blocks(body, allow_mermaid))
    return "".join(parts)


def render_audience(section: Section, allow_mermaid: bool) -> str:
    fields, rest = extract_fields(section.lines)
    parts = []
    if fields:
        tiles = "".join(
            f'<div class="tile"><span class="tile-label">{render_inline(key)}</span>'
            f"<div class=\"tile-body\">{render_inline(value)}</div></div>"
            for key, value in fields
        )
        parts.append(f'<div class="tile-grid">{tiles}</div>')
    if any(line.strip() for line in rest):
        parts.append(render_blocks(rest, allow_mermaid))
    return "".join(parts)


def render_scenarios(section: Section, allow_mermaid: bool) -> str:
    lead, subsections = split_subsections(section.lines)
    parts = [render_blocks(lead, allow_mermaid)] if any(line.strip() for line in lead) else []
    for position, (title, body) in enumerate(subsections):
        anchor = f"{section.anchor}-{position}"
        tag, _, name = title.partition(":")
        if not name:
            tag, _, name = title.partition("：")
        tag, name = (tag.strip(), name.strip()) if name else ("", title.strip())
        section.entries.append((anchor, strip_inline(title)))

        flow_lines: list[str] = []
        other: list[str] = []
        fields: list[tuple[str, str]] = []
        collecting_flow = False
        for line in body:
            stripped = line.strip()
            match = _INLINE_FIELD_RE.match(stripped)
            if match:
                key = match.group("key").strip()
                value = match.group("value").strip()
                if "フロー" in key or "手順" in key:
                    collecting_flow = True
                    continue
                collecting_flow = False
                if value:
                    fields.append((key, value))
                    continue
            if collecting_flow:
                if stripped or flow_lines:
                    flow_lines.append(line)
                continue
            other.append(line)

        mapped = dict(fields)
        card = [f'<article class="scenario" id="{anchor}">']
        badge = f'<span class="scenario-tag">{html.escape(tag)}</span>' if tag else ""
        card.append(f"<h3>{badge}{render_inline(name)}</h3>")
        for key in ("前提", "条件"):
            if key in mapped:
                card.append(
                    f'<div class="cond"><span class="cond-label">{html.escape(key)}</span>'
                    f"<div>{render_inline(mapped.pop(key))}</div></div>"
                )
        steps = top_level_items(flow_lines)
        if steps:
            card.append('<ol class="steps">')
            for number, item in enumerate(steps, start=1):
                text = render_blocks(item["lines"], allow_mermaid, tight=True)
                cls = _actor_class(" ".join(item["lines"]))
                card.append(
                    f'<li class="{cls}"><span class="step-num">{number}</span>'
                    f'<div class="step-body">{text}</div></li>'
                )
            card.append("</ol>")
        elif flow_lines and any(line.strip() for line in flow_lines):
            card.append(render_blocks(flow_lines, allow_mermaid))
        for key, value in mapped.items():
            cls = "result" if "結果" in key else "cond"
            card.append(
                f'<div class="{cls}"><span class="cond-label">{html.escape(key)}</span>'
                f"<div>{render_inline(value)}</div></div>"
            )
        if any(line.strip() for line in other):
            card.append(f'<div class="extra">{render_blocks(other, allow_mermaid)}</div>')
        card.append("</article>")
        parts.append("".join(card))
    return "".join(parts)


def render_cases(section: Section, allow_mermaid: bool, variant: str) -> str:
    lead, subsections = split_subsections(section.lines)
    parts = [render_blocks(lead, allow_mermaid)] if any(line.strip() for line in lead) else []
    if subsections:
        parts.append(f'<div class="case-grid case-{variant}">')
        for position, (title, body) in enumerate(subsections):
            anchor = f"{section.anchor}-{position}"
            section.entries.append((anchor, strip_inline(title)))
            fields, rest = extract_fields(body)
            card = [f'<article class="case" id="{anchor}"><h3>{render_inline(title)}</h3>']
            if fields:
                card.append('<dl class="case-fields">')
                for key, value in fields:
                    card.append(f"<dt>{render_inline(key)}</dt><dd>{render_inline(value)}</dd>")
                card.append("</dl>")
            if any(line.strip() for line in rest):
                card.append(render_blocks(rest, allow_mermaid))
            card.append("</article>")
            parts.append("".join(card))
        parts.append("</div>")
    return "".join(parts)


def render_scope(section: Section, allow_mermaid: bool) -> str:
    top = top_level_items(section.lines)
    if not top:
        return render_blocks(section.lines, allow_mermaid)
    chips = "".join(
        '<li class="scope-item"><span class="scope-badge">除外</span>'
        f'<div>{render_blocks(item["lines"], allow_mermaid, tight=True)}</div></li>'
        for item in top
    )
    return f'<ul class="scope-list">{chips}</ul>'


def render_history(section: Section, allow_mermaid: bool) -> str:
    lines = [line for line in section.lines]
    for index, line in enumerate(lines):
        if "|" in line and index + 1 < len(lines) and _TABLE_SEP_RE.match(lines[index + 1]):
            rows = [lines[index], lines[index + 1]]
            cursor = index + 2
            while cursor < len(lines) and "|" in lines[cursor] and lines[cursor].strip():
                rows.append(lines[cursor])
                cursor += 1
            before = render_blocks(lines[:index], allow_mermaid) if any(l.strip() for l in lines[:index]) else ""
            after = render_blocks(lines[cursor:], allow_mermaid) if any(l.strip() for l in lines[cursor:]) else ""
            table = _render_table(rows, extra_class="history")
            toggle = (
                '<div class="history-bar">'
                '<button type="button" class="ghost-button" data-history-toggle>並び順を反転</button>'
                "</div>"
            )
            return before + toggle + table + after
    return render_blocks(section.lines, allow_mermaid)


_RENDERERS = {
    "note": lambda section, mermaid: render_note(section, mermaid),
    "overview": lambda section, mermaid: render_overview(section, mermaid),
    "audience": lambda section, mermaid: render_audience(section, mermaid),
    "scenarios": lambda section, mermaid: render_scenarios(section, mermaid),
    "branches": lambda section, mermaid: render_cases(section, mermaid, "branch"),
    "errors": lambda section, mermaid: render_cases(section, mermaid, "error"),
    "scope": lambda section, mermaid: render_scope(section, mermaid),
    "history": lambda section, mermaid: render_history(section, mermaid),
}


# --------------------------------------------------------------------------
# Page assembly
# --------------------------------------------------------------------------

_STATUS_CLASSES = (
    ("完成", "done"),
    ("実装中", "wip"),
    ("承認済み", "approved"),
    ("ドラフト", "draft"),
)

CSS = """
*,*::before,*::after{box-sizing:border-box}
:root{
  color-scheme:light dark;
  --bg:#f6f7f9; --panel:#ffffff; --ink:#1b1f24; --muted:#5c6673; --line:#dfe3e8;
  --accent:#2f6feb; --accent-soft:#e8f0fe; --user:#2f6feb; --system:#7a52c6;
  --warn:#b45309; --warn-soft:#fdf3e3; --danger:#c0392b; --danger-soft:#fdeceb;
  --ok:#1f8a52; --ok-soft:#e7f6ee; --code:#f2f3f5; --shadow:0 1px 2px rgba(20,25,35,.06),0 6px 16px rgba(20,25,35,.06);
  --radius:12px; --maxw:920px;
}
html[data-theme="dark"]{
  --bg:#14171c; --panel:#1c2027; --ink:#e6e9ee; --muted:#9aa4b1; --line:#2c323b;
  --accent:#6f9bff; --accent-soft:#1e2a44; --user:#6f9bff; --system:#b295f0;
  --warn:#e0a33c; --warn-soft:#33291a; --danger:#f08a80; --danger-soft:#39221f;
  --ok:#63c48d; --ok-soft:#1b2f24; --code:#232830; --shadow:none;
}
html,body{margin:0;padding:0}
body{
  background:var(--bg); color:var(--ink); font-size:15.5px; line-height:1.8;
  font-family:"Segoe UI","Hiragino Kaku Gothic ProN","Yu Gothic UI",Meiryo,system-ui,sans-serif;
  -webkit-font-smoothing:antialiased;
}
.layout{display:grid; grid-template-columns:280px minmax(0,1fr); gap:32px; max-width:1280px; margin:0 auto; padding:0 24px}
.sidebar{position:sticky; top:0; align-self:start; height:100vh; overflow-y:auto; padding:28px 0 40px}
.side-head{font-size:12px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); margin:0 0 10px}
.filter{width:100%; padding:8px 11px; border:1px solid var(--line); border-radius:8px; background:var(--panel); color:var(--ink); font:inherit; font-size:13.5px; margin-bottom:14px}
.filter:focus{outline:2px solid var(--accent); outline-offset:1px}
.toc{list-style:none; margin:0; padding:0; font-size:14px}
.toc a{display:block; padding:5px 10px; border-left:2px solid transparent; color:var(--muted); text-decoration:none; border-radius:0 6px 6px 0}
.toc a:hover{background:var(--accent-soft); color:var(--ink)}
.toc a.active{border-left-color:var(--accent); color:var(--accent); background:var(--accent-soft); font-weight:600}
.toc .toc-sub a{padding-left:24px; font-size:13px}
.toc-sub{list-style:none; margin:0 0 6px; padding:0}
.toc li.hidden{display:none}
main{padding:36px 0 96px; min-width:0}
.doc-head{background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:26px 30px; box-shadow:var(--shadow); margin-bottom:26px}
.doc-head h1{margin:0 0 14px; font-size:27px; line-height:1.4; letter-spacing:.01em}
.meta{display:flex; flex-wrap:wrap; gap:8px 18px; margin:0; font-size:13.5px; color:var(--muted)}
.meta div{display:flex; gap:6px; align-items:center}
.meta b{font-weight:600; color:var(--muted)}
.badge{display:inline-block; padding:2px 11px; border-radius:999px; font-size:12.5px; font-weight:700; border:1px solid transparent}
.badge.draft{background:var(--warn-soft); color:var(--warn); border-color:currentColor}
.badge.approved{background:var(--accent-soft); color:var(--accent); border-color:currentColor}
.badge.wip{background:var(--ok-soft); color:var(--ok); border-color:currentColor}
.badge.done{background:var(--ok-soft); color:var(--ok); border-color:currentColor}
.theme-toggle{position:absolute; top:18px; right:24px; border:1px solid var(--line); background:var(--panel); color:var(--muted); border-radius:8px; padding:6px 12px; font:inherit; font-size:12.5px; cursor:pointer}
.theme-toggle:hover{color:var(--ink); border-color:var(--accent)}
.warnbox{border:1px solid var(--warn); background:var(--warn-soft); color:var(--warn); border-radius:var(--radius); padding:14px 18px; margin-bottom:24px; font-size:13.5px}
.warnbox b{display:block; margin-bottom:6px}
.warnbox ul{margin:0; padding-left:20px}
section.spec{background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:26px 30px; margin-bottom:22px; box-shadow:var(--shadow); scroll-margin-top:20px}
section.spec>h2{margin:0 0 18px; font-size:19px; display:flex; align-items:baseline; gap:10px; padding-bottom:12px; border-bottom:1px solid var(--line)}
section.spec>h2 .num{color:var(--accent); font-variant-numeric:tabular-nums; font-size:15px; font-weight:700}
h3{font-size:16px; margin:22px 0 10px}
p{margin:0 0 12px}
a{color:var(--accent)}
ul,ol{margin:0 0 12px; padding-left:22px}
li{margin:3px 0}
code{background:var(--code); border-radius:5px; padding:1px 5px; font-size:.9em; font-family:"Cascadia Mono",Consolas,"Courier New",monospace}
pre.code{background:var(--code); border:1px solid var(--line); border-radius:10px; padding:14px 16px; overflow-x:auto; margin:0 0 14px}
pre.code code{background:none; padding:0; font-size:13px; line-height:1.6}
blockquote{margin:0 0 14px; padding:2px 16px; border-left:3px solid var(--line); color:var(--muted)}
table{border-collapse:collapse; width:100%; margin:0 0 14px; font-size:14px}
th,td{border:1px solid var(--line); padding:8px 12px; text-align:left; vertical-align:top}
th{background:var(--accent-soft); font-weight:600}
hr{border:none; border-top:1px solid var(--line); margin:20px 0}
.lead{font-size:18px; line-height:1.75; font-weight:600; margin:0 0 18px; padding-left:14px; border-left:4px solid var(--accent)}
.ba-grid{display:grid; grid-template-columns:1fr auto 1fr; gap:14px; align-items:stretch; margin:0 0 16px}
.ba-card{border:1px solid var(--line); border-radius:10px; padding:14px 16px; background:var(--bg)}
.ba-before{border-left:4px solid var(--muted)}
.ba-after{border-left:4px solid var(--ok)}
.ba-label{display:block; font-size:11.5px; letter-spacing:.09em; text-transform:uppercase; color:var(--muted); margin-bottom:6px; font-weight:700}
.ba-arrow{align-self:center; color:var(--muted); font-size:22px}
.tile-grid{display:grid; grid-template-columns:repeat(auto-fit,minmax(210px,1fr)); gap:12px; margin-bottom:14px}
.tile{border:1px solid var(--line); border-radius:10px; padding:14px 16px; background:var(--bg)}
.tile-label{display:block; font-size:12px; color:var(--accent); font-weight:700; margin-bottom:5px}
.doc-note{border:1px dashed var(--line); border-radius:10px; padding:10px 16px; margin-bottom:22px; color:var(--muted); font-size:14px; background:var(--panel)}
.doc-note summary{cursor:pointer; font-weight:600; color:var(--ink)}
.doc-note[open]{padding-bottom:4px}
article.scenario{border:1px solid var(--line); border-radius:10px; padding:20px 22px; margin-bottom:16px; background:var(--bg); scroll-margin-top:20px}
article.scenario h3{margin:0 0 14px; display:flex; align-items:center; gap:10px; flex-wrap:wrap; font-size:16.5px}
.scenario-tag{background:var(--accent); color:#fff; border-radius:6px; padding:2px 10px; font-size:12.5px; font-weight:700}
.cond,.result{display:flex; gap:12px; align-items:flex-start; padding:9px 13px; border-radius:8px; background:var(--panel); border:1px solid var(--line); margin-bottom:12px; font-size:14.5px}
.result{border-left:4px solid var(--ok)}
.cond{border-left:4px solid var(--muted)}
.cond-label{flex:0 0 auto; font-size:12px; font-weight:700; color:var(--muted); padding-top:2px; min-width:3.6em}
.steps{list-style:none; counter-reset:none; margin:0 0 12px; padding:0; position:relative}
.steps::before{content:""; position:absolute; left:13px; top:14px; bottom:14px; width:2px; background:var(--line)}
.steps>li{position:relative; display:flex; gap:14px; align-items:flex-start; padding:6px 0; margin:0}
.step-num{flex:0 0 28px; height:28px; border-radius:50%; display:grid; place-items:center; font-size:13px; font-weight:700; background:var(--panel); border:2px solid var(--line); color:var(--muted); z-index:1}
.step-user>.step-num{border-color:var(--user); color:var(--user)}
.step-system>.step-num{border-color:var(--system); color:var(--system)}
.step-body{padding-top:2px; min-width:0}
.step-body p:last-child{margin-bottom:0}
.legend{display:flex; gap:16px; font-size:12.5px; color:var(--muted); margin:0 0 16px}
.legend span{display:flex; align-items:center; gap:6px}
.dot{width:10px; height:10px; border-radius:50%; border:2px solid var(--muted)}
.dot.user{border-color:var(--user)} .dot.system{border-color:var(--system)}
.extra{margin-top:10px; padding-top:10px; border-top:1px dashed var(--line)}
.case-grid{display:grid; grid-template-columns:repeat(auto-fit,minmax(310px,1fr)); gap:14px}
article.case{border:1px solid var(--line); border-radius:10px; padding:16px 18px; background:var(--bg); scroll-margin-top:20px}
article.case h3{margin:0 0 10px; font-size:15.5px}
.case-branch article.case{border-left:4px solid var(--accent)}
.case-error article.case{border-left:4px solid var(--danger); background:var(--danger-soft)}
.case-fields{margin:0; display:grid; grid-template-columns:auto 1fr; gap:6px 14px; font-size:14.5px}
.case-fields dt{font-weight:700; color:var(--muted); font-size:12.5px; padding-top:3px}
.case-fields dd{margin:0}
.scope-list{list-style:none; margin:0; padding:0; display:grid; gap:8px}
.scope-item{display:flex; gap:12px; align-items:flex-start; border:1px solid var(--line); border-radius:8px; padding:10px 14px; background:var(--bg); color:var(--muted)}
.scope-badge{flex:0 0 auto; font-size:11.5px; font-weight:700; border:1px solid var(--muted); border-radius:5px; padding:1px 8px; margin-top:2px}
.history-bar{display:flex; justify-content:flex-end; margin-bottom:8px}
.ghost-button{border:1px solid var(--line); background:var(--panel); color:var(--muted); border-radius:8px; padding:5px 12px; font:inherit; font-size:12.5px; cursor:pointer}
.ghost-button:hover{color:var(--ink); border-color:var(--accent)}
table.history td:first-child{white-space:nowrap; font-variant-numeric:tabular-nums}
figure.diagram{margin:0 0 16px; padding:16px; border:1px solid var(--line); border-radius:10px; background:var(--bg); overflow-x:auto}
pre.mermaid{margin:0; font-family:"Cascadia Mono",Consolas,monospace; font-size:13px; line-height:1.6; white-space:pre; color:var(--muted)}
pre.mermaid[data-processed]{text-align:center; color:inherit; font-family:inherit}
.hidden{display:none}
footer.foot{max-width:var(--maxw); color:var(--muted); font-size:12.5px; padding:8px 0 40px}
@media (max-width:960px){
  .layout{grid-template-columns:minmax(0,1fr); gap:0}
  .sidebar{position:static; height:auto; padding:20px 0 0}
  .toc{display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}
  .ba-grid{grid-template-columns:1fr}
  .ba-arrow{transform:rotate(90deg)}
}
@media print{
  .sidebar,.theme-toggle,.history-bar,.filter{display:none}
  .layout{display:block; padding:0}
  section.spec,article.scenario,article.case{box-shadow:none; break-inside:avoid}
  body{background:#fff; font-size:11pt}
}
"""

JS = """
(function(){
  var root=document.documentElement;
  var stored=null;
  try{stored=localStorage.getItem('behavior-theme')}catch(e){}
  function apply(mode){
    if(mode==='auto'){
      var dark=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;
      root.setAttribute('data-theme',dark?'dark':'light');
    }else{
      root.setAttribute('data-theme',mode);
    }
    root.setAttribute('data-theme-mode',mode);
    var button=document.querySelector('[data-theme-toggle]');
    if(button){button.textContent={auto:'テーマ: 自動',light:'テーマ: ライト',dark:'テーマ: ダーク'}[mode];}
  }
  apply(stored||'auto');
  document.addEventListener('click',function(event){
    var toggle=event.target.closest('[data-theme-toggle]');
    if(toggle){
      var order=['auto','light','dark'];
      var next=order[(order.indexOf(root.getAttribute('data-theme-mode'))+1)%order.length];
      try{localStorage.setItem('behavior-theme',next)}catch(e){}
      apply(next);
      return;
    }
    var historyToggle=event.target.closest('[data-history-toggle]');
    if(historyToggle){
      var body=document.querySelector('table.history tbody');
      if(body){Array.prototype.slice.call(body.rows).reverse().forEach(function(row){body.appendChild(row)});}
    }
  });

  var filter=document.querySelector('.filter');
  if(filter){
    filter.addEventListener('input',function(){
      var needle=filter.value.trim().toLowerCase();
      document.querySelectorAll('.toc li').forEach(function(item){
        var link=item.querySelector('a');
        var text=(link?link.textContent:'').toLowerCase();
        var childMatch=Array.prototype.some.call(item.querySelectorAll('a'),function(a){
          return a.textContent.toLowerCase().indexOf(needle)>=0;
        });
        item.classList.toggle('hidden',needle!=='' && text.indexOf(needle)<0 && !childMatch);
      });
    });
  }

  var links={};
  document.querySelectorAll('.toc a').forEach(function(link){links[link.getAttribute('href').slice(1)]=link});
  var targets=document.querySelectorAll('section.spec,article.scenario,article.case');
  if(window.IntersectionObserver&&targets.length){
    var observer=new IntersectionObserver(function(entries){
      entries.forEach(function(entry){
        var link=links[entry.target.id];
        if(!link)return;
        if(entry.isIntersecting){
          document.querySelectorAll('.toc a.active').forEach(function(a){a.classList.remove('active')});
          link.classList.add('active');
        }
      });
    },{rootMargin:'-10% 0px -75% 0px',threshold:0});
    targets.forEach(function(target){if(target.id)observer.observe(target)});
  }
})();
"""

MERMAID_INIT = """
(function(){
  if(!window.mermaid)return;
  var dark=document.documentElement.getAttribute('data-theme')==='dark';
  window.mermaid.initialize({startOnLoad:true,securityLevel:'strict',theme:dark?'dark':'default'});
})();
"""


def _status_class(status: str) -> str:
    for keyword, css_class in _STATUS_CLASSES:
        if keyword in status:
            return css_class
    return "draft"


def build_html(
    title: str,
    meta: dict[str, str],
    sections: list[Section],
    warnings: list[str],
    allow_mermaid: bool,
) -> str:
    bodies: list[str] = []
    for section in sections:
        renderer = _RENDERERS.get(section.slot)
        if section.slot == "note":
            bodies.append(renderer(section, allow_mermaid))
            continue
        content = (
            renderer(section, allow_mermaid)
            if renderer
            else render_blocks(section.lines, allow_mermaid)
        )
        if section.slot == "scenarios" and section.entries:
            content = (
                '<p class="legend"><span><i class="dot user"></i>ユーザーの操作</span>'
                '<span><i class="dot system"></i>システムの反応</span></p>' + content
            )
        number = f'<span class="num">{html.escape(section.number)}</span>' if section.number else ""
        bodies.append(
            f'<section class="spec" id="{section.anchor}">'
            f"<h2>{number}{render_inline(section.title)}</h2>{content}</section>"
        )

    toc: list[str] = []
    for section in sections:
        if section.slot == "note":
            continue
        label = f"{section.number}. {section.title}" if section.number else section.title
        entry = [f'<li><a href="#{section.anchor}">{html.escape(label)}</a>']
        if section.entries:
            entry.append('<ul class="toc-sub">')
            entry.extend(
                f'<li><a href="#{anchor}">{html.escape(text)}</a></li>'
                for anchor, text in section.entries
            )
            entry.append("</ul>")
        entry.append("</li>")
        toc.append("".join(entry))

    meta_items = []
    for key, value in meta.items():
        if "ステータス" in key:
            rendered = f'<span class="badge {_status_class(value)}">{html.escape(value)}</span>'
        else:
            rendered = render_inline(value)
        meta_items.append(f"<div><b>{html.escape(key)}</b>{rendered}</div>")

    warn_html = ""
    if warnings:
        items = "".join(f"<li>{html.escape(message)}</li>" for message in warnings)
        warn_html = (
            '<div class="warnbox"><b>テンプレートとの差異を検出しました</b>'
            f"<ul>{items}</ul>"
            "見出しを lib/behavior-doc.md のテンプレートに合わせると専用レイアウトが適用されます。</div>"
        )

    scripts = f"<script>{JS}</script>"
    if allow_mermaid and _diagram_counter[0]:
        scripts += (
            f'<script src="{MERMAID_CDN}"></script>'
            f"<script>{MERMAID_INIT}</script>"
        )

    doc_title = html.escape(title or "Spec")
    return (
        "<!DOCTYPE html>\n"
        '<html lang="ja" data-theme="light">\n<head>\n'
        '<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{doc_title}</title>\n"
        f"<style>{CSS}</style>\n"
        "</head>\n<body>\n"
        '<button type="button" class="theme-toggle" data-theme-toggle>テーマ: 自動</button>\n'
        '<div class="layout">\n'
        '<nav class="sidebar" aria-label="目次">'
        '<p class="side-head">目次</p>'
        '<input type="search" class="filter" placeholder="セクションを絞り込む" aria-label="セクションを絞り込む">'
        f'<ul class="toc">{"".join(toc)}</ul></nav>\n'
        "<main>\n"
        f'<header class="doc-head"><h1>{render_inline(title)}</h1>'
        f'<div class="meta">{"".join(meta_items)}</div></header>\n'
        f"{warn_html}"
        f"{''.join(bodies)}\n"
        '<footer class="foot">このページは Behavior.md から自動生成されています。'
        "編集するときは Behavior.md を直してください。</footer>\n"
        "</main>\n</div>\n"
        f"{scripts}\n"
        "</body>\n</html>\n"
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Behavior.md を人間向けの単一 HTML ビューに変換する"
    )
    parser.add_argument("behavior", help="Behavior.md の絶対パス")
    parser.add_argument("-o", "--output", help="出力先 HTML（既定: 同ディレクトリの Behavior.html）")
    parser.add_argument(
        "--no-mermaid",
        action="store_true",
        help="Mermaid の CDN 読み込みを埋め込まない（完全オフライン用）",
    )
    parser.add_argument("--quiet", action="store_true", help="成功時に何も出力しない")
    args = parser.parse_args(argv)

    # Warnings are written in Japanese; the Windows console defaults to cp932.
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")

    source = Path(args.behavior)
    if not source.is_file():
        print(f"error: Behavior.md が見つかりません: {source}", file=sys.stderr)
        return 1

    _diagram_counter[0] = 0
    text = source.read_text(encoding="utf-8")
    title, meta, sections, warnings = parse_document(text)
    if not sections:
        print(f"error: `## ` 見出しが 1 つもありません: {source}", file=sys.stderr)
        return 1

    page = build_html(title, meta, sections, warnings, allow_mermaid=not args.no_mermaid)
    destination = Path(args.output) if args.output else source.with_name("Behavior.html")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("w", encoding="utf-8", newline="\n") as handle:
        handle.write(page)

    for message in warnings:
        print(f"warning: {message}", file=sys.stderr)
    if not args.quiet:
        print(f"generated: {destination}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
