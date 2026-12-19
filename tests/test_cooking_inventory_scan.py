"""扫描料理库存（重构版）: tally, record writing, L3 walk and L2 detectors."""

import json
import os
import tempfile
import unittest
from pathlib import Path

import cv2
import numpy as np

from maapetit.agent.cuisine_record import (
    Collected,
    CuisineRecordError,
    MaterialIndex,
    carried_counts,
    default_account_key,
    read_collected,
    read_record,
    record_path,
    replace_inventory,
)
from maapetit.agent.next.l1 import Observation, TextHit
from maapetit.agent.next.l1.overlay import MAX_PICTURES, _thumbnails
from maapetit.agent.next.l2 import Cell, CookingInventoryVision, DetectionFailed, PageCells, RankMatcher
from maapetit.agent.next.l2.cooking_inventory import (
    COLUMN_X,
    CROP,
    LIST_BACKGROUND,
    MAX_PAGE_SHIFT,
    PAGE_SHIFT,
    RING_RADIUS,
    ROW_PITCH,
    SCROLL_VIEW,
    TRACK_X,
    VIEW_BOTTOM,
    VIEW_TOP,
    DigitReader,
    cell_centers,
    inventory_thumb,
)
from maapetit.agent.recipe_vision import SWATCHES
from maapetit.agent.next.l3 import CookingMacros, MacroFailed, PageReading
from maapetit.agent.next.l3.cooking import PageGrid, ShiftEstimate, place, row_offsets
from maapetit.agent.next.l4.cooking_inventory_scan import (
    FailurePictures,
    InventoryScan,
    InventoryTally,
    scan_inventory,
    write_refusal,
)
from maapetit.agent.task_control import TaskStopped

ROOT = Path(__file__).resolve().parents[1]
MATERIALS = MaterialIndex([
    {"id": 41002, "name": "草鱼", "quality": 0},
    {"id": 30001, "name": "小麦", "quality": 1},
    {"id": 50270, "name": "竹子", "quality": 0},
    {"id": 30109, "name": "竹子", "quality": 1},
])


def cell(name, count, *, rank=0, stars=0, y=171, column=0, clipped=None, image=None):
    return Cell(rank, name, stars, count, (COLUMN_X[column], y), clipped, image)


def page(number, *placed):
    """A placed page: ``placed`` is ((row, column), cell) pairs."""
    return PageReading(number, tuple(c for _, c in placed), tuple(slot for slot, _ in placed))


def count_crop(text, *, occluder=False):
    """An 80x80 stack crop with ``text`` drawn where the game puts the count."""
    crop = np.full((80, 80, 3), (203, 203, 198), np.uint8)
    spots = (CROP + DigitReader.SINGLE,) if len(text) == 1 else (CROP + DigitReader.TENS, CROP + DigitReader.UNITS)
    for digit, x in zip(text, spots):
        origin = (round(x - 4), round(CROP + DigitReader.CENTER_Y + 5))
        cv2.putText(crop, digit, origin, cv2.FONT_HERSHEY_SIMPLEX, 0.38, (235, 240, 245), 3, cv2.LINE_AA)
        cv2.putText(crop, digit, origin, cv2.FONT_HERSHEY_SIMPLEX, 0.38, (60, 70, 85), 1, cv2.LINE_AA)
    if occluder:  # a fin reaching into the count area from the left
        cv2.ellipse(crop, (CROP + 10, CROP + 12), (6, 4), 30, 0, 360, (150, 110, 120), -1)
    return crop


