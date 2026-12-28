"""The account that dishes are made for: whose cooking record it is, what that says of the dishes, and when something is written
into it.

The record is a scan of some time ago, so where the screen can tell, it decides. A record that does not read only means that nothing
is known, never that the task fails; a stop is not such a failure. How much there is of each ingredient, and what is left of it, is the
ledger's to say (``Account.stock``). Whatever way a dish is made, what it used comes off here.

A run goes by the record of one account (``_Known``). When its UID did not read at first and the game turns
out to be another's, or the UID changes, all that is known goes at once, and the run hears of it before the
next dish (``Account.was_another``).
"""

from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from functools import cached_property
from typing import Any, Self, TypeGuard

from maapetit.agent.cooking import record
from maapetit.agent.cooking.recipe_facts import FREE_ONLY
from maapetit.agent.cooking.stock.ledger import Ledger, Levels, Survey
from maapetit.agent.cooking.stock.units import StackKey, Used, one_each
from maapetit.agent.layers.l3.coverage import Covered, Whole
from maapetit.agent.layers.task import Task
from maapetit.agent.shared.current_account import RunAccount
from maapetit.agent.shared.inventory import Inventory
from maapetit.agent.task_control import TaskStopped

RECORD_ERRORS = (OSError, RuntimeError, ValueError)  # ``CookingRecordError`` is a RuntimeError
Log = Callable[[str], None]


def _is_number(value: Any) -> TypeGuard[int]:
    return isinstance(value, int) and not isinstance(value, bool)


class _Known:
    """What the run knows of one account. ``key`` is a part of it: an answer from the record of one can never go with a
    change to that of another."""

    def __init__(self, key: str, owed: Levels | None = None):
        """``owed`` is still to come off its record."""
        self.key = key
        self.asked = False  # the record had something to say, and the run went by it
        self.stock = Ledger(self._inventory, owed)

    def read(self, part: str) -> Any:
        """``part`` of the record as it is now; None when it cannot be read."""
        try:
            value = record.read_record(self.key).get(part)
        except TaskStopped:
            raise
        except RECORD_ERRORS:
            return None
        self.asked = self.asked or bool(value)
        return value

    @cached_property
    def recipes(self) -> Mapping[str, Any]:
        """Read once: a run changes them only by what it is told of (``unlocked_now``)."""
        recipes = self.read("recipes")
        return recipes if isinstance(recipes, Mapping) else {}

    def _inventory(self) -> Inventory:
        """The ingredients on record as it is now, for each round takes what it used off it; none when it cannot be read."""
        try:
            inventory = record.read_inventory(self.key)
        except TaskStopped:
            raise
        except RECORD_ERRORS:
            return Inventory()
        self.asked = self.asked or bool(inventory.numbers)
        return inventory


