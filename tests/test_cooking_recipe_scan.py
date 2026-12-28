"""扫描料理菜谱（重构版）: card tiers, header counts, the L3 tab walk and the report."""

from contextlib import nullcontext
import json
import unittest
from pathlib import Path
from types import SimpleNamespace
from typing import cast
from unittest.mock import patch

import cv2
import numpy as np
import pytest

from maapetit.agent.cooking.recipes.l2.recipe_list import (
    PENDING,
    THUMB_BOTTOM,
    RecipeCard,
    RecipePage,
    RecipeListVision,
    DishAtlas,
    DishGuess,
    card_proficiency,
    parse_count,
)
from maapetit.agent.cooking.recipes.l3.recipe_list import RECIPE_TABS, RecipeListMacros, TabReading
from maapetit.agent.cooking.recipes.l4 import recipe_scan
from maapetit.agent.cooking.recipes.l4.recipe_scan import load_categories, recipe_changes, recipe_scan_task
from maapetit.agent.layers.l1 import STALE, BasicOps, Command, Observation, Sent
from maapetit.agent.layers.l2.closed_loop import STALE_LOOKS, DetectionFailed
from maapetit.agent.layers.l3.coverage import Part, Whole
from maapetit.agent.layers.l3.failure import MacroFailed
from maapetit.agent.layers.l4 import task_report
from maapetit.agent.shared.item_icons import DISH_ATLAS

CENTER = (200, 200)


def card_frame(paint):
    """A frame with a plain card whose bottom row (y 250-272, x 150-250) ``paint`` fills in."""
    frame = np.full((720, 1280, 3), (120, 130, 140), np.uint8)
    paint(frame)
    return frame


def hats(count, color=(200, 235, 240)):
    def paint(frame):
        for i in range(count):
            x = 160 + i * 22
            cv2.rectangle(frame, (x, 254), (x + 13, 265), color, -1)
    return paint


class CardTierTest(unittest.TestCase):
    def test_bottom_row_marks(self):
        def ribbon(frame):
            frame[250:272, 150:250] = (170, 160, 80)

        def badge(frame):
            cv2.rectangle(frame, (170, 252), (230, 270), (60, 170, 230), -1)

        self.assertEqual(card_proficiency(card_frame(ribbon), CENTER), PENDING)
        self.assertEqual(card_proficiency(card_frame(badge), CENTER), 4)
        for count in (1, 2, 3):
            self.assertEqual(card_proficiency(card_frame(hats(count)), CENTER), count)

    def test_dimmed_hats_are_counted_from_brightness(self):
        self.assertEqual(card_proficiency(card_frame(hats(2, color=(175, 180, 185))), CENTER), 2)

    def test_unclear_row_is_none(self):
        self.assertIsNone(card_proficiency(card_frame(lambda frame: None), CENTER))
        self.assertIsNone(card_proficiency(card_frame(hats(4)), CENTER))
        self.assertIsNone(card_proficiency(card_frame(lambda frame: None), (1270, 710)))

    def test_squeezed_capture_is_resized(self):
        frame = card_frame(hats(3))
        squeezed = cv2.resize(frame, (1280, 650), interpolation=cv2.INTER_AREA)
        center = (CENTER[0], round(CENTER[1] * 650 / 720))
        self.assertEqual(card_proficiency(squeezed, center, (1.0, 650 / 720)), 3)


class DishAtlasTest(unittest.TestCase):
    """The card's picture names the dish without a click, also on a squeezed (16:10) capture."""

    @classmethod
    def setUpClass(cls):
        atlas = DishAtlas.load()
        assert atlas is not None
        cls.atlas = atlas
        cls.names = [str(name) for name in np.load(DISH_ATLAS)["names"]][:40]

    def card(self, name, scales=(1.0, 1.0), fade=0.0):
        sx, sy = scales
        frame = np.full((720, 1280, 3), (190, 205, 120), np.uint8)
        icon = self.atlas._icons[name]
        w, h = round(62 * sx), round(62 * sy)
        small = cv2.resize(icon, (w, h), interpolation=cv2.INTER_AREA).astype(np.float32)
        alpha = small[..., 3:4] / 255.0
        x, y = 200 - w // 2, 300 - h // 2
        region = frame[y:y + h, x:x + w].astype(np.float32)
        art = small[..., :3] * (1 - fade) + 255 * fade
        frame[y:y + h, x:x + w] = (art * alpha + region * (1 - alpha)).astype(np.uint8)
        return frame

    def test_pictures_name_their_dish(self):
        for name in self.names[::7]:
            for scales, fade in (((1.0, 1.0), 0.0), ((1.0, 0.9), 0.0), ((1.0, 1.0), 0.45)):
                with self.subTest(name=name, scales=scales, fade=fade):
                    guess = self.atlas.guess(self.card(name, scales, fade), (200, 300), self.names, scales)
                    self.assertEqual(guess.name, name)
                    self.assertTrue(guess.confident, guess)

    def test_an_empty_card_is_not_named(self):
        frame = np.full((720, 1280, 3), (190, 205, 120), np.uint8)
        self.assertFalse(self.atlas.guess(frame, (200, 300), self.names).confident)
        self.assertEqual(DishAtlas.load(Path("/nonexistent.npz")), None)