class TallyTest(unittest.TestCase):
    def test_a_stack_on_two_pages_is_counted_once(self):
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 3, stars=1)), ((0, 1), cell("小麦", 12, rank=1))))
        tally.add(page(2, ((0, 1), cell("小麦", 12, rank=1)), ((0, 2), cell("草鱼", 2, stars=2))))
        items, unresolved, unknown = tally.items(MATERIALS)
        self.assertEqual(items, {"41002": [3, 2, 0], "30001": [12]})
        self.assertEqual((unresolved, unknown), ([], []))

    def test_two_alike_stacks_are_both_counted(self):
        # Same ingredient, stars and quality in two slots: a key by name kept only the larger one.
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 3, stars=1)), ((0, 1), cell("草鱼", 5, stars=1))))
        tally.add(page(2, ((0, 1), cell("草鱼", 5, stars=1))))
        self.assertEqual(tally.items(MATERIALS)[0], {"41002": [8, 0, 0]})

    def test_two_readings_of_one_slot_that_disagree_are_not_guessed(self):
        # The overlap used to keep the larger count. Neither reading is trusted now.
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("小麦", 3, rank=1))))
        failures = tally.add(page(2, ((0, 0), cell("小麦", 12, rank=1))))
        self.assertEqual([f.kind for f in failures], ["count"])
        self.assertIn("数量不同（3 / 12）", failures[0].label)
        items, unresolved, _ = tally.items(MATERIALS)
        self.assertEqual(items, {})
        self.assertEqual(unresolved, [{"rank": 1, "stars": 0, "count": None}])
        self.assertEqual(tally.conflicts, 1)

    def test_unnamed_stacks_are_counted_by_slot(self):
        # Two unnamed stacks with the same rank, stars and count used to count as one.
        tally = InventoryTally()
        picture = np.zeros((80, 80, 3), np.uint8)
        first = tally.add(page(1, ((0, 0), cell(None, 3, image=picture)), ((0, 1), cell(None, 3, image=picture))))
        again = tally.add(page(2, ((0, 1), cell(None, 3, image=picture))))
        self.assertEqual((len(first), again), (2, []))
        self.assertEqual(tally.unnamed, 2)
        self.assertEqual(tally.items(MATERIALS)[1], [{"rank": 0, "stars": 0, "count": 3}] * 2)
        self.assertEqual(len(tally.open_pictures()), 2)

    def test_star_stacks_fill_one_array_per_material(self):
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 5, stars=1)), ((0, 1), cell("草鱼", 2, stars=2)),
                       ((0, 2), cell("草鱼", 1, stars=3))))
        self.assertEqual(tally.items(MATERIALS)[0], {"41002": [5, 2, 1]})

    def test_a_star_stack_with_unseen_stars_stays_unknown(self):
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 5, stars=1)), ((0, 1), cell("草鱼", 2))))
        items, unresolved, _ = tally.items(MATERIALS)
        self.assertEqual(items, {"41002": [5, 0, 0]})
        self.assertEqual(unresolved, [{"rank": 0, "stars": 0, "count": 2, "material": "41002"}])
        # One page missing the star marks and another showing them make one reading.
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 2))))
        tally.add(page(2, ((0, 0), cell("草鱼", 2, stars=2))))
        self.assertEqual(tally.items(MATERIALS)[:2], ({"41002": [0, 2, 0]}, []))

    def test_duplicate_names_are_told_apart_by_rank(self):
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("竹子", 4, rank=0)), ((0, 1), cell("竹子", 7, rank=1))))
        self.assertEqual(tally.items(MATERIALS)[0], {"50270": [4], "30109": [7]})

    def test_unreadable_cells_are_reported_not_guessed(self):
        tally = InventoryTally()
        picture = np.zeros((80, 80, 3), np.uint8)
        failures = tally.add(page(1, ((0, 0), cell(None, 3, image=picture)),
                                  ((0, 1), cell("小麦", None, rank=1, image=picture)),
                                  ((0, 2), cell("杏鲍菇", 2, rank=1))))
        self.assertEqual([f.kind for f in failures], ["icon", "count"])
        self.assertEqual(failures[1].label, "小麦的数量没读清")
        self.assertEqual(len(tally.open_pictures()), 2)
        self.assertEqual(tally.add(page(2, ((0, 0), cell(None, 3, image=picture)))), [])  # already reported
        items, unresolved, unknown = tally.items(MATERIALS)
        self.assertEqual(items, {})
        self.assertEqual(unknown, ["杏鲍菇"])
        self.assertEqual(unresolved, [
            {"rank": 0, "stars": 0, "count": 3},
            {"rank": 1, "stars": 0, "count": None, "material": "30001"},
            {"rank": 1, "stars": 0, "count": 2, "name": "杏鲍菇"},
        ])
        # A later page that reads the number resolves the earlier miss.
        tally.add(page(3, ((0, 1), cell("小麦", 9, rank=1))))
        self.assertEqual(tally.uncounted, 0)
        self.assertEqual(len(tally.open_pictures()), 1)

    def test_a_slot_no_page_showed_is_unknown(self):
        tally = InventoryTally()
        tally.add(page(1, ((0, 0), cell("草鱼", 1, stars=1)), ((0, 2), cell("草鱼", 1, stars=2)),
                       ((1, 0), cell("小麦", 4, rank=1))))
        self.assertEqual(tally.gaps(), [(0, 1), (0, 3)])  # (1, 1) and on are past the last stack
        unresolved = tally.items(MATERIALS)[1]
        self.assertEqual(unresolved, [{"rank": None, "stars": 0, "count": None}] * 2)

    def test_recount_fills_uncounted_stacks_from_their_pictures(self):
        tally = InventoryTally()
        picture = np.zeros((80, 80, 3), np.uint8)
        tally.add(page(1, ((0, 0), cell("草鱼", None, stars=3, image=picture)), ((0, 1), cell("小麦", None, rank=1))))
        resolved = tally.recount(lambda image: 7)
        self.assertEqual(resolved, [("草鱼", 3, 7)])  # 小麦 has no picture to reread
        self.assertEqual(tally.uncounted, 1)
        self.assertEqual(tally.items(MATERIALS)[0], {"41002": [0, 0, 7]})

    def test_failure_pictures_are_saved_for_the_log(self):
        with tempfile.TemporaryDirectory() as root:
            save = FailurePictures(Path(root))
            failure = InventoryTally().add(page(4, ((0, 0), cell(None, 3, image=np.zeros((80, 80, 3), np.uint8)))))[0]
            path = save(4, failure)
            self.assertTrue(path.startswith("debug/cooking_inventory_scan/") and path.endswith("p04-icon-01.png"))
            self.assertTrue((Path(root) / path).is_file())

    def test_only_a_partial_scan_that_saw_nothing_is_not_written(self):
        scan = InventoryScan("default", {}, [{"rank": 0, "stars": 0, "count": None}], True, None, 1, [])
        self.assertIsNone(write_refusal(scan))  # unread stacks go into the record as unknown
        partial = InventoryScan("default", {"41002": [1]}, [], False, "对不上", 1, [])
        self.assertIsNone(write_refusal(partial))
        self.assertIn("对不上", write_refusal(InventoryScan("default", {}, [], False, "对不上", 0, [])) or "")