class Account:
    """The account whose cooking record the task reads and writes: the UID on the screen, read when first
    needed, or the one the client opens the record for when it does not read."""

    def __init__(self, task: Task):
        self._task = task
        self._whose: RunAccount | None = None
        self._now: _Known | None = None
        self._was_another = False
        self._write_failed = False
        self._taught: set[str] = set()  # dishes that the game learned in this run

    # ── whose it is ─────────────────────────────────────────────────────
    def _look(self) -> _Known:
        """See whose game it is. Nothing that the run knows of one account stays when the game turns out to be another's."""
        whose, known = self._whose, self._now
        if whose is None or known is None:
            self._whose = whose = RunAccount(self._task.account_key, unread="opened")
            known = _Known(whose.key)
        elif (before := whose.look_again()) is not None:
            self._was_another = self._was_another or before.shown or known.asked
            # An account that was only assumed used nothing: it was used in this game.
            known = _Known(whose.key, None if before.shown else known.stock.owed)
        self._now = known
        return known

    @property
    def _known(self) -> _Known:
        return self._now or self._look()

    def was_another(self) -> bool:
        """Look whose game it is, before a dish. True when the run has gone by the record of another account until now: what
        was decided by that one does not hold in this game. It is said once, the run goes by the right one from then on."""
        self._look()
        was, self._was_another = self._was_another, False
        return was

    def _owner(self) -> str:
        """Whose record it goes into, what the game has just shown. An account that is only assumed is looked at once more:
        what went into the wrong record stays there."""
        return (self._known if self._whose is not None and self._whose.now.shown else self._look()).key

    def key(self) -> str:
        """The account that the run goes by, looked at when nobody has yet."""
        return self._known.key

    @property
    def stock(self) -> Ledger:
        """How much there is of each ingredient, as far as the run knows. Ask for it anew each time: it goes with the account."""
        return self._known.stock

    # ── dishes ──────────────────────────────────────────────────────────
    def _recipe(self, name: str) -> Mapping[str, Any] | None:
        """The dish's entry in the record when it is recorded as learned (state ``unlocked``)."""
        entry = self._known.recipes.get(name)
        return entry if isinstance(entry, Mapping) and entry.get("state") == "unlocked" else None

    def learned(self, name: str) -> bool:
        """The record has the dish as learned (a scan saw it cookable, or a cook taught it).
        待掌握 (proficiency 0) is unlocked in the list but never cooked, so it still needs exploring."""
        entry = self._recipe(name)
        if entry is None:
            return False
        proficiency = entry.get("proficiency")
        return not (_is_number(proficiency) and proficiency == 0)

    def proficiency(self, name: str) -> int | None:
        """The dish's proficiency in the record (0 待掌握 to 4 完美); None when it is not recorded
        as unlocked with a proficiency, or the record cannot be read. One that this run has just taught the game
        is at the beginning, whatever the record says."""
        if name in self._taught:
            return 0
        entry = self._recipe(name)
        proficiency = entry.get("proficiency") if entry is not None else None
        return proficiency if _is_number(proficiency) and proficiency in record.PROFICIENCY_LEVELS else None

    def collected(self, name: str) -> bool | None:
        """The record's handbook collection has the dish. None when that is not known: the record
        keeps no collection (万象收藏 never synced) or cannot be read."""
        collected = self._known.read("collected_recipes")
        items = collected.get("items") if isinstance(collected, Mapping) else None
        return name in items if isinstance(items, list) else None

    def mark_learned(self, name: str, category: str, log: Log, *, explored: bool) -> None:
        """Write down a dish the game knows: one made only in free cooking in the handbook
        collection, any other as learned. ``explored``: a cook of this run taught it. Raises one of
        ``RECORD_ERRORS`` when the record cannot be written."""
        if explored:
            self._taught.add(name)
        if category != FREE_ONLY:
            record.mark_unlocked(self._owner(), [name], explored=explored)
        elif not record.mark_collected(self._owner(), [name]):
            log(f"料理记录还没有图鉴收集（没同步过万象收藏），「{name}」没有记进去。")

    # ── what was seen of the ingredients ────────────────────────────────
    def saw(self, readings: Mapping[str, Covered[Survey]], log: Log) -> None:
        """Keep what the slot lists showed for the dishes to come, and write it into the record."""
        # A hidden stack needs the slot's own survey after clearing the badge.
        self.stock.saw(_whole(readings))
        self.update_stock(readings, log)

    def update_stock(self, readings: Mapping[str, Covered[Survey]], log: Log) -> None:
        """Record the raw counts we actually read, before what is kept back and what is cooked."""
        levels = self.stock.read_in_full(_whole(readings))
        if not levels:
            return
        try:
            record.merge_inventory_levels(self._owner(), levels)
        except TaskStopped:
            raise
        except RECORD_ERRORS as error:
            log(f"选料盘点未能写入库存记录：{error}")
            return
        log(f"已按选料盘点更新 {len(levels)} 种食材的库存。")

    # ── what was used ───────────────────────────────────────────────────
    def explored_with(self, units: Sequence[StackKey], log: Log, *, seen: bool = True) -> None:
        """Take what an explore used off what is known to be there. Without ``seen`` nobody saw what it made, if anything."""
        if not seen:
            return self.may_have_used(one_each(units), log)
        with Spending(self, log, "探索") as spending:
            spending.take_units(units)

    def consume(self, used: Sequence[Used], log: Log) -> list[str]:
        """Take ``used`` off the inventory record (``cooking.record.consume_inventory``). An
        ingredient without a count there, or a record that cannot be written, is said once. What could not be written
        is written with the next, and until then the record is not sure of it (``Ledger.count``).
        Returns the names of the ingredients taken off (none when the record was not written)."""
        owed, names = self.stock.owe(used)
        if not owed:
            return []
        try:
            missing = record.consume_inventory(self._owner(), owed)
        except TaskStopped:
            raise
        except RECORD_ERRORS as error:
            if not self._write_failed:
                self._write_failed = True
                log(f"用掉的食材没能记进库存记录：{error}")
            return []
        self.stock.paid()
        if absent := [name for material, name in names.items() if material in missing]:
            log("库存记录里没有" + "、".join(f"「{name}」" for name in absent) + "的数量，没有扣。")
        return [name for material, name in names.items() if material not in missing]

    def write_owed(self, log: Log) -> None:
        """Try once more to take off what could not be written before."""
        if self.stock.owed:
            self.consume((), log)

    def may_have_used(self, used: Sequence[Used], log: Log) -> None:
        """A cook was started and nobody saw what came of it: at most ``used`` went into it. The record is no longer sure
        of these, and what their lists showed before is forgotten, so that nothing goes by numbers that may be gone."""
        self.stock.doubted(used)
        by_material, names = self.stock.by_material(used)
        if not by_material:
            return
        try:  # not looked for again: a cutscene covers the UID, and a stop does not wait
            missing = record.consume_inventory(self._known.key, by_material, seen=False)
        except TaskStopped:
            raise
        except RECORD_ERRORS as error:
            log(f"最后一轮不知道做没做成，没能在库存记录里注明：{error}")
            return
        if doubted := [name for material, name in names.items() if material not in missing]:
            log(f"最后一轮不知道做没做成，可能用掉的{'、'.join(f'「{name}」' for name in doubted)}在库存记录里先算拿不准，"
                "下次扫描库存或选料时重新数。")


