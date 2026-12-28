"""One run is about one account. The UID in the corner of the game may read late, change, or never come: no answer from the
record of one account may go with what is done in the game of another."""

import json
from pathlib import Path
from types import SimpleNamespace
from typing import get_args

import pytest

from maapetit.agent.cooking import record
from maapetit.agent.cooking.free.l3.free_cook import FreeCookResult
from maapetit.agent.cooking.ingredients.l3.ingredient_list import IngredientListMacros
from maapetit.agent.cooking.names import MaterialIndex
from maapetit.agent.cooking.plans.l4.auto_cook import auto_cook_task
from maapetit.agent.cooking.recipes.l3.recipe_list import RECIPE_TABS, TabReading
from maapetit.agent.cooking.ingredients.l4.inventory_scan import InventoryReport, scan_inventory
from maapetit.agent.cooking.recipes.l4.recipe_scan import RecipeReport, scan_recipes
from maapetit.agent.layers.l3.coverage import Part
from maapetit.agent.layers.l3.failure import MacroFailed
from maapetit.agent.layers.l4 import task_report
from maapetit.agent.layers.l4.task_report import run_task
from maapetit.agent.shared.current_account import AccountUnknown, GameAccount, RunAccount, Unread
from maapetit.agent.shared.l4.reading import AccountReport, KeptReport
from tests.backpack_file import put_stock
from tests.test_cooking_inventory_scan import FakeList, distinct_rows
from tests.test_cooking_task import FISH_SOUP, GRASS_CARP, HOTPOT, MUSHROOM_SOUP, SALMON, dish, kitchen, report  # noqa: F401

FIRST, OTHER = "CN:100000001", "CN:200000002"
UNREAD = get_args(Unread.__value__)
WRONG = "CN:100000007"  # the first one with a digit read wrong


def reads(*uids):
    """What each look at the corner of the game says; the last one stays."""
    left = list(uids)
    return lambda: left.pop(0) if len(left) > 1 else left[0]


@pytest.fixture
def two_accounts(tmp_path, monkeypatch):
    """The client treats the first one as current. It has learned the fish soup and has fish, the other one nothing."""
    monkeypatch.setattr("maapetit.agent.shared.account_files._root", lambda root=None: tmp_path)
    for key in (FIRST, OTHER):
        put_stock(key, {GRASS_CARP: [9, 0, 0], SALMON: [9, 0, 0]})
    record.mark_unlocked(FIRST, [FISH_SOUP], explored=True)
    (tmp_path / "config" / "account_state.json").write_text(json.dumps({"current_uid": FIRST}), encoding="utf-8")
    return tmp_path


# ── whose game it is ────────────────────────────────────────────────────
def test_a_run_begins_with_the_account_that_the_game_shows(two_accounts):
    for unread in UNREAD:
        assert RunAccount(reads(FIRST), unread=unread).now == GameAccount(FIRST, shown=True)
        assert RunAccount(reads(None, OTHER, OTHER), unread=unread).now == GameAccount(OTHER, shown=True)
        assert RunAccount(reads(None), unread=unread).now == GameAccount(FIRST, shown=False)


@pytest.mark.parametrize("uids", [[None], [OTHER, None]], ids=["never", "once, and it may be a digit read wrong"])
def test_each_run_says_what_it_does_when_nobody_can_tell_whose_game_it_is(two_accounts, uids):
    if uids == [None]:  # several accounts are known here, and the client treats none as current
        (two_accounts / "config" / "account_state.json").unlink()
    with pytest.raises(AccountUnknown, match="不知道现在登录的是哪个账号"):
        RunAccount(reads(*uids), unread="refuse")
    whose = RunAccount(reads(*uids), unread="nobody")
    assert whose.now == GameAccount(None, shown=False)
    with pytest.raises(LookupError):
        whose.key  # noqa: B018
    assert RunAccount(reads(*uids), unread="opened").now == GameAccount(FIRST, shown=False)