class ParseCountTest(unittest.TestCase):
    def test_header_counts(self):
        self.assertEqual(parse_count("16/43"), (16, 43))
        self.assertEqual(parse_count(" 3／32 "), (3, 32))
        self.assertIsNone(parse_count("50/43"))
        self.assertIsNone(parse_count("16/"))
        self.assertIsNone(parse_count("宴客"))


class TabReadingTest(unittest.TestCase):
    def test_complete_needs_the_header_and_every_name(self):
        reading = TabReading(0, "简单", "simple", (2, 44), {"甲": 1, "乙": 4, "丙": PENDING}, ended=True)
        self.assertEqual(reading.mastered, 2)
        self.assertIsNone(reading.unread)
        reading.missed = 1
        self.assertEqual(reading.unread, "已掌握 2/2，有 1 张没读出菜名")
        self.assertIsNotNone(TabReading(3, "秘制", "secret", None, {"甲": 1}).unread)
        self.assertIsNotNone(TabReading(0, "简单", "simple", (3, 44), {"甲": 1, "乙": 2}, ended=True).unread)

    def test_a_matching_count_without_the_end_is_not_complete(self):
        # The count leaves out 待掌握 cards: a walk that stopped early may not have reached them.
        reading = TabReading(0, "简单", "simple", (2, 44), {"甲": 1, "乙": 4})
        self.assertEqual(reading.unread, "没有翻到列表底部")

    def test_secret_tab_lists_only_learned_recipes_so_reading_it_to_the_end_completes_it(self):
        self.assertIsNone(TabReading(3, "秘制", "secret", None, {"甲": 1}, ended=True).unread)
        for reading in (TabReading(3, "秘制", "secret", None, {"甲": 1}, missed=1, ended=True),
                        TabReading(3, "秘制", "secret", None, {"甲": 1}, padlocks=True, ended=True),
                        TabReading(0, "简单", "simple", None, {"甲": 1}, ended=True)):
            self.assertEqual(reading.unread, "没有显示收集数")


class RecipeChangesTest(unittest.TestCase):
    CATEGORIES = {"simple": ["甲", "乙", "丙", "丁"], "secret": ["戊", "己"]}

    def test_complete_tab_locks_the_unread_and_pending_is_tier_zero(self):
        readings = [
            Whole(TabReading(0, "简单", "simple", (2, 4), {"甲": 1, "乙": None, "丙": PENDING}, ended=True)),
            Part(TabReading(3, "秘制", "secret", None, {"戊": 4}), "没有翻到列表底部"),
        ]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual(unlocked, {"甲": 1, "乙": None, "丙": 0, "戊": 4})
        self.assertEqual(locked, ["丁"])
        self.assertEqual(len(notes), 1)
        self.assertIn("秘制", notes[0])

    def test_secret_tab_read_to_the_end_locks_the_rest(self):
        readings = [Whole(TabReading(3, "秘制", "secret", None, {"戊": 4}, ended=True))]
        unlocked, locked, notes = recipe_changes(readings, self.CATEGORIES)
        self.assertEqual((unlocked, locked, notes), ({"戊": 4}, ["己"], []))

    def test_a_tab_seen_in_part_leaves_the_unread_alone_and_says_why(self):
        # The count alone is not enough: it leaves out 待掌握 cards, which a walk that stopped early may not have reached.
        seen = TabReading(0, "简单", "simple", (2, 4), {"甲": 1, "乙": 2})
        unlocked, locked, notes = recipe_changes([Part(seen, "没有翻到列表底部")], self.CATEGORIES)
        self.assertEqual((unlocked, locked), ({"甲": 1, "乙": 2}, []))
        self.assertEqual(notes, ["「简单」没有翻到列表底部，未读到的菜不改记录"])

    def test_categories_match_the_tab_counts(self):
        categories = load_categories()
        self.assertEqual({name: len(categories[name]) for name in ("simple", "signature", "banquet", "secret")},
                         {"simple": 44, "signature": 43, "banquet": 32, "secret": 25})