class DigitReaderTest(unittest.TestCase):
    def setUp(self):
        self.reader = DigitReader()
        for value in (*range(2, 10), 10, 11, 20, 31, 45, 67, 89, 12, 30):
            self.reader.learn(count_crop(str(value)), value)
            self.reader.learn(count_crop(str(value)), value)

    def test_reads_a_count_a_fin_overlaps(self):
        self.assertTrue(self.reader.ready())
        self.assertEqual(self.reader.read(count_crop("7", occluder=True), True), 7)
        self.assertEqual(self.reader.read(count_crop("46", occluder=False), True), 46)

    def test_no_number_means_one_item_only_without_ink(self):
        blank = count_crop("")
        self.assertEqual(self.reader.read(blank, None), 1)
        self.assertIsNone(self.reader.read(blank, True))

    def test_waits_until_every_digit_was_seen(self):
        reader = DigitReader()
        reader.learn(count_crop("7"), 7)
        self.assertFalse(reader.ready())
        self.assertIsNone(reader.read(count_crop("7"), True))


class RecordTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.root = Path(self.dir.name)

    def tearDown(self):
        self.dir.cleanup()

    def test_inventory_replaces_only_the_inventory(self):
        path = record_path("CN:123456789", self.root)
        path.parent.mkdir(parents=True)
        sample = json.loads((ROOT / "client/tests/fixtures/cuisine-record-sample.json").read_text(encoding="utf-8"))
        path.write_text(json.dumps(sample, ensure_ascii=False), encoding="utf-8")
        record = replace_inventory("CN:123456789", {"41002": [1, 2, 3]}, root=self.root)
        self.assertEqual(record["recipes"], sample["recipes"])
        self.assertEqual(record["cooking_level"], sample["cooking_level"])
        saved = read_record("CN:123456789", self.root)
        self.assertEqual(saved["inventory"]["items"], {"41002": [1, 2, 3]})
        self.assertEqual(saved["inventory"]["source"], "scan")
        self.assertTrue((self.root / "config/cuisine/store.lock").exists())

    def test_unknown_files_and_bad_items_are_refused(self):
        path = record_path("default", self.root)
        path.parent.mkdir(parents=True)
        path.write_text('{"schema_version": 9}', encoding="utf-8")
        with self.assertRaises(CuisineRecordError):
            replace_inventory("default", {}, root=self.root)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"schema_version": 9})
        with self.assertRaises(CuisineRecordError):
            replace_inventory("CN:123456789", {"fish": [1]}, root=self.root)
        with self.assertRaises(CuisineRecordError):
            replace_inventory("CN:123456789", {"41002": [1, 2, 3, 4]}, root=self.root)

    def test_a_complete_scan_records_unread_stacks_and_replaces_the_rest(self):
        unread = [{"rank": 1, "stars": 2, "count": None}, {"rank": None, "stars": 0, "count": None},
                  {"rank": 0, "stars": 0, "count": 3, "material": "41002"}, {"rank": 2, "stars": 1, "count": 4, "name": "怪鱼"}]
        replace_inventory("CN:123456789", {"41002": [1, 0, 0], "30001": [5]}, root=self.root)
        replace_inventory("CN:123456789", {"41002": [0, 2, 0]}, root=self.root, unresolved=unread)
        inventory = read_record("CN:123456789", self.root)["inventory"]
        self.assertEqual(inventory["items"], {"41002": [0, 2, 0]})  # 30001 is gone: the whole list was seen
        self.assertEqual(inventory["unresolved"], unread)
        self.assertNotIn("coverage", inventory)
        self.assertNotIn("carried", inventory)

    def test_a_partial_scan_keeps_what_it_did_not_see(self):
        key = "CN:123456789"
        replace_inventory(key, {"41002": [5, 2, 1], "30001": [7], "50270": [3]}, root=self.root)
        first = read_record(key, self.root)["inventory"]["updated_at"]
        # This scan saw 41002 at 2 stars and 30001 only: the other levels keep their old counts.
        replace_inventory(key, {"41002": [0, 4, 0], "30001": [6]}, root=self.root, complete=False)
        inventory = read_record(key, self.root)["inventory"]
        self.assertEqual(inventory["coverage"], "partial")
        self.assertEqual(inventory["items"], {"41002": [0, 4, 0], "30001": [6]})
        self.assertEqual(inventory["carried"], {"41002": [5, 0, 1], "50270": [3]})
        self.assertEqual(inventory["carried_at"], first)
        # A second partial scan carries them on with their first time; a complete one drops them.
        replace_inventory(key, {"30001": [2]}, root=self.root, complete=False)
        inventory = read_record(key, self.root)["inventory"]
        self.assertEqual(inventory["carried"], {"41002": [5, 4, 1], "50270": [3]})
        self.assertEqual(inventory["carried_at"], first)
        replace_inventory(key, {"30001": [2]}, root=self.root)
        inventory = read_record(key, self.root)["inventory"]
        self.assertEqual(set(inventory), {"items", "source", "updated_at"})

    def test_carried_counts_skip_bad_or_mismatched_entries(self):
        previous = {"items": {"41002": [1, 2, 3], "x": [1], "30001": [1, 2]}, "updated_at": "2026-12-01T00:00:00Z"}
        self.assertEqual(carried_counts(previous, {"30001": [9]}), ({"41002": [1, 2, 3]}, "2026-12-01T00:00:00Z"))
        self.assertEqual(carried_counts(None, {}), ({}, None))
        # A complete record's leftovers under "carried" are not real counts.
        stale = {"items": {}, "carried": {"41002": [1]}, "updated_at": "2026-12-02T00:00:00Z"}
        self.assertEqual(carried_counts(stale, {}), ({}, None))

    def test_unread_stacks_are_validated(self):
        for bad in ({"rank": 4, "stars": 0, "count": None}, {"rank": 0, "stars": 4, "count": None},
                    {"rank": 0, "stars": 0, "count": -1}, {"rank": 0, "stars": 0, "count": None, "material": "fish"},
                    {"rank": 0, "stars": 0, "count": None, "name": ""}):
            with self.assertRaises(CuisineRecordError, msg=str(bad)):
                replace_inventory("CN:123456789", {}, root=self.root, unresolved=[bad])
        self.assertFalse(record_path("CN:123456789", self.root).exists())

    def test_collected_list_is_read_and_kept_by_inventory_writes(self):
        self.assertIsNone(read_collected("CN:123456789", self.root))
        path = record_path("CN:123456789", self.root)
        path.parent.mkdir(parents=True)
        record = {"schema_version": 1, "cooking_level": None, "recipes": {}, "inventory": None,
                  "collected": {"items": ["41002", "30001"], "categories": ["aquatic", "crop", "land"],
                                "source": "album", "updated_at": None}, "updated_at": None}
        path.write_text(json.dumps(record), encoding="utf-8")
        self.assertEqual(read_collected("CN:123456789", self.root),
                         Collected(frozenset({41002, 30001}), frozenset({"aquatic", "crop"})))
        replace_inventory("CN:123456789", {"41002": [1]}, root=self.root)
        self.assertEqual(read_record("CN:123456789", self.root)["collected"]["items"], ["41002", "30001"])

    def test_candidates_keep_the_rank_and_drop_uncollected_covered_ingredients(self):
        index = MaterialIndex([
            {"id": 41002, "name": "草鱼", "quality": 0, "category": "aquatic"},
            {"id": 41003, "name": "鲫鱼", "quality": 0, "category": "aquatic"},
            {"id": 30001, "name": "小麦", "quality": 1, "category": "crop"},
            {"id": 60001, "name": "香菇", "quality": 0, "category": "forage"},
        ])
        self.assertEqual(index.candidates(), {0: frozenset({"草鱼", "鲫鱼", "香菇"}), 1: frozenset({"小麦"})})
        # Only the aquatic list is known: 鲫鱼 was never collected; crops and forage stay open.
        narrowed = index.candidates(Collected(frozenset({41002}), frozenset({"aquatic"})))
        self.assertEqual(narrowed, {0: frozenset({"草鱼", "香菇"}), 1: frozenset({"小麦"})})

    def test_default_key_follows_the_client(self):
        self.assertEqual(default_account_key(self.root), "default")
        (self.root / "config/cuisine/CN").mkdir(parents=True)
        (self.root / "config/cuisine/CN/987654321.json").write_text("{}", encoding="utf-8")
        self.assertEqual(default_account_key(self.root), "CN:987654321")
        (self.root / "config/accounts").mkdir(parents=True)
        (self.root / "config/accounts/index.json").write_text('{"active_game_account": "CN:123456789"}', encoding="utf-8")
        self.assertEqual(default_account_key(self.root), "CN:123456789")