def _whole(readings: Mapping[str, Covered[Survey]]) -> dict[str, Survey]:
    """The lists that were seen whole. Of any other there may be more than it showed, so nothing goes by it."""
    return {name: reading.all for name, reading in readings.items() if isinstance(reading, Whole)}


class Spending:
    """Keeps the inventory record in step with one dish while it is made: what it uses comes off as it goes, and is
    said in one line when the dish is over, also when it was stopped. What could not be taken off,
    ``Account.consume`` says."""

    def __init__(self, account: Account, log: Log, what: str):
        self._account = account
        self._log = log
        self._what = what  # what used it, for the line: 这道菜 or 探索
        self._total: dict[str, int] = {}

    def take(self, used: Sequence[Used]) -> None:
        taken = self._account.consume(used, self._log)
        for use in used:
            if use.name in taken:
                self._total[use.name] = self._total.get(use.name, 0) + use.units

    def take_units(self, units: Sequence[StackKey]) -> None:
        """``take`` for a cook of free cooking or 探索, whose units come one by one. The stove tells the ledger itself, round by round,
        as it fills the next one by that."""
        used = one_each(units)
        for unit in used:
            self._account.stock.used(unit)
        self.take(used)

    def may_have_used(self, used: Sequence[Used]) -> None:
        """A cook was started, and nobody saw it counted."""
        self._account.may_have_used(used, self._log)

    def may_have_used_units(self, units: Sequence[StackKey]) -> None:
        """``may_have_used`` for a cook of free cooking or 探索."""
        self.may_have_used(one_each(units))

    def __enter__(self) -> Self:
        self._account.key()  # while the UID shows: what a cook left halfway may have used goes into that record
        return self

    def __exit__(self, *error: object) -> None:
        self._account.write_owed(self._log)
        if self._total:
            self._log(f"库存记录已扣掉{self._what}用掉的："
                      + "、".join(f"{name} {units} 个" for name, units in self._total.items()) + "。")
