"""L3 macros for the neighbors' pages: go through all neighbors and tell what the player has found out."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field

from maapetit.agent.cooking.ingredients.l2.ingredient_list import DetectionFailed
from maapetit.agent.cooking.ingredients.l3.ingredient_list import MacroFailed
from maapetit.agent.neighbors.l2.neighbors import Mark, NeighborVision, Profile
from maapetit.agent.shared.item_lists import Gifts, NeighborGifts


@dataclass(frozen=True)
class NeighborReading:
    """One neighbor, read. ``found`` says of the things and tags of each kind (``Gifts.key``) whether the player
    has found them out; what is not certain is not in it, nor is a kind of which nothing is."""

    name: str
    id: str | None = None  # None for a neighbor the program does not know
    found: Mapping[str, Mapping[str, bool]] = field(default_factory=dict)
    settled: bool | None = None  # whether they moved in; None when that is not certain
    odd: tuple[str, ...] = ()  # what the page shows and the list does not have, "" for a picture not told
    left_open: int = 0  # how many things and tags of the list are not in ``found``
    clear: bool = True  # False when nothing but the name could be read


def found_out(marks: Sequence[Mark], listed: Gifts) -> tuple[dict[str, bool], list[str]]:
    """Which of ``listed`` the marks show, and what they show besides.

    The page does not say what is behind a question mark. That everything listed and not shown is still
    hidden follows only when there are as many marks as things, or tags, on the list, and all that are
    shown are on it. Their order says nothing: it is not always that of the list."""
    known: dict[str, bool] = {}
    odd: list[str] = []
    for item, names in ((True, listed.items), (False, listed.tags)):
        own = [mark.name for mark in marks if mark.item is item]
        shown = [name for name in own if name is not None]
        right = set(shown) & set(names)
        known |= dict.fromkeys(sorted(right), True)
        odd += [name for name in shown if name not in right]
        if len(own) == len(names) and len(right) == len(shown):
            known |= {name: False for name in names if name not in right}
    return {listed.key(name): found for name, found in known.items()}, odd


class NeighborMacros:
    """L3 for the neighbors' pages. Holds an L2 vision, what every neighbor thinks of gifts, and whose
    pages came up so far."""

    def __init__(self, vision: NeighborVision, neighbors: Mapping[str, NeighborGifts]):
        self._vision = vision
        self._neighbors = neighbors
        self._read: list[str] = []

    # ── passthroughs for the layer above ────────────────────────────────
    @property
    def stopped(self) -> bool:
        return self._vision.stopped

    def log(self, text: str) -> None:
        self._vision.log(text)

    def account_key(self) -> str | None:
        """The account the game shows (``NeighborVision.account_key``)."""
        return self._vision.account_key()

    # ── macros ──────────────────────────────────────────────────────────
    def first(self) -> NeighborReading:
        """Open 资料 of the first neighbor and read it."""
        try:
            shown = self._vision.open()
            profile = self._vision.read(shown) if self._vision.to_first() else None
            # It may have been the first one all along, with the ring out of sight.
            profile = profile or self._vision.read()
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        if profile is None:
            raise MacroFailed("没有读到友邻的喜好，请确认游戏使用简体中文，并保持资料页打开。")
        self._read.clear()
        return self._reading(profile)

    def next(self) -> NeighborReading | None:
        """Go on to the next neighbor and read them. None after the last one."""
        try:
            if not self._vision.to_next(self._read[-1]):
                return None
            profile = self._vision.read(self._read[-1])
        except DetectionFailed as error:
            raise MacroFailed(str(error)) from error
        if profile is None:
            raise MacroFailed(f"「{self._read[-1]}」之后的友邻没有读到。")
        if profile.name in self._read:  # the faces moved another way than they should have
            raise MacroFailed(f"又回到了「{profile.name}」，后面的友邻可能没有读到。")
        return self._reading(profile)

    def not_seen(self) -> list[str]:
        """The neighbors on the list whose pages did not come up: the player has not met them, or their
        faces were not found."""
        return [name for name in self._neighbors if name not in self._read]

    def _reading(self, profile: Profile) -> NeighborReading:
        self._read.append(profile.name)
        neighbor = self._neighbors.get(profile.name)
        if not profile.marks:
            self._vision.keep(f"{profile.name}的资料没读清")
            return NeighborReading(profile.name, clear=False)
        if neighbor is None:
            return NeighborReading(profile.name)
        told = {kind: found_out(marks, neighbor.gifts[kind]) for kind, marks in profile.marks.items()}
        odd = tuple(name for _, names in told.values() for name in names)
        if odd:
            self._vision.keep(f"{profile.name}的资料里有没认准的喜好")
        found = {kind: known for kind, (known, _) in told.items() if known}
        listed = sum(len(gifts.items) + len(gifts.tags) for gifts in neighbor.gifts.values())
        return NeighborReading(profile.name, neighbor.id, found, self._vision.settled(), odd,
                               listed - sum(map(len, found.values())))


__all__ = ["NeighborMacros", "NeighborReading", "found_out"]