class FakeList:
    """A scripted 全部 list for the walk: rows of stacks under a content offset, a thumb that
    follows the offset, a mode sequence and the tray count. Rows hold (rank, name, stars, count)."""

    THUMB = 63

    def __init__(self, rows, *, step=PAGE_SHIFT, thumbless=False, fits=True, modes=("free",), selected=0,
                 thumb_scale=1.0, stop_at_page=None, stuck_at=0.0):
        self.rows = rows
        self.step = step
        self.thumbless = thumbless
        self.fits = fits
        self.modes = list(modes)
        self.selected = selected
        self.thumb_scale = thumb_scale
        self.stop_at_page = stop_at_page
        self.offset = stuck_at  # where the rewind stops: 0 is the top of the list
        self.offsets = {}
        self.pages_read = 0
        self.toggles = 0
        self.stopped = False
        self.logs = []
        last = 171 + (len(rows) - 1) * ROW_PITCH + RING_RADIUS + 12 if rows else 0
        self.end = max(0.0, last - VIEW_BOTTOM)

    def observe(self):
        observation = Observation(np.zeros((720, 1280, 3), np.uint8))
        self.offsets[observation.seq] = self.offset
        return observation

    def mode(self, observation):
        return self.modes.pop(0) if len(self.modes) > 1 else self.modes[0]

    def toggle_mode(self, observation):
        self.toggles += 1
        self.modes = ["free"]
        return True

    def wait(self, seconds):
        pass

    def log(self, text):
        self.logs.append(text)

    def account_key(self, observation):
        return None

    def select_category(self, target, label):
        return self.observe()

    def set_candidates(self, candidates):
        self.candidates = candidates

    def read_count(self, image):
        return None

    def thumb(self, observation):
        if self.thumbless:
            return None
        top = 137 + round(self.offsets[observation.seq] * self.thumb_scale * self.THUMB / SCROLL_VIEW)
        return top, top + self.THUMB - 1

    content_shift = staticmethod(CookingInventoryVision.content_shift)

    def fits_one_screen(self, observation, cells):
        return self.fits

    def scroll(self, observation, *, upward=False):
        offset = self.offsets[observation.seq]
        if upward:
            if offset == self.offset == 0 or offset < ROW_PITCH:
                return observation
            self.offset = 0.0
            return self.observe()
        if self.thumbless or offset >= self.end:
            return None
        self.offset = min(self.end, offset + self.step)
        return self.observe()

    def cells(self, observation):
        self.pages_read += 1
        if self.pages_read == self.stop_at_page:
            self.stopped = True
            raise TaskStopped("任务已停止")  # as CookingInventoryVision.cells does mid-page
        offset = self.offsets[observation.seq]
        found = []
        for row, stacks in enumerate(self.rows):
            y = round(171 + row * ROW_PITCH - offset)
            if y + RING_RADIUS < VIEW_TOP + 22 or y - RING_RADIUS > VIEW_BOTTOM - 22:
                continue
            clipped = "top" if y - RING_RADIUS < VIEW_TOP else "bottom" if y + RING_RADIUS > VIEW_BOTTOM else None
            for column, (rank, name, stars, count) in enumerate(stacks):
                found.append(Cell(rank, None if clipped else name, stars, None if clipped else count,
                                  (COLUMN_X[column], y), clipped))
        return PageCells(tuple(found), self.selected)