class FakeRecipeList:
    """Pages of named cards; overlap knows the cards already read by their position.
    ``pictures`` maps a card's dish to what its picture is taken for (absent: not sure)."""

    task = property(lambda self: self)

    def __init__(self, pages, counts, *, unreadable=(), pictures=None):
        self.pages = pages  # list of [(center, name, tier)]
        self.counts = counts
        self.unreadable = set(unreadable)
        self.pictures = pictures or {}
        self.index = 0
        self.clicked = []
        self.selected = None
        self.stopped = False

    def observe(self):
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def wait(self, seconds):
        pass

    def log(self, text):
        pass

    def open_tab(self, index):
        return self.observe()

    def tab_header(self, observation, index):
        return True, self.counts

    def scroll(self, observation, *, upward=False):
        if upward:
            if self.index == 0:
                return None
            self.index -= 1
        else:
            if self.index == len(self.pages) - 1:
                return None
            self.index += 1
        return self.observe()

    def settle(self, observation):
        return observation

    def end_visible(self, page, scales):
        return getattr(self, "end_shown", False) and self.index == len(self.pages) - 1

    def page(self, observation):
        cards = tuple(RecipeCard(center, tier, False) for center, _, tier in self.pages[self.index])
        return RecipePage(cards, 0, (100, 200))

    def thumb(self, observation):
        return self.page(observation).thumb

    def overlap(self, observation, page, previous, anchor, prior_thumb, names):
        if self.index == 0:
            return {}, "start"
        before = {name for _, name, _ in self.pages[self.index - 1]}
        return {center: (name, tier == PENDING) for center, name, tier in self.pages[self.index]
                if name in before}, "thumb"

    def identify(self, observation, card, names):
        name = next(name for center, name, _ in self.pages[self.index] if center == card.center)
        guessed = self.pictures.get(name)
        return DishGuess(guessed, 0.95, 0.4) if guessed else DishGuess(None, 0.3, 0.01)

    def select(self, observation, card):
        self.clicked.append(card.center)
        self.selected = next(name for center, name, _ in self.pages[self.index] if center == card.center)
        return self.observe()

    def selected_name(self, observation, names):
        return None if self.selected in self.unreadable else self.selected


class SpringyCatalog(FakeRecipeList):
    """A short tab with no thumb whose list springs back: every drag reads as a move."""

    def __init__(self, pages, counts, **kwargs):
        super().__init__(pages, counts, **kwargs)
        self.drags = 0

    def scroll(self, observation, *, upward=False):
        if upward:
            return None
        self.drags += 1
        self.index = min(self.index + 1, len(self.pages) - 1)
        return self.observe()

    def page(self, observation):
        cards = tuple(RecipeCard(center, tier, False) for center, _, tier in self.pages[self.index])
        return RecipePage(cards, 0, None)

    def overlap(self, observation, page, previous, anchor, prior_thumb, names):
        return {}, "none"


class TitleLagTest(unittest.TestCase):
    def test_a_title_still_naming_the_card_before_is_read_again(self):
        """The panel can lag the selection border: the same title for another card is read once more."""
        titles = iter(["甲", "甲", "乙"])
        waits = []
        catalog = type("Catalog", (), {
            "task": property(lambda self: self),
            "select": lambda self, observation, card: observation,
            "selected_name": lambda self, observation, names: next(titles),
            "wait": lambda self, seconds: waits.append(seconds),
            "observe": lambda self: "later",
        })()
        macros = RecipeListMacros(catalog, None)  # type: ignore[arg-type]
        self.assertEqual(macros._name_of("now", RecipeCard((80, 170), PENDING, False), {"甲", "乙"})[0], "甲")
        self.assertEqual(macros._name_of("now", RecipeCard((190, 170), PENDING, False), {"甲", "乙"}), ("乙", "later"))
        self.assertEqual(waits, [0.25])


