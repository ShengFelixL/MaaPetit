"""自动做菜 with several ingredients chosen for a slot (``SlotChoice.others``): the slot uses one of
them at a time and turns to the next when it runs out.

The cooking screen shows one ingredient a slot, so a round never mixes them: what is left of one
is cooked first, in a smaller round if need be, and the next round uses the next one. The order is
settled once a dish: ingredients the inventory record has first, the lower quality before the
higher, then the larger stock; those the record does not have come last, since the bag may hold
more than the last scan saw. Reading a slot's list for one that is not there takes seconds, so
after ``MAX_MISSES`` of them in a row the rest are not tried.

Nothing here looks at the screen: the stove cooks one ingredient a slot as before and says which
slots ran out (``CookRun.spent``).
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from itertools import combinations

from maapetit.agent.next.l3 import SlotChoice

MAX_MISSES = 5  # ingredients in a row the list did not have, before those the record lacks are given up
NAMED = 4  # ingredients named in a log line before 等 N 种


def listed(names: Sequence[str]) -> str:
    """``「甲」「乙」「丙」``, or the first few and how many there are."""
    shown = "".join(f"「{name}」" for name in names[:NAMED])
    return shown if len(names) <= NAMED else f"{shown}等 {len(names)} 种"


class Rotation:
    """The ingredient each chosen slot uses now. ``choose`` builds the choice of one ingredient for
    a slot; ``quality`` is its quality rank; ``units`` the units the inventory record says the slot
    may take of it (0 only when it is sure there are none, None when it cannot tell)."""

    def __init__(self, choices: Sequence[SlotChoice], *, max_rank: int, choose: Callable[[int, str], SlotChoice],
                 quality: Callable[[str], int], units: Callable[[SlotChoice], int | None]):
        self._choose = choose
        self._units: dict[str, int | None] = {}
        self._order: dict[int, list[str]] = {}
        self._misses = 0
        self.out_of_range: list[str] = []  # chosen for a slot, but above the quality range
        for choice in choices:
            names = [name for name in choice.names if quality(name) <= max_rank]
            self.out_of_range += [name for name in choice.names if name not in names and name not in self.out_of_range]
            for name in names:
                if name not in self._units:
                    self._units[name] = units(choose(choice.index, name))
            self._order[choice.index] = sorted(names, key=lambda name: (
                not self._units[name], quality(name), -(self._units[name] or 0)))

    @property
    def names(self) -> tuple[str, ...]:
        """Every ingredient still open to some slot."""
        return tuple(dict.fromkeys(name for names in self._order.values() for name in names))

    def current(self) -> tuple[SlotChoice, ...] | None:
        """One ingredient for every chosen slot, or None when a slot has none left to try."""
        if not all(self._order.values()):
            return None
        return tuple(self._choose(index, names[0]) for index, names in sorted(self._order.items()))

    def short(self, portions: int) -> str:
        """Why ``portions`` cannot be cooked from everything chosen, by the inventory record; "" when
        they can, or when the record cannot tell for one of the ingredients. Slots may share
        ingredients: any group of them needs a unit each a portion from what they may use together."""
        if portions <= 0 or any(units is None for units in self._units.values()):
            return ""
        for size in range(1, len(self._order) + 1):
            for slots in combinations(sorted(self._order), size):
                names = dict.fromkeys(name for index in slots for name in self._order[index])
                have, need = sum(self._units[name] or 0 for name in names), portions * size
                if have < need:
                    where = "、".join(f"第 {index + 1} 格" for index in slots)
                    return (f"{where}选的食材按库存记录一共只能用 {have} 个，不够做 {portions} 份（需 {need} 个）；"
                            "库存有变化时先重新扫描库存，或把份数改成 0 做到用完")
        return ""

    def turn(self, spent: Sequence[int], cooked: bool) -> bool:
        """Turn the slots ``spent`` to their next ingredient after a cook (``cooked``: it made
        something). False when a slot has none left, or only ones the record does not have after
        ``MAX_MISSES`` in a row were not there."""
        self._misses = 0 if cooked else self._misses + 1
        for index in spent:
            del self._order[index][:1]
            if self._misses >= MAX_MISSES and not any(self._units[name] for name in self._order[index]):
                self._order[index].clear()
        return all(self._order.values())

    @property
    def gave_up(self) -> bool:
        return self._misses >= MAX_MISSES
