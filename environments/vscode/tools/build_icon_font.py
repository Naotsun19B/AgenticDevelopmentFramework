"""Build the icon font the ai-usage-status status bar entries draw their logos from.

A VS Code status bar entry renders text, and the only images it accepts inside
that text are codicons - `$(name)` references into an icon font. There is no
codicon for Claude or for OpenAI, and no way to point a status bar entry at an
SVG file, so the two marks have to be delivered as a font the extension
contributes itself (package.json -> contributes.icons).

Sources are the marks each vendor ships in its own VS Code extension. They
identify those very products in a personal status bar and are not this
repository's to publish, so neither they nor the font are part of it: the user
copies the two marks (claude.svg, codex.svg) into the local assets folder, this
script writes the font next to them, and the deploy takes the font from there.
An extension built without the font labels its entries with the product names.

Run:
    python -m pip install --target <dir> "fonttools[woff]"
    PYTHONPATH=<dir> python tools/build_icon_font.py [icons folder]

The folder defaults to assets/vscode/ai-usage-status/icons in the framework's
user data area. This only needs re-running when a mark changes.
"""

import os
import sys

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.svgLib.path import SVGPath

# The framework's user data area, and the folder in it that holds the marks and receives the font.
ADF_HOME = os.environ.get('ADF_HOME') or os.path.join(os.path.expanduser('~'), '.adf')
DEFAULT_ICONS = os.path.join(ADF_HOME, 'assets', 'vscode', 'ai-usage-status', 'icons')
ICONS = (sys.argv[1] if len(sys.argv) > 1 else DEFAULT_ICONS)
OUTPUT = os.path.join(ICONS, 'ai-usage.woff')

UNITS_PER_EM = 1000
# Both marks are drawn on a 24x24 viewBox.
VIEWBOX = 24
# Cap height of the surrounding UI text, near enough. Sizing the glyph to this
# rather than to the full em is what keeps the logo from towering over "5h".
GLYPH_HEIGHT = 720
# Lift off the baseline so the mark sits optically centred against the digits.
# The first cut sat 2px low in the status bar, so the nudge below is expressed in
# rendered pixels and converted here: em units are what the font stores, but
# "how far off does it look" is only ever answered in pixels.
NUDGE_PX = 2
ASSUMED_ICON_PX = 14
BASELINE_OFFSET = -40 + round(NUDGE_PX / ASSUMED_ICON_PX * UNITS_PER_EM)
SIDE_BEARING = 60

# Private Use Area. The same codepoints appear in package.json's fontCharacter
# entries; change one, change the other.
GLYPHS = [
    ('claude', 'claude.svg', 0xE900),
    ('codex', 'codex.svg', 0xE901),
]


def main():
    scale = GLYPH_HEIGHT / VIEWBOX
    # SVG grows downwards and fonts grow upwards, hence the negated y scale.
    top = GLYPH_HEIGHT + BASELINE_OFFSET
    width = round(VIEWBOX * scale) + SIDE_BEARING * 2

    order = ['.notdef'] + [name for name, _, _ in GLYPHS]
    charstrings = {'.notdef': T2CharStringPen(width, None).getCharString()}
    for name, source, _ in GLYPHS:
        pen = T2CharStringPen(width, None)
        SVGPath(
            os.path.join(ICONS, source),
            transform=(scale, 0, 0, -scale, SIDE_BEARING, top),
        ).draw(pen)
        charstrings[name] = pen.getCharString()

    builder = FontBuilder(UNITS_PER_EM, isTTF=False)
    builder.setupGlyphOrder(order)
    builder.setupCharacterMap({code: name for name, _, code in GLYPHS})
    builder.setupCFF(
        'AIUsageIcons',
        {'FullName': 'AI Usage Icons', 'FamilyName': 'AI Usage Icons', 'Weight': 'Regular'},
        charstrings,
        {},
    )
    builder.setupHorizontalMetrics({name: (width, 0) for name in order})
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupNameTable({
        'familyName': 'AI Usage Icons',
        'styleName': 'Regular',
        'psName': 'AIUsageIcons',
        'version': '1.0',
    })
    builder.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    builder.setupPost()
    builder.font.flavor = 'woff'
    builder.save(OUTPUT)

    print('wrote', os.path.normpath(OUTPUT), os.path.getsize(OUTPUT), 'bytes')
    for name, _, code in GLYPHS:
        bounds = builder.font['CFF '].cff[builder.font['CFF '].cff.fontNames[0]] \
            .CharStrings[name].calcBounds(None)
        print(f'  {name} U+{code:04X} bounds={bounds} advance={width}')


if __name__ == '__main__':
    main()
