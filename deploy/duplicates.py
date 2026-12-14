"""Find things that would exist twice once the desired state is applied.

A plugin enabled from two marketplaces, or a skill of the same name in two
places a harness searches, does not fail loudly: the harness lists both and
explicit invocation quietly stops working. So a duplicate is reported as a
conflict before anything is written, and the old source has to be switched
off first. Where a harness looks is the harness's own, so each adapter finds
its duplicates.
"""

from __future__ import annotations

from desired_states import DesiredState
from harness_adapters import adapter_of, pack_harnesses
from locations import Locations


def find_duplicates(desired_state: DesiredState, locations: Locations) -> list[str]:
    """Return every duplicate the desired state would create, one sentence each, in order of harness name."""
    return [
        duplicate
        for harness in pack_harnesses()
        for duplicate in adapter_of(harness).find_duplicates(desired_state, locations)
    ]


def plugin_duplicates(harness_label: str, desired_selectors: set[str], enabled_selectors: list[str]) -> list[str]:
    """Return a sentence for each enabled plugin that shares its name with a desired one from elsewhere.

    A selector is "<plugin>@<marketplace>".
    """
    desired_names = {selector.partition("@")[0] for selector in desired_selectors}
    return [
        f"{harness_label} already has plugin {selector} enabled; disable it before deploying a plugin of the same name"
        for selector in enabled_selectors
        if selector not in desired_selectors and selector.partition("@")[0] in desired_names
    ]
