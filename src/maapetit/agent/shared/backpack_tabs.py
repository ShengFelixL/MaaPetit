"""The tabs of the backpack: what the game calls each, where its icon is, and how things show there.

Their names here are those of the record, which the host and the pages have as well: ``resource/data/item_places.json`` lists them,
with what each shows all of (``materials.load_places``).
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class BackpackTab:
    key: str      # its name in the report
    title: str    # its name in the game's title
    y: int        # its icon on a 720 px high picture
    stacks: bool  # an item takes one cell and a number, not a cell for every piece
    stars: bool = False  # its items have stars
    versions: bool = False  # it can hold the version of an item that neighbors wear


BACKPACK_TABS = (  # from the top
    BackpackTab("consumables", "消耗品", 215, True),
    BackpackTab("planting", "种植及材料", 273, True),
    BackpackTab("creatures", "生物", 331, True, stars=True),
    BackpackTab("clothing", "服装", 389, False, versions=True),
    BackpackTab("furniture", "家具", 447, True),
    BackpackTab("others", "其他", 505, True),
)