@pytest.mark.parametrize("uids, before, now", [
    ([None], None, GameAccount(FIRST, False)),               # never
    ([FIRST], None, GameAccount(FIRST, True)),               # late, and as assumed
    ([OTHER, OTHER], GameAccount(FIRST, False), GameAccount(OTHER, True)),
    ([OTHER, None], None, GameAccount(FIRST, False)),        # one look alone may be wrong
    ([OTHER, FIRST], None, GameAccount(FIRST, False)),
    ([WRONG, WRONG], None, GameAccount(FIRST, False)),       # and two looks at a page that stands still are one
])
def test_a_uid_that_reads_late_says_whose_game_it_was_all_along(two_accounts, uids, before, now):
    whose = RunAccount(reads(*[None] * 5, *uids), unread="refuse")
    assert (whose.look_again(), whose.now) == (before, now)


def test_an_account_one_digit_off_is_another_when_it_has_records_here(two_accounts):
    record.mark_unlocked(WRONG, [FISH_SOUP], explored=True)
    whose = RunAccount(reads(FIRST, WRONG, None, WRONG, WRONG), unread="refuse")
    assert [whose.look_again() for _ in range(2)] == [None, GameAccount(FIRST, shown=True)]


def test_a_uid_that_changes_says_whose_game_it_was_before(two_accounts):
    whose = RunAccount(reads(FIRST, FIRST, None, WRONG, OTHER, OTHER), unread="refuse")
    assert [whose.look_again() for _ in range(4)] == [None, None, None, GameAccount(FIRST, shown=True)]
    assert whose.key == OTHER


# ── a run of 自动做菜 ───────────────────────────────────────────────────
SOUPS = [dish(FISH_SOUP), dish(MUSHROOM_SOUP)]
EXPLORE = [{**entry, "target": "unlock"} for entry in SOUPS]


def learned(key):
    return [name for name, entry in record.read_record(key)["recipes"].items() if entry["state"] == "unlocked"]


def stock(key):
    return record.read_record(key)["inventory"]["items"][GRASS_CARP]


def test_without_a_uid_a_run_goes_by_the_record_that_the_client_opens(two_accounts, kitchen):
    kitchen.recipe_list.statuses = ["cookable", "unlearned", "cookable"]  # the first soup is learned by its record
    assert auto_cook_task(kitchen, {"plan": EXPLORE, "explore": True})
    assert (learned(FIRST), stock(FIRST), learned(OTHER), stock(OTHER)) == ([FISH_SOUP, MUSHROOM_SOUP], [8, 0, 0], [], [9, 0, 0])


def test_a_uid_that_reads_before_anything_is_made_begins_the_plan_again(two_accounts, kitchen):
    """By the record of the first account there is nothing to do for the first dish. The other one has not learned it."""
    kitchen.stove.account_key = reads(*[None] * 5, OTHER)
    kitchen.recipe_list.statuses = ["unlearned"]
    assert auto_cook_task(kitchen, {"plan": [{**entry, "portions": 0} for entry in EXPLORE], "explore": True})
    assert (learned(FIRST), stock(FIRST), learned(OTHER), stock(OTHER)) == ([FISH_SOUP], [9, 0, 0], [FISH_SOUP, MUSHROOM_SOUP], [7, 0, 0])
    assert sum("从头来" in line for line in kitchen.stove.logs) == 1


@pytest.mark.parametrize("uids", [[*[None] * 5, OTHER], [FIRST, OTHER]], ids=["late", "changes"])
def test_a_uid_that_reads_once_something_is_made_ends_the_run_before_the_next_dish(two_accounts, kitchen, uids):
    kitchen.stove.account_key = reads(*uids)
    assert auto_cook_task(kitchen, {"plan": SOUPS}) is False
    assert len(kitchen.stove.asked) == 1  # the second dish was planned by a record that is not theirs
    told = kitchen.stove.logs[-1]
    assert f"{MUSHROOM_SOUP}：没有做，游戏里登录的账号和开始时认的不一样" in told and "未完成" in told
    assert "没有做，游戏里登录的账号和开始时认的不一样" in kitchen.stove.shown[-1]