class ReadTabTest(unittest.TestCase):
    PAGES = [
        [((80, 170), "甲", 1), ((190, 170), "乙", PENDING), ((80, 400), "丙", 4)],
        [((80, 170), "丙", 4), ((190, 170), "丁", 2)],
    ]

    def test_a_springy_short_tab_ends_after_two_scrolls_without_new_dishes(self):
        catalog = SpringyCatalog(self.PAGES, (4, 44))
        covered = RecipeListMacros(catalog, None).read_tab(3, {"甲", "乙", "丙", "丁"}, lambda reading: None)
        assert isinstance(covered, Part)  # it stopped without seeing the bottom: nothing is locked from it
        self.assertEqual((covered.seen.proficiencies, covered.missing), ({"甲": 1, "乙": PENDING, "丙": 4, "丁": 2}, "没有翻到列表底部"))
        self.assertEqual(catalog.drags, 3)

    def test_a_short_tab_whose_bottom_shows_ends_there(self):
        catalog = SpringyCatalog(self.PAGES[:1], (2, 44))
        catalog.end_shown = True
        covered = RecipeListMacros(catalog, None).read_tab(3, {"甲", "乙", "丙"}, lambda reading: None)
        self.assertEqual((type(covered), catalog.drags), (Whole, 0))

    def test_each_card_is_clicked_once_and_the_tab_is_complete(self):
        catalog = FakeRecipeList(self.PAGES, (3, 44))
        catalog.index = 1  # the tab opens where it was left; the walk starts from the top
        progress = []
        covered = RecipeListMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, progress.append)
        assert isinstance(covered, Whole)
        self.assertEqual(covered.all.proficiencies, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 4)
        self.assertEqual(len(progress), 4)

    def test_each_click_on_a_page_is_aimed_from_the_picture_the_click_before_took(self):
        # A click makes the page's picture stale. The next card is aimed from the picture the
        # last selection took, so no screenshot is added for it.
        catalog = FakeRecipeList(self.PAGES, (3, 44))
        given, taken = [], []
        select = catalog.select

        def recording(observation, card):
            given.append(observation)
            taken.append(select(observation, card))
            return taken[-1]

        catalog.select = recording  # type: ignore[method-assign]
        RecipeListMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda reading: None)  # type: ignore[arg-type]
        self.assertEqual(len(given), 4)  # 甲 乙 丙 on the first page, 丁 on the second
        self.assertIs(given[1], taken[0])
        self.assertIs(given[2], taken[1])
        self.assertIsNot(given[3], taken[2])  # a new page starts from its own picture

    def test_an_unread_name_keeps_the_tab_incomplete(self):
        catalog = FakeRecipeList(self.PAGES, (3, 44), unreadable={"丁"})
        covered = RecipeListMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda reading: None)
        assert isinstance(covered, Part)
        self.assertEqual((covered.seen.missed, covered.missing), (1, "已掌握 2/3，有 1 张没读出菜名"))

    def test_pictures_name_cards_after_one_checked_click(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeRecipeList(self.PAGES, (3, 44), pictures={name: name for name in names})
        covered = RecipeListMacros(catalog, None).read_tab(0, names, lambda reading: None)
        assert isinstance(covered, Whole)
        self.assertEqual(covered.all.proficiencies, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 1)  # only the first, to check the pictures

    def test_a_wrong_picture_switches_back_to_clicking(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeRecipeList(self.PAGES, (3, 44), pictures={"甲": "丁", "乙": "乙", "丙": "丙", "丁": "丁"})
        macros = RecipeListMacros(catalog, None)
        reading = macros.read_tab(0, names, lambda reading: None)
        self.assertFalse(macros.trust_pictures)
        self.assertEqual(reading.all.proficiencies, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(len(catalog.clicked), 4)

    def test_a_dish_claimed_twice_on_a_page_is_clicked(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeRecipeList(self.PAGES, (3, 44), pictures={"甲": "甲", "乙": "丙", "丙": "丙", "丁": "丁"})
        macros = RecipeListMacros(catalog, None)
        reading = macros.read_tab(0, names, lambda reading: None)
        self.assertTrue(macros.trust_pictures)
        self.assertEqual(reading.all.proficiencies, {"甲": 1, "乙": PENDING, "丙": 4, "丁": 2})
        self.assertEqual(catalog.clicked, [(80, 170), (190, 170), (80, 400)])

    def test_select_dish_clicks_only_the_dish_it_looks_for(self):
        names = {"甲", "乙", "丙", "丁"}
        catalog = FakeRecipeList(self.PAGES, (3, 44), pictures={name: name for name in names})
        macros = RecipeListMacros(catalog, None)
        macros._picture_checked = True
        self.assertTrue(macros.select_dish("丁", "simple", names))
        self.assertEqual(catalog.clicked, [(190, 170)])
        self.assertEqual(catalog.selected, "丁")

    def test_a_pending_dish_is_looked_for_from_the_bottom_up(self):
        """Only 待掌握 cards are clicked, from the bottom; a page with a learned dish ends that."""
        pages = [
            [((80, 170), "甲", 1), ((190, 170), "乙", 2)],
            [((80, 170), "丙", 3), ((190, 400), "丁", PENDING)],
            [((80, 170), "戊", PENDING), ((190, 170), "己", PENDING), ((80, 400), "庚", 2)],
        ]
        names = {"甲", "乙", "丙", "丁", "戊", "己", "庚"}

        class Dimmed(FakeRecipeList):
            def page(self, observation):  # 庚: learned, short of ingredients (sorted below)
                return RecipePage(tuple(RecipeCard(center, tier, name == "庚")
                                         for center, name, tier in self.pages[self.index]), 0, (100, 200))

        catalog = Dimmed(pages, (3, 44))
        macros = RecipeListMacros(catalog, None)
        self.assertTrue(macros.select_dish("丁", "simple", names, pending=True))
        self.assertEqual(catalog.clicked, [(80, 170), (190, 170), (190, 400)])
        self.assertEqual(catalog.selected, "丁")
        # Not among them: the walk from the top follows.
        catalog = Dimmed(pages, (3, 44))
        macros = RecipeListMacros(catalog, None)
        self.assertTrue(macros.select_dish("乙", "simple", names, pending=True))
        self.assertEqual(catalog.clicked, [(80, 170), (190, 170), (190, 400), (80, 170), (190, 170)])
        self.assertEqual(catalog.selected, "乙")

    def test_a_walk_that_cannot_reach_the_top_does_not_start_halfway(self):
        class Endless(FakeRecipeList):
            def scroll(self, observation, *, upward=False):
                return self.observe()  # always "moved", never at the top

        with self.assertRaises(MacroFailed):
            RecipeListMacros(Endless(self.PAGES, (3, 44)), None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)

    def test_a_list_that_does_not_move_fails_the_tab(self):
        class Stuck(FakeRecipeList):
            def scroll(self, observation, *, upward=False):
                if upward:
                    return None
                raise DetectionFailed("菜谱列表向下翻不动")

        with self.assertRaises(MacroFailed):
            RecipeListMacros(Stuck(self.PAGES, (3, 44)), None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)

    def test_the_end_is_judged_on_the_picture_the_scroll_looked_at(self):
        class Flicker(FakeRecipeList):
            # The settled page showed a thumb; the picture the scroll looked at did not.
            def thumb(self, observation):
                return None

        catalog = Flicker(self.PAGES, (3, 44))
        covered = RecipeListMacros(catalog, None).read_tab(0, {"甲", "乙", "丙", "丁"}, lambda r: None)
        assert isinstance(covered, Part)
        self.assertEqual(covered.missing, "没有翻到列表底部")

    def test_stop_propagates_and_is_not_read_as_a_failure(self):
        from maapetit.agent.task_control import TaskStopped
        catalog = FakeRecipeList(self.PAGES, (3, 44))
        catalog.stopped = True
        with self.assertRaises(TaskStopped):
            RecipeListMacros(catalog, None).read_tab(0, {"甲"}, lambda reading: None)



class CatalogOps:
    """A scripted L1 for the recipe list: each input returns a ``Command`` in the state given, or
    the states of a list in turn (the last one repeats). A ``STALE`` command sends nothing.

    ``aims`` records each input's point (when it has one) and the observation it named as basis."""

    stopped = False

    def __init__(self, **results):
        self.results = {name: list(state) if isinstance(state, list) else [state] for name, state in results.items()}
        self.sent = []
        self.aims = []
        self.looks = 0

    def _send(self, name, point=None, basis=None):
        states = self.results.get(name, [Sent.SENT])
        state = states.pop(0) if len(states) > 1 else states[0]
        command = state if isinstance(state, Command) else Command(state)
        self.aims.append((name, point, basis))
        if not command.stale:
            self.sent.append(name)
        return command

    def observe(self):
        self.looks += 1
        return Observation(np.zeros((720, 1280, 3), np.uint8))

    def drag(self, start, end, *, duration_ms, end_hold_ms=0, basis=None):
        return self._send("drag", start, basis)

    def native_wheel(self, x, y, *, delta, basis=None):
        return self._send("native_wheel", (x, y), basis)

    def wheel(self, x, y, *, dy, ticks, basis=None):
        return self._send("wheel", (x, y), basis)

    def click(self, x, y, *, post_delay=0.45, basis=None):
        return self._send("click", (x, y), basis)

    def wait(self, seconds):
        pass

    def log(self, text):
        pass


class CatalogScrollTest(unittest.TestCase):
    MODULE = "maapetit.agent.cooking.recipes.l2.recipe_list"

    @staticmethod
    def top_page(*, offset=0, icon=50):
        frame = np.full((720, 1280, 3), 110, np.uint8)
        # The bright background hides the first eight pixels of the scroll thumb.
        frame[88:235, 431:442] = 177
        frame[86:96, 428:430] = 192
        for x in (97, 229, 360):
            frame[92 + offset:235 + offset, x - 60:x + 60] = (224, 248, 254)
            frame[136 + offset:176 + offset, x - 20:x + 20] = icon
        return Observation(frame)

    def test_same_first_recipes_after_a_sent_drag_confirm_the_obscured_top(self):
        ops = CatalogOps()
        vision = RecipeListVision(cast(BasicOps, ops))
        page = self.top_page()
        self.assertEqual(vision.thumb(page), (97, 235))
        with patch.object(ops, "observe", return_value=self.top_page()):
            self.assertIsNone(vision.scroll(page, upward=True))
        self.assertEqual(ops.sent, ["drag"])

    def test_only_a_confirmed_upward_input_and_a_stationary_top_row_count(self):
        page = self.top_page()
        for state, after, upward in (
            (Sent.NOT_SENT, page, True),
            (Sent.UNCERTAIN, page, True),
            (Sent.SENT, page, False),
            (Sent.SENT, self.top_page(icon=150), True),
            (Sent.SENT, self.top_page(offset=8), True),
        ):
            with self.subTest(state=state, upward=upward):
                ops = CatalogOps(drag=state, native_wheel=state, wheel=state)
                vision = RecipeListVision(cast(BasicOps, ops))
                with patch.object(ops, "observe", return_value=after), self.assertRaises(DetectionFailed):
                    vision.scroll(page, upward=upward)

    def test_elastic_pull_off_the_top_is_not_another_page(self):
        ops = CatalogOps()
        vision = RecipeListVision(cast(BasicOps, ops))
        stretched = self.top_page(offset=24)
        stretched.frame[218:235, 431:442] = 110
        page = self.top_page()
        frames = iter((stretched, stretched, self.top_page(offset=12)))
        with patch.object(ops, "observe", side_effect=lambda: next(frames, page)):
            self.assertIsNone(vision.scroll(page, upward=True))
        self.assertEqual(len(ops.sent), 1)

    def test_stationary_recipes_in_the_middle_are_not_the_top(self):
        ops = CatalogOps()
        vision = RecipeListVision(cast(BasicOps, ops))
        page = self.top_page()
        page.frame[:, 428:444] = 110
        page.frame[300:438, 431:442] = 177
        with patch.object(ops, "observe", return_value=page), self.assertRaises(DetectionFailed):
            vision.scroll(page, upward=True)

    def test_background_edge_does_not_split_a_thumb_at_the_top(self):
        ops = CatalogOps()
        vision = RecipeListVision(ops)  # type: ignore[arg-type]
        frame = np.full((720, 1280, 3), 85, np.uint8)
        frame[88:227, 431:442] = 170
        frame[136:149, 428:430] = 185
        page = Observation(frame)
        self.assertIsNone(vision.scroll(page, upward=True))
        self.assertEqual(ops.sent, [])
        # Two distinct bright marks separated by the track must stay separate.
        frame[136:149, 428:444] = 85
        thumb = vision.thumb(Observation(frame))
        self.assertIsNotNone(thumb)
        self.assertGreater(thumb[0], 140)  # type: ignore[index]

    def scroll(self, ops, thumb, moves, *, upward=False):
        """``moves``: what each look after an input shows (moved or not); then nothing moves."""
        looks = iter(moves)
        with patch(f"{self.MODULE}.recipe_thumb", return_value=thumb), \
                patch(f"{self.MODULE}.catalog_moved", side_effect=lambda *a: next(looks, False)):
            vision = RecipeListVision(ops)  # type: ignore[arg-type]
            return vision.scroll(vision.observe(), upward=upward)

    def test_a_list_short_of_its_end_that_does_not_move_is_not_the_end(self):
        for state in Sent:
            with self.subTest(state=state):
                ops = CatalogOps(drag=state, native_wheel=state, wheel=state)
                with self.assertRaises(DetectionFailed):
                    self.scroll(ops, (300, 360), [False, False])
                with self.assertRaises(DetectionFailed):
                    self.scroll(CatalogOps(drag=state, native_wheel=state, wheel=state), (300, 360), [False, False], upward=True)

    def test_the_thumb_at_the_end_is_the_end(self):
        ops = CatalogOps()
        self.assertIsNone(self.scroll(ops, (THUMB_BOTTOM - 60, THUMB_BOTTOM), []))
        self.assertEqual(ops.sent, [])

    def test_an_uncertain_drag_that_moved_late_is_taken(self):
        ops = CatalogOps(drag=Sent.UNCERTAIN)
        self.assertIsNotNone(self.scroll(ops, (300, 360), [False, True]))  # the second look sees it
        self.assertEqual(ops.sent, ["drag"])

    def test_an_uncertain_or_unsent_drag_falls_back_to_the_wheel(self):
        for state, looks in ((Sent.UNCERTAIN, [False, False, True]), (Sent.NOT_SENT, [True])):
            for thumb in ((300, 360), None):
                with self.subTest(state=state, thumb=thumb):
                    ops = CatalogOps(drag=state)
                    self.assertIsNotNone(self.scroll(ops, thumb, looks))
                    self.assertEqual(ops.sent, ["drag", "native_wheel"])

    def test_a_short_list_a_sent_drag_did_not_move_has_nothing_more(self):
        ops = CatalogOps()
        self.assertIsNone(self.scroll(ops, None, [False]))
        self.assertEqual(ops.sent, ["drag"])

    def selecting(self, ops, pages, selected=(True,)):
        """A vision whose pictures show ``pages`` in turn (card centres per picture, the last
        repeating) and whose selection border shows as ``selected`` says, in turn."""
        vision = RecipeListVision(ops)  # type: ignore[arg-type]
        shown = {}
        borders = list(selected)

        def page(observation):
            if observation.seq not in shown:
                centres = pages.pop(0) if len(pages) > 1 else pages[0]
                shown[observation.seq] = RecipePage(tuple(RecipeCard(c, 1, False) for c in centres), 0, None)
            return shown[observation.seq]

        def border(*args):
            return borders.pop(0) if len(borders) > 1 else borders[0]

        return vision, page, border

    def select(self, ops, card, pages, selected=(True,), observation=None):
        vision, page, border = self.selecting(ops, pages, selected)
        with patch.object(vision, "page", side_effect=page), patch(f"{self.MODULE}.card_selected", side_effect=border):
            return vision.select(observation or ops.observe(), card)

    def test_select_gives_up_only_on_a_click_that_was_not_sent(self):
        card = RecipeCard((200, 300), 1, False)
        self.assertIsNone(self.select(CatalogOps(click=Sent.NOT_SENT), card, [[(200, 300)]]))
        ops = CatalogOps(click=Sent.UNCERTAIN)
        self.assertIsNotNone(self.select(ops, card, [[(200, 300)]]))
        self.assertEqual(ops.sent, ["click"])  # it landed: no second click

    def test_each_click_is_aimed_from_the_picture_it_names(self):
        # The card was read on an earlier picture; the latest one shows it 3 px lower.
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps()
        latest = ops.observe()
        self.assertIsNotNone(self.select(ops, card, [[(80, 303), (200, 303)]], observation=latest))
        self.assertEqual(ops.aims, [("click", (200, 303), latest)])

    def test_a_second_click_is_aimed_from_the_picture_that_showed_no_border(self):
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps()
        self.assertIsNotNone(self.select(ops, card, [[(200, 300)]], selected=(False, False, True)))
        (_, _, first), (_, _, second) = ops.aims
        self.assertIsNot(first, second)
        self.assertEqual(ops.looks, 1 + 2 + 1)  # the caller's, two looks for the border, one after the second click

    def test_a_card_no_longer_where_it_was_is_not_clicked(self):
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps()
        self.assertIsNone(self.select(ops, card, [[(200, 300 + 154)]]))  # the list moved a row
        self.assertEqual(ops.aims, [])
        self.assertEqual(ops.looks, 2)  # the caller's picture and one fresh look

    def test_a_card_missing_from_a_picture_caught_mid_change_is_found_on_a_fresh_look(self):
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps()
        old = ops.observe()
        self.assertIsNotNone(self.select(ops, card, [[], [(200, 300)]], observation=old))
        (_, point, basis), = ops.aims
        self.assertEqual(point, (200, 300))
        self.assertIsNot(basis, old)

    def test_a_stale_click_looks_again_and_aims_from_the_new_picture(self):
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps(click=[STALE, Sent.SENT])
        old = ops.observe()
        self.assertIsNotNone(self.select(ops, card, [[(200, 300)], [(201, 300)]], observation=old))
        (_, point, refused), (_, aimed, basis) = ops.aims
        self.assertIs(refused, old)
        self.assertIsNot(basis, old)
        self.assertEqual((point, aimed), ((200, 300), (201, 300)))
        self.assertEqual(ops.sent, ["click"])

    def test_pictures_that_keep_going_stale_fail_the_action_without_sending(self):
        card = RecipeCard((200, 300), 1, False)
        ops = CatalogOps(click=STALE)
        with self.assertRaises(DetectionFailed):
            self.select(ops, card, [[(200, 300)]])
        self.assertEqual(ops.sent, [])
        self.assertEqual(len(ops.aims), 1 + STALE_LOOKS)

    def test_a_stale_scroll_aims_again_from_a_fresh_picture(self):
        ops = CatalogOps(drag=[STALE, Sent.SENT])
        self.assertIsNotNone(self.scroll(ops, (300, 360), [True]))
        (_, _, first), (_, _, second) = ops.aims
        self.assertIsNot(first, second)
        self.assertEqual(ops.sent, ["drag"])

    def test_a_tab_click_refused_as_stale_reads_the_header_again_first(self):
        ops = CatalogOps(click=[STALE, Sent.SENT])
        vision = RecipeListVision(ops)  # type: ignore[arg-type]
        headers = iter([(False, None), (True, None)])
        with patch.object(vision, "tab_header", side_effect=lambda *a: next(headers)):
            vision.open_tab(1)  # the fresh picture already shows the tab: no click goes out
        self.assertEqual(ops.sent, [])

    def test_a_tab_left_of_the_open_one_is_clicked_where_the_row_closes_up(self):
        """Run of 2026-12-20 12:03: 宴客 open, 招牌 sits at 132, not at 282 (宴客's own label)."""
        from maapetit.agent.cooking.recipes.l2.recipe_list import LIST_TABS

        vision = RecipeListVision(CatalogOps())  # type: ignore[arg-type]
        self.assertEqual([vision.tab_x(index, 0) for index in range(4)], [tab[2] for tab in LIST_TABS])
        vision._open_tab = 2  # 宴客
        self.assertEqual([vision.tab_x(1, attempt) for attempt in range(3)], [132, 282, 132])
        self.assertEqual([vision.tab_x(0, 0), vision.tab_x(3, 0)], [80, 390])
        ops = CatalogOps(click=[Sent.SENT, Sent.SENT])
        vision = RecipeListVision(ops)  # type: ignore[arg-type]
        vision._open_tab = 2
        headers = iter([(False, None), (True, None)])
        with patch.object(vision, "tab_header", side_effect=lambda *a: next(headers)):
            vision.open_tab(1)
        self.assertEqual([point for _, point, _ in ops.aims], [(132, 50)])
        self.assertEqual(vision._open_tab, 1)


# ── the task, and what it reports ───────────────────────────────────────
CASE = json.loads((Path(__file__).parent / "fixtures/tasks/recipe_scan.json").read_text(encoding="utf-8"))
SIMPLE = load_categories()["simple"]


@pytest.fixture
def run(tmp_path, monkeypatch):
    """Runs the task on what each tab reads. Its report, what it said and what stood beside the game."""
    monkeypatch.setattr(recipe_scan, "report_path", lambda: tmp_path / "recipe-scan.json")
    monkeypatch.setattr(task_report, "write_message", lambda *_: None)

    def run(read_tab, params=CASE["params"]):
        logs, shown = [], []
        task = SimpleNamespace(account_key=lambda: "CN:500000001", stopped=False, log=logs.append,
                               overlay=lambda: nullcontext(lambda text, images=(): shown.append(text)))
        done = recipe_scan_task(SimpleNamespace(task=task, enter_recipe_list=lambda: 12, read_tab=read_tab), params)  # type: ignore[arg-type]
        file = tmp_path / "recipe-scan.json"
        return done, json.loads(file.read_text(encoding="utf-8")) if file.exists() else None, logs, shown
    return run


def test_the_report_says_which_dishes_are_unlocked_and_which_are_not(run):
    """A tab that was read whole says it of all its dishes, another one only of those that it showed."""
    said = CASE["runs"][0]["report"]
    read = {name: PENDING if proficiency == 0 else proficiency for name, proficiency in said["unlocked"].items()}

    def read_tab(index, names, progress):
        assert names == set(load_categories()[RECIPE_TABS[index][1]])
        reading = TabReading(index, *RECIPE_TABS[index], (len(read) - 1, 44), read if index == 0 else {})
        progress(reading)
        return Whole(reading) if index == 0 else Part(reading, "没有翻到列表底部")

    done, report, logs, shown = run(read_tab)
    assert done and [report[name] for name in ("account", "account_certain", "status", "kept")] == ["CN:500000001", True, "succeeded", None]
    assert (report["cooking_level"], report["unlocked"]) == (12, said["unlocked"])
    assert set(report["locked"]) == set(SIMPLE) - set(read)
    # Nothing is saved yet, and nobody says that it is.
    assert logs[-1].startswith("菜谱扫描完成：烹饪能力 12 级，已解锁 6 道") and "接着存进当前账号的料理记录" in logs[-1] and "没有翻到列表底部" in logs[-1]
    assert logs[-1] == report["lines"][-1] and logs[-1].startswith(shown[-1])


def test_a_scan_that_does_not_get_through_all_tabs_has_nothing_for_the_record(run):
    def read_tab(index, names, progress):
        if index == 2:
            raise MacroFailed("「宴客」没能回到列表顶部。")
        return Whole(TabReading(index, *RECIPE_TABS[index], (1, 44), {SIMPLE[0]: 1}))

    done, report, logs, shown = run(read_tab)
    assert not done and (report["status"], report["cooking_level"], report["unlocked"], report["locked"]) == ("failed", None, {}, [])
    assert logs == ["菜谱扫描失败：「宴客」没能回到列表顶部。"] and shown[-1] == "菜谱扫描未完成\n「宴客」没能回到列表顶部。"


def test_a_scan_does_not_start_without_a_session(run):
    assert run(None, {}) == (False, None, ["菜谱扫描未开始：菜谱扫描缺少有效的会话编号。"], [])


if __name__ == "__main__":
    unittest.main()
