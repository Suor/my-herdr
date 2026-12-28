"""The row of tabs, herdr-app's own `defaults/mods/sheet-tabs`."""
import shutil

import pytest

from conftest import HERDR, Chat

NAMES = ["Fix the parser of trade rules", "sh", "Why herdr-app eats the processor", "Draw a map of the world", "logs"]
STATUSES = ["idle", "idle", "working", "done", "blocked"]
CLAUDE = {"name": "Claude Code", "key": "claude", "agent": True, "icon": "mods/files/file.svg", "tint": True}
PROGRAMS = [CLAUDE, None, CLAUDE, CLAUDE, None]


@pytest.fixture
def tabs(harness, tmp_path):
    made = []

    def open(n, active=0, width=900, zoom=1):
        # A mod run gets the API types written beside it: not into herdr-app's sources.
        mod = shutil.copytree(HERDR / "defaults/mods/sheet-tabs", tmp_path / f"m{len(made)}/sheet-tabs")
        c = Chat(harness, tmp_path / f"t{len(made)}", [], (width, 60), {}, mod, zoom=zoom)
        made.append(c)
        for m in ("sheet-tabs", "tabs", "pane", "files", "changes"): (c.home / "mods" / m).symlink_to(HERDR / "defaults/mods" / m)
        c.step("state", "panes", [{"id": f"p{i}", "tab": f"t{i}", "terminal": f"x{i}", "title": "", "program": PROGRAMS[i % 5]} for i in range(n)])

        def choose(k):
            c.step("state", "spaces", [{"id": "s1", "index": 1, "name": "proj", "named": True, "folder": "/work", "machine": None, "branch": None, "active": True, "status": "idle",
                "tabs": [{"id": f"t{i}", "index": i + 1, "name": NAMES[i % 5], "named": True, "active": i == k, "status": STATUSES[i % 5], "zoomed": False} for i in range(n)]}])
            # The window draws its mods anew after a change; here a new width does.
            for w in (width - 1, width): c.step("resize", w, 60)
            c.step("wait", 32)
        c.choose = choose
        choose(active)
        return c
    yield open
    for c in made: c.close()


def at(c, x):
    """The tab a click there chooses."""
    c.ran.clear()
    c.step("click", x, 45 * c.zoom)
    return next((args["id"] for name, args in c.ran if name == "tab.select"), None)


def seen(c, width=900): return list(dict.fromkeys(filter(None, (at(c, x) for x in range(5, width, 12)))))


@pytest.mark.parametrize("zoom", [1, 1.2])
def test_tabs_shrink_to_fit_before_the_row_scrolls(tabs, zoom):
    assert seen(tabs(8, width=round(900 * zoom), zoom=zoom), round(900 * zoom)) == [f"t{i}" for i in range(8)]


def test_thirteen_tabs_fit_a_laptops_window(tabs):
    assert seen(tabs(13, active=12, width=1230), 1230) == [f"t{i}" for i in range(13)]


def test_tabs_too_many_even_for_a_letter_scroll(tabs):
    assert 6 < len(seen(tabs(40))) < 16


@pytest.mark.parametrize("n", [4, 8, 10])
def test_a_double_click_renames_the_tab_and_closes_none(tabs, n):
    c = tabs(n)
    done = {}
    for x in range(10, 700, 25):
        c.choose(0)
        first = at(c, x)
        if first is None: continue
        c.choose(int(first[1:]))
        c.ran.clear()
        c.step("click", x, 45, 2, 2)
        did = [(name, args["id"]) for name, args in c.ran if name != "tab.select"]
        # The edge of a tab, where its corners are, does nothing.
        done[x] = did == [("tab.rename", first)] or did == []
    assert [x for x, ok in done.items() if not ok] == []
    assert len(done) > 20