def test_a_dish_that_was_made_without_a_word_of_it_is_not_made_again(two_accounts, kitchen):
    """Explored once, and no page said that it was learned: that took ingredients all the same."""
    kitchen.free.explore = lambda dish, **_: FreeCookResult("unclear", "没有看到探索成功")
    kitchen.recipe_list.statuses = ["unlearned"]
    kitchen.stove.account_key = reads(*[None] * 5, OTHER)
    assert auto_cook_task(kitchen, {"plan": [{**entry, "portions": 0} for entry in reversed(EXPLORE)], "explore": True}) is False
    assert "没有做，游戏里登录的账号和开始时认的不一样" in kitchen.stove.logs[-1]


def test_what_is_used_after_the_uid_reads_comes_off_the_right_record(two_accounts, kitchen):
    """Free cooking notes every portion. The UID reads after the first one of three."""
    kitchen.stove.account_key = reads(*[None] * 6, OTHER)
    assert auto_cook_task(kitchen, {"plan": [dish(HOTPOT, 3), dish(FISH_SOUP)]}) is False
    assert (stock(FIRST), stock(OTHER)) == ([8, 0, 0], [7, 0, 0])
    assert kitchen.stove.asked == []  # the soup was planned by the record of the first account


def test_a_run_that_was_told_nothing_goes_on(kitchen):
    """The first run of a new player: no record says anything yet, so nothing was decided by a wrong one."""
    kitchen.stove.account_key = reads(*[None] * 5, OTHER)
    assert auto_cook_task(kitchen, {"plan": SOUPS})
    assert len(kitchen.stove.asked) == 2


def test_the_selected_dish_goes_by_no_record(two_accounts, kitchen):
    kitchen.stove.account_key = reads(*[None] * 5, OTHER)
    assert auto_cook_task(kitchen, {"plan": ""})


# ── the scans at the stove ──────────────────────────────────────────────
@pytest.mark.parametrize("uids, known, key, times", [
    ([None], {}, FIRST, 1), ([*[None] * 5, OTHER], {}, OTHER, 1),
    ([*[None] * 5, OTHER], {FIRST: {41003}}, OTHER, 2),
    ([FIRST, OTHER], {}, OTHER, 2),
], ids=["never", "late", "late, and named by the wrong record", "changes"])
def test_an_inventory_is_that_of_the_account_whose_record_named_it(two_accounts, quiet, uids, known, key, times):
    """What one account surely does not have settles the names of icons that are not certain."""
    asked = []
    report = scan_the_list(quiet, uids, lambda key: asked.append(key) or known.get(key, ()))
    assert (report.account, asked) == (key, [FIRST, OTHER][:times])


@pytest.mark.parametrize("uids, known", [
    ([FIRST, OTHER, OTHER, FIRST, FIRST], {}),
    # It was taken for the first one until the last look, and what they surely do not have had named what was read.
    ([*[None] * 6, OTHER], {FIRST: {41003}}),
], ids=["changes and back", "reads when all is read"])
def test_an_inventory_of_nobody_knows_whom_is_not_kept(two_accounts, quiet, uids, known):
    with pytest.raises(MacroFailed, match="说不准读到的是谁的"):
        scan_the_list(quiet, uids, lambda key: known.get(key, ()))
    assert (quiet.account, quiet.items) == (None, {})


def scan_the_list(report, uids, missing):
    vision = FakeList(distinct_rows(3))
    vision.account_key = reads(*uids)
    scan_inventory(IngredientListMacros(vision), report, lambda *_: None, MaterialIndex.load(), missing=missing)
    return report


@pytest.fixture
def quiet(tmp_path, monkeypatch):
    """A report of the inventory that writes no log."""
    monkeypatch.setattr(task_report, "write_message", lambda *_: None)
    return InventoryReport("a" * 32, tmp_path / "report.json")


