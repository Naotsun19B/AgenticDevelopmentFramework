#!/usr/bin/env python3
"""Session-start hook: report the Verse files that changed since the last style check.

The hook input arrives on stdin. Whatever happens, the exit code is 0: a check
that cannot run must not keep a session from starting.
"""

from __future__ import annotations

import sys

import verse_style_check

if __name__ == "__main__":
    sys.exit(verse_style_check.main(["--hook"]))