def distinct_rows(count):
    """Rows no two of which look alike."""
    return [[(row % 4, f"食材{row}-{column}", 1 + column % 3, row + column + 1) for column in range(4)]
            for row in range(count)]


def walk(vision):
    pages = CookingMacros(vision).inventory_pages()  # type: ignore[arg-type]
    return pages, list(pages)


class MacroTest(unittest.TestCase):
    def test_walk_places_every_stack_once(self):
        vision = FakeList(distinct_rows(20))
        pages, readings = walk(vision)
        self.assertTrue(pages.complete)
        self.assertGreater(len(readings), 3)
        slots = {}
        for reading in readings:
            for c, slot in zip(reading.cells, reading.slots):
                slots.setdefault(slot, set()).add(c.name)
        self.assertEqual(sorted(slots), [(row, column) for row in range(20) for column in range(4)])
        self.assertTrue(all(names == {f"食材{row}-{column}"} for (row, column), names in slots.items()))

    def test_stacks_cut_by_the_list_edge_wait_for_the_next_page(self):
        vision = FakeList(distinct_rows(9))
        _, readings = walk(vision)
        self.assertTrue(all(not c.clipped for reading in readings[:-1] for c in reading.cells))
        self.assertEqual(readings[0].slots[-1], (5, 3))  # row 6 is cut on the first page

    def test_repeated_rows_are_placed_by_the_thumb(self):
        # Every row alike: the stacks fit any offset, only the thumb singles one out.
        rows = [[(2, "草鱼", 1, 3)] * 4 for _ in range(16)]
        pages, readings = walk(FakeList(rows))
        self.assertTrue(pages.complete)
        self.assertEqual(max(slot for r in readings for slot in r.slots), (15, 3))

    def test_a_page_that_cannot_be_placed_ends_the_walk_short(self):
        # The thumb says a far smaller move than the stacks allow: no offset satisfies both.
        vision = FakeList(distinct_rows(20), thumb_scale=0.5)
        pages, readings = walk(vision)
        self.assertFalse(pages.complete)
        self.assertIn("第 2 屏和上一屏对不上", pages.reason or "")
        self.assertEqual(len(readings), 1)

    def test_a_move_past_the_last_whole_row_ends_the_walk_short(self):
        # The only row both pages share is cut on both: nothing to place the page by.
        vision = FakeList(distinct_rows(20), step=ROW_PITCH * 6.2)
        pages, readings = walk(vision)
        self.assertFalse(pages.complete)
        self.assertEqual(len(readings), 1)

    def test_the_first_page_must_show_the_top_of_the_list(self):
        # The rewind stopped with the first row cut by the upper edge: that row may be missed.
        vision = FakeList(distinct_rows(20), stuck_at=20)
        pages, readings = walk(vision)
        self.assertFalse(pages.complete)
        self.assertIn("没有确认回到顶部", pages.reason or "")
        self.assertNotIn("食材0-0", {c.name for r in readings for c in r.cells})
        self.assertEqual(readings[0].slots[0], (0, 0))  # counted from the first row seen
        self.assertTrue(walk(FakeList(distinct_rows(20), stuck_at=5))[0].complete)  # still whole

    def test_a_list_without_a_scrollbar_needs_proof_of_its_end(self):
        pages, readings = walk(FakeList(distinct_rows(2), thumbless=True))
        self.assertTrue(pages.complete)
        self.assertEqual(len(readings[0].cells), 8)
        pages, readings = walk(FakeList(distinct_rows(2), thumbless=True, fits=False))
        self.assertFalse(pages.complete)
        self.assertIn("没有滚动条", pages.reason or "")
        self.assertEqual(len(readings[0].cells), 8)  # what was seen is still given

    def test_an_empty_list_needs_a_blank_screen(self):
        pages, readings = walk(FakeList([], thumbless=True))
        self.assertTrue(pages.complete)
        self.assertEqual(readings, [])
        pages, _ = walk(FakeList([], thumbless=True, fits=False))
        self.assertFalse(pages.complete)

    def test_a_stop_while_reading_gives_no_page_and_no_end(self):
        vision = FakeList(distinct_rows(20), stop_at_page=3)
        pages = CookingMacros(vision).inventory_pages()  # type: ignore[arg-type]
        readings = []
        with self.assertRaises(TaskStopped):
            for reading in pages:
                readings.append(reading)
        self.assertEqual(len(readings), 2)
        self.assertFalse(pages.complete)

    def test_enter_free_cooking_switches_from_the_recipe_list(self):
        vision = FakeList([], modes=["catalog"])
        CookingMacros(vision).enter_free_cooking()  # type: ignore[arg-type]
        self.assertEqual(vision.toggles, 1)

    def test_unknown_screen_and_tray_items_stop_the_scan(self):
        with self.assertRaises(MacroFailed):
            CookingMacros(FakeList([], modes=[None])).enter_free_cooking()  # type: ignore[arg-type]
        with self.assertRaises(MacroFailed):
            walk(FakeList(distinct_rows(3), selected=1))
        with self.assertRaises(MacroFailed):
            walk(FakeList(distinct_rows(20), modes=["free", "catalog"]))

    def test_feature_collects_items_without_touching_the_record(self):
        rows = [[(0, "草鱼", 2, 3), (1, "小麦", 0, 5), (0, "草鱼", 1, 4), (0, None, 0, 2)]]
        vision = FakeList(rows, thumbless=True)
        shown = []
        scan = scan_inventory(CookingMacros(vision), lambda text, images=(): shown.append(text),  # type: ignore[arg-type]
                              MATERIALS, collected=lambda key: None)
        self.assertEqual(scan.items, {"41002": [4, 3, 0], "30001": [5]})
        self.assertEqual(scan.unresolved, [{"rank": 0, "stars": 0, "count": 2}])
        self.assertTrue(scan.complete)
        self.assertEqual(scan.warnings, ["1 格食材图标没认出，记为未知"])
        self.assertTrue(shown)
        self.assertTrue(scan.key == "default" or scan.key.startswith("CN:"))
        self.assertEqual(vision.candidates, MATERIALS.candidates())

    def test_feature_reports_a_partial_walk(self):
        vision = FakeList([[(0, "草鱼", 2, 3)]], thumbless=True, fits=False)
        scan = scan_inventory(CookingMacros(vision), lambda text, images=(): None,  # type: ignore[arg-type]
                              MATERIALS, collected=lambda key: None)
        self.assertFalse(scan.complete)
        self.assertEqual(scan.items, {"41002": [0, 3, 0]})
        self.assertTrue(scan.warnings[0].startswith("没有覆盖整个列表"))
        self.assertIsNone(write_refusal(scan))