def scan_the_recipes(path, uids):
    macros = SimpleNamespace(enter_recipe_list=lambda: 8, read_tab=lambda index, *_: Part(TabReading(index, *RECIPE_TABS[index], None), "没有显示收集数"),
                             task=SimpleNamespace(account_key=reads(*uids), stopped=False, log=lambda text: None))
    report = RecipeReport("a" * 32, path)
    scan_recipes(macros, report, lambda *_: None, {})
    return report


@pytest.mark.parametrize("uids, key", [([None], FIRST), ([*[None] * 5, OTHER], OTHER), ([FIRST], FIRST)])
def test_the_recipes_go_to_the_account_that_the_game_shows(two_accounts, quiet, uids, key):
    assert scan_the_recipes(two_accounts / "report.json", uids).account == key


def test_the_recipes_of_two_accounts_are_nobodys(two_accounts, quiet):
    with pytest.raises(MacroFailed, match="说不准读到的是谁的"):
        scan_the_recipes(two_accounts / "report.json", [FIRST, OTHER])


# ── what a scan found, and whose it is ──────────────────────────────────
@pytest.fixture
def scanned(two_accounts, monkeypatch):
    """A scan that finds something, with what each look at the UID says: how it ended, and its report."""
    monkeypatch.setattr(task_report, "write_message", lambda *_: None)

    def run(kind, *uids):
        path = Path(two_accounts) / "report.json"
        task = SimpleNamespace(stopped=False, account_key=reads(*uids), log=lambda text: None)

        class Report(kind):
            def found(self):
                return {**super().found(), "results": {"fish": 3}}

        report = Report("扫描", "a" * 32, path)

        def scan():
            report.settle_account(task, unread="refuse")
            return "扫描完成。"
        done = run_task(task, report, scan)
        return done, json.loads(path.read_text(encoding="utf-8"))
    return run


@pytest.mark.parametrize("uids, done, account, certain", [
    ([None], True, FIRST, False), ([FIRST], True, FIRST, True), ([OTHER], True, OTHER, True),
    ([*[None] * 5, FIRST], True, FIRST, True), ([*[None] * 5, OTHER], True, OTHER, True),
    ([FIRST, OTHER], False, None, False), ([OTHER, OTHER, FIRST], False, None, False), ([FIRST, WRONG], True, FIRST, True),
], ids=["never", "from the start", "another from the start", "late", "late and another", "changes", "changes back", "reads wrong"])
def test_what_the_host_keeps_goes_to_the_account_that_the_game_shows_in_the_end(scanned, uids, done, account, certain):
    """Without an account the host keeps nothing (``keep_report`` in ``scan_reports.rs``)."""
    ended, report = scanned(KeptReport, *uids)
    assert (ended, report["account"], report["account_certain"]) == (done, account, certain)
    assert ("这次没有存" in report["lines"][-1]) is not done


def test_what_a_page_takes_over_is_for_the_scan_to_make_certain(scanned):
    """The album looks again after each tab (``AccountReport.look_again``)."""
    assert scanned(AccountReport, FIRST, OTHER)[0] is True


@pytest.mark.parametrize("uids, whose", [
    ([FIRST, FIRST], [(FIRST, True), (FIRST, True)]),
    ([None], [(FIRST, False), (FIRST, False)]),
    ([*[None] * 5, FIRST], [(FIRST, True), (FIRST, True)]),       # what it was taken for, and a page that says so
    ([*[None] * 5, OTHER], [(OTHER, False), (OTHER, True)]),      # two looks at one page are one
    ([FIRST, OTHER, OTHER, None], [(OTHER, False), (OTHER, False)]),
    ([WRONG, WRONG, FIRST], [(FIRST, False), (FIRST, True)]),     # the one that is known here was read wrong at first
    ([FIRST, WRONG], [(FIRST, False), (FIRST, False)]),
], ids=["shown", "never", "late", "late and another", "changes", "read wrong at first", "reads wrong"])
def test_a_second_page_confirms_whose_game_it_is(two_accounts, uids, whose):
    run = RunAccount(reads(*uids), unread="refuse")
    assert run.confirmed is False
    assert [(run.look_again(), (run.now.key, run.confirmed))[1] for _ in range(2)] == whose
