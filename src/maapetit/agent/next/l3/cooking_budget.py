"""Ingredient budgets for cooking, as plain arithmetic: what a chosen ingredient's stacks allow
(within the quality and star range, less a reserve), how slots that share an ingredient split
it, how many portions that makes, and the most a round may cook.

Nothing here looks at the screen or keeps state: the inputs are the stacks read off the slot
list and the limits, the outputs are units and portions. ``cooking_slots`` and ``cooking_stove``
take their numbers from here.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from typing import Literal

from maapetit.agent.next.l2.cooking_stove import MAX_BATCH

# One stack of an ingredient in the slot list: (stars, quality rank, units; None when unread).
Stack = tuple[int, int, int | None]
StockProblem = Literal["out_of_range", "unreadable", "reserve_unreadable"]


@dataclass(frozen=True)
class Stock:
    """What one chosen ingredient's stacks allow, or why that cannot be told (``problem``)."""

    allowed: tuple[Stack, ...]  # the stacks within the quality and star range, fewest stars first
    in_range: int  # units in those stacks
    total: int | None  # units of every stack, counted only for a reserve
    usable: int  # units that may be used: those in range, less what the reserve must leave
    problem: StockProblem | None = None

    @property
    def reserved(self) -> bool:
        """The reserve, not the range, is what limits the units."""
        return self.total is not None and self.usable < self.in_range


def read_stock(stacks: Sequence[Stack], *, max_rank: int, max_stars: int, keep: int = 0) -> Stock:
    """The stock the stacks allow. Stars bound only the stacks counted (a stack without stars
    reads 0). A reserve (``keep`` > 0) counts every stack, those outside the range too, so all
    their counts must read; a stack the survey missed only lowers the total, never raises what
    may be used. ``problem`` is set when no stack is in range (``out_of_range``), a count in
    range does not read (``unreadable``), or one the reserve needs does not (``reserve_unreadable``,
    with the units in range still counted)."""
    allowed = tuple(sorted((stack for stack in stacks if stack[1] <= max_rank and stack[0] <= max_stars),
                           key=lambda stack: (stack[0], stack[1])))
    if not allowed:
        return Stock((), 0, None, 0, "out_of_range")
    counts = [stack[2] for stack in allowed]
    if any(count is None for count in counts):
        return Stock(allowed, 0, None, 0, "unreadable")
    in_range = sum(count for count in counts if count is not None)
    if keep <= 0:
        return Stock(allowed, in_range, None, in_range)
    if any(stack[2] is None for stack in stacks):
        return Stock(allowed, in_range, None, in_range, "reserve_unreadable")
    total = sum(stack[2] or 0 for stack in stacks)
    return Stock(allowed, in_range, total, max(0, min(in_range, total - keep)))


def slot_share(usable: int, uses: int) -> int:
    """Units one slot may take when ``uses`` slots of the dish share ``usable`` units: each
    portion takes one from each of them."""
    return usable // max(1, uses)


def portions_from_stock(stocks: Iterable[tuple[int | None, int]]) -> int:
    """Portions the chosen ingredients allow, from (usable units, slots it is chosen for) of
    each chosen slot; an unread stock allows none."""
    return min(((usable or 0) // max(1, uses) for usable, uses in stocks), default=0)


def portions_left(*, target: int, done: int, stock_limit: int | None = None, cooked: int = 0) -> int | None:
    """Portions still to cook: what is left of ``target`` (> 0), else of the portions the stock
    allowed when it was read (``stock_limit``), else None (no limit)."""
    if target > 0:
        return target - done
    if stock_limit is not None:
        return stock_limit - cooked
    return None


def round_cap(left: int | None, *held: int) -> int:
    """The most one round may cook: the least of what is left (no limit when None), what each
    chosen slot holds, and the most the batch bar goes to."""
    return min((MAX_BATCH, *(() if left is None else (left,)), *held))