class AlignmentTest(unittest.TestCase):
    @staticmethod
    def grid(*rows, top=171.0):
        cells = [Cell(rank, name, 1, 1, (COLUMN_X[column], round(top + row * ROW_PITCH)))
                 for row, names in enumerate(rows) for column, (rank, name) in enumerate(names)]
        grid = PageGrid.of(cells)
        assert grid is not None
        return grid

    def test_repeated_rows_allow_several_offsets(self):
        # 006: X A B A before, A B A Y after. Rows 1 and 3 both fit; the thumb must choose.
        x, a, b, y = ([(0, n)] * 4 for n in ("X", "A", "B", "Y"))
        before, after = self.grid(x, a, b, a), self.grid(a, b, a, y)
        self.assertEqual(row_offsets(before, after), [1, 3])
        self.assertIsNone(place(before, after, 2 * ROW_PITCH, ShiftEstimate([1.0, 1.0])))  # between the two
        self.assertEqual(place(before, after, 3 * ROW_PITCH, ShiftEstimate([1.0])), 3)
        self.assertEqual(place(before, after, ROW_PITCH, ShiftEstimate([1.0])), 1)

    def test_a_missed_star_or_name_still_agrees_but_two_readings_do_not(self):
        before = self.grid([(1, "草鱼"), (1, None)])
        after = self.grid([(1, None), (1, "鲫鱼")])
        self.assertEqual(row_offsets(before, after), [0])
        self.assertEqual(row_offsets(before, self.grid([(1, "鲫鱼"), (1, None)])), [])

    def test_calibration_narrows_the_window_to_half_a_row(self):
        estimate = ShiftEstimate()
        low, high = estimate.window(300)
        self.assertGreater(high - low, ROW_PITCH)
        estimate.learn(300, 330)
        low, high = estimate.window(300)
        self.assertAlmostEqual(high - low, ROW_PITCH)
        self.assertAlmostEqual((low + high) / 2, 330)


class FakeOps:
    """A scripted L1: frames to observe, texts to read, and what each input returns.

    ``results`` maps an input name to what it returns (True by default); ``stop_after`` names
    an input after which a stop arrives, as when the user stops during the input's wait."""

    stopped = False

    def __init__(self, frames, texts=(), *, results=None, stop_after=None, stop_on_wait=False):
        self.frames = list(frames)
        self.texts = list(texts)
        self.results = results or {}
        self.stop_after = stop_after
        self.stop_on_wait = stop_on_wait
        self.sent = []
        self.logs = []

    def _send(self, name, *details):
        self.sent.append((name, *details))
        if name == self.stop_after:
            self.stopped = True
        return self.results.get(name, True)

    def observe(self):
        frame = self.frames.pop(0) if len(self.frames) > 1 else self.frames[0]
        return Observation(frame)

    def read(self, image, roi, **kwargs):
        return [TextHit(self.texts.pop(0), 0.99)] if self.texts else []

    def native_wheel(self, x, y, *, delta):
        return self._send("native_wheel", delta)

    def wheel(self, x, y, *, dy, ticks):
        return self._send("wheel", dy, ticks)

    def drag(self, start, end, *, duration_ms, end_hold_ms=0):
        return self._send("drag", start, end)

    def click(self, x, y, *, post_delay=0.45):
        return self._send("click", x, y)

    def native_click(self, x, y):
        return self._send("native_click", x, y)

    def wait(self, seconds):
        if self.stop_on_wait:
            self.stopped = True

    def log(self, text):
        self.logs.append(text)


def list_frame(thumb):
    frame = np.full((720, 1280, 3), (230, 240, 245), np.uint8)
    frame[140:617, TRACK_X] = (204, 225, 228)
    if thumb:
        frame[thumb[0]:thumb[1] + 1, TRACK_X] = (184, 207, 212)
    return frame


def short_list(rows, *, columns=4, track=False):
    """A free-cooking panel with ``rows`` full rows of stacks and no scroll thumb; the cells it shows."""
    frame = np.full((720, 1280, 3), LIST_BACKGROUND, np.uint8)
    if track:
        frame[140:617, TRACK_X] = (204, 225, 228)
    cells = []
    for row in range(rows):
        for column in range(columns if row == rows - 1 else 4):
            center = (COLUMN_X[column], round(171 + row * ROW_PITCH))
            cv2.circle(frame, center, RING_RADIUS, SWATCHES[1], -1)
            cells.append(Cell(1, "小麦", 0, 2, center))
    return frame, cells


class VisionTest(unittest.TestCase):
    def test_cell_centers_flag_a_ring_cut_by_the_lower_edge(self):
        frame = list_frame(None)
        for y in (300, 600):
            cv2.circle(frame, (136, y), 28, SWATCHES[1], -1)
        frame[612:658, 79:377] = (230, 240, 245)
        found = {center[1] // 10: clipped for _, center, clipped in cell_centers(frame)}
        self.assertEqual(found.pop(30), None)
        self.assertEqual(list(found.values()), ["bottom"])

    def test_rank_matcher_names_an_outlined_icon_and_refuses_a_tie(self):
        icons = np.zeros((3, 64, 64, 4), np.uint8)
        cv2.circle(icons[0], (32, 32), 22, (40, 60, 220, 255), -1)  # red disc
        cv2.rectangle(icons[1], (12, 16), (52, 48), (200, 120, 40, 255), -1)  # blue block
        cv2.fillPoly(icons[2], [np.array([(32, 8), (56, 54), (8, 54)])], (60, 180, 60, 255))  # green triangle
        names = ["红点", "蓝块", "绿角"]
        panel = np.full((720, 1280, 3), (230, 240, 245), np.uint8)
        cv2.circle(panel, (204, 300), 29, SWATCHES[0], -1)
        # The cooking list draws the icon with a dark outline the atlas lacks.
        icon = cv2.resize(icons[1], (58, 58), interpolation=cv2.INTER_AREA)
        alpha = icon[..., 3:] / 255
        outline = cv2.dilate((alpha[..., 0] > .5).astype(np.uint8), np.ones((5, 5), np.uint8))
        area = panel[271:329, 175:233]
        area[outline > 0] = (50, 70, 85)
        area[:] = (icon[..., :3] * alpha + area * (1 - alpha)).astype(np.uint8)
        matcher = RankMatcher(names, icons, {0: frozenset(names)})
        self.assertEqual(matcher.identify(panel, (204, 300), 0), "蓝块")
        self.assertIsNone(matcher.identify(panel, (204, 300), 1))  # no candidates of that rank
        twins = np.stack([icons[1], icons[1], icons[0]])
        self.assertIsNone(RankMatcher(names, twins, {0: frozenset(names)}).identify(panel, (204, 300), 0))

    def test_overlay_thumbnails_keep_the_latest_pictures(self):
        pictures = [np.full((80, 80, 3), i, np.uint8) for i in range(MAX_PICTURES + 2)]
        thumbs = _thumbnails(pictures, 45)
        self.assertEqual(len(thumbs), MAX_PICTURES)
        self.assertEqual(thumbs[0].shape, (45, 45, 4))
        self.assertEqual(int(thumbs[-1][0, 0, 0]), MAX_PICTURES + 1)

    def test_thumb(self):
        self.assertEqual(inventory_thumb(list_frame((200, 255))), (200, 255))
        self.assertIsNone(inventory_thumb(list_frame(None)))

    def test_scroll_advances_only_after_the_thumb_moves(self):
        ops = FakeOps([list_frame((140, 195))])
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        with self.assertRaises(DetectionFailed):
            vision.scroll(Observation(list_frame((140, 195))))  # never moves
        ops = FakeOps([list_frame((175, 230))])
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        moved = vision.scroll(Observation(list_frame((140, 195))))
        self.assertIsNotNone(moved)
        self.assertEqual([call[0] for call in ops.sent], ["drag"])  # the scrollbar goes first
        self.assertIsNone(vision.scroll(Observation(list_frame((560, 615)))))  # already at the end

    def test_a_stop_is_never_read_as_the_end_of_the_list(self):
        from maapetit.agent.task_control import TaskStopped

        ops = FakeOps([list_frame((175, 230))])
        ops.stopped = True
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        with self.assertRaises(TaskStopped):
            vision.scroll(Observation(list_frame((140, 195))))

    def test_scroll_keeps_the_method_that_worked(self):
        still = list_frame((140, 195))
        # The drag does nothing (two looks), the wheel moves the list.
        ops = FakeOps([still, still, list_frame((175, 230))])
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        self.assertIsNotNone(vision.scroll(Observation(still)))
        self.assertEqual([call[0] for call in ops.sent], ["drag", "wheel"])
        ops.sent.clear()
        ops.frames = [list_frame((210, 265))]
        self.assertIsNotNone(vision.scroll(Observation(list_frame((175, 230)))))
        self.assertEqual([call[0] for call in ops.sent], ["wheel"])  # no second try of the drag

    def test_a_scroll_reported_unsent_is_checked_before_another_method(self):
        # 004: a wheel can fail after some ticks took effect. The thumb moved: take the page.
        ops = FakeOps([list_frame((175, 230))], results={"drag": False})
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        self.assertIsNotNone(vision.scroll(Observation(list_frame((140, 195)))))
        self.assertEqual([call[0] for call in ops.sent], ["drag"])

    def test_an_unsent_scroll_that_left_the_list_still_tries_the_next_method(self):
        still = list_frame((140, 195))
        ops = FakeOps([still, still, list_frame((175, 230))], results={"drag": False})
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        self.assertIsNotNone(vision.scroll(Observation(still)))
        self.assertEqual([call[0] for call in ops.sent], ["drag", "wheel"])
        self.assertIn("输入没有确认发出", ops.logs[0])

    def test_a_stop_during_a_scroll_sends_nothing_more(self):
        ops = FakeOps([list_frame((140, 195))], results={"drag": False}, stop_after="drag")
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        with self.assertRaises(TaskStopped):
            vision.scroll(Observation(list_frame((140, 195))))
        self.assertEqual([call[0] for call in ops.sent], ["drag"])

    def test_a_stop_after_a_category_click_clicks_no_more(self):
        frame = list_frame((140, 195))
        ops = FakeOps([frame], texts=["水果类", "水果类"], stop_on_wait=True)
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        with self.assertRaises(TaskStopped):
            vision.select_category(0, "全部")
        self.assertEqual([call[0] for call in ops.sent], ["click"])

    def test_a_page_moves_less_than_one_screen_minus_a_row(self):
        thumb = (140, 195)
        length = thumb[1] - thumb[0] + 1
        ops = FakeOps([list_frame((175, 230))])
        vision = CookingInventoryVision(ops, atlas=None)  # type: ignore[arg-type]
        vision.scroll(Observation(list_frame(thumb)))
        (_, start, end), = ops.sent
        planned = CookingInventoryVision.content_shift((start[1], start[1] + length - 1), (end[1], end[1] + length - 1))
        self.assertLess(abs(planned - PAGE_SHIFT), SCROLL_VIEW / length)
        self.assertLess(PAGE_SHIFT + ROW_PITCH / 2, MAX_PAGE_SHIFT + 1)
        # A move that leaves no row whole on both pages is refused.
        too_far = round(MAX_PAGE_SHIFT * length / SCROLL_VIEW) + 3
        ops = FakeOps([list_frame((140 + too_far, 195 + too_far))])
        with self.assertRaises(DetectionFailed):
            CookingInventoryVision(ops, atlas=None).scroll(Observation(list_frame(thumb)))  # type: ignore[arg-type]

    def test_a_short_list_ends_only_with_blank_space_below(self):
        vision = CookingInventoryVision(FakeOps([np.zeros((720, 1280, 3), np.uint8)]), atlas=None)  # type: ignore[arg-type]
        frame, cells = short_list(2, columns=3)
        self.assertTrue(vision.fits_one_screen(Observation(frame), cells))
        self.assertTrue(vision.fits_one_screen(Observation(short_list(0)[0]), []))  # an empty list, all blank
        frame, cells = short_list(2, track=True)
        self.assertFalse(vision.fits_one_screen(Observation(frame), cells))  # a track: not a short list
        frame, cells = short_list(6)
        self.assertFalse(vision.fits_one_screen(Observation(frame), cells))  # no room for a blank row below
        frame, cells = short_list(2)
        cv2.circle(frame, (COLUMN_X[1], round(171 + 2 * ROW_PITCH)), RING_RADIUS, SWATCHES[0], -1)
        self.assertFalse(vision.fits_one_screen(Observation(frame), cells))  # a stack the rings missed
        frame, cells = short_list(2, columns=2)
        cv2.circle(frame, (COLUMN_X[2], round(171 + ROW_PITCH)), RING_RADIUS, SWATCHES[0], -1)
        self.assertFalse(vision.fits_one_screen(Observation(frame), cells))  # one right of the last stack
        clipped = [*cells[:-1], Cell(1, "小麦", 0, 2, cells[-1].center, "bottom")]
        self.assertFalse(vision.fits_one_screen(Observation(short_list(2, columns=2)[0]), clipped))

    def test_the_grid_places_recorded_rows(self):
        cells = [Cell(2, None, 1, 1, (x, y), None) for y in (171, 241, 310, 380, 449, 519) for x in COLUMN_X]
        grid = PageGrid.of(cells)
        assert grid is not None
        self.assertEqual(sorted(grid.whole), list(range(6)))
        self.assertTrue(all(sorted(row) == [0, 1, 2, 3] for row in grid.whole.values()))
        self.assertIsNone(PageGrid.of([Cell(2, None, 1, 1, (136, 589), "bottom")]))
        off = PageGrid.of([*cells, Cell(2, None, 1, 1, (170, 171), None)])
        assert off is not None
        self.assertEqual(off.off_grid, 1)

    def test_mode_reads_the_bottom_left_button(self):
        frame = np.zeros((720, 1280, 3), np.uint8)
        self.assertEqual(CookingInventoryVision(FakeOps([frame], ["退出自由烹饪"]), None).mode(Observation(frame)), "free")  # type: ignore[arg-type]
        self.assertEqual(CookingInventoryVision(FakeOps([frame], ["切换至自由烹饪"]), None).mode(Observation(frame)), "catalog")  # type: ignore[arg-type]


@unittest.skipUnless(os.environ.get("MAAPETIT_TEST_FRAMES"), "needs recorded free-cooking frames (UID masked)")
class ReplayTest(unittest.TestCase):
    """Run with MAAPETIT_TEST_FRAMES pointing at 1280x720 PNGs of the 全部 list."""

    def test_recorded_pages_name_most_cells(self):
        import cv2

        from maapetit.agent.recipe_vision import IngredientAtlas

        atlas = IngredientAtlas(ROOT / "resource/data/cuisine_ingredient_icons.npz")
        vision = CookingInventoryVision(FakeOps([np.zeros((720, 1280, 3), np.uint8)]), atlas)  # type: ignore[arg-type]
        total = named = 0
        for path in sorted(Path(os.environ["MAAPETIT_TEST_FRAMES"]).glob("*.png")):
            cells = vision.cells(Observation(cv2.imread(str(path)))).cells
            total += len(cells)
            named += sum(c.name is not None for c in cells)
        self.assertGreater(total, 0)
        self.assertGreaterEqual(named / total, 0.9)


if __name__ == "__main__":
    unittest.main()
