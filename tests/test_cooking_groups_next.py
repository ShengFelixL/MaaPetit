"""Ingredient groups in a cooking plan (``l4.cooking_groups``) and the file they are read from."""

import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

from maapetit.agent.ingredient_groups import (
    IngredientGroup,
    IngredientGroupError,
    groups_path,
    read_ingredient_groups,
)
from maapetit.agent.next.l3 import NO_RESERVE, Reserve
from maapetit.agent.next.l4.cooking_auto_cook import Recipes, auto_cook_task, parse_plan
from maapetit.agent.next.l4.cooking_groups import PRESETS, Groups, needs_stored
from maapetit.agent.next.l4.cooking_unlock import UnlockData
from tests import test_cooking_auto_cook_next as kitchen_tests

SALMON, BLUE = "鲑鱼", "蓝带荷包鱼"
RECIPES = Recipes.load()
IDS = {name: material for material, name in RECIPES.materials.items()}


def groups(**stored):
    return Groups(RECIPES.materials, RECIPES.tags, {
        key: IngredientGroup("组", {IDS[name]: stars for name, stars in items.items()}) for key, items in stored.items()})


def parse(materials, stored=None, keep=None, recipe="时鱼汤"):
    notes: list[str] = []
    entries, _ = parse_plan([{"recipe": recipe, "portions": 5, "materials": materials}], RECIPES, 0, keep=keep,
                            notes=notes, groups=stored or groups())
    return entries[0], notes


class ExpandTest(unittest.TestCase):
    def test_a_built_in_group_is_every_accepted_ingredient_of_its_kind(self):
        entry, notes = parse(["group:freshwater_fish", None])
        accepts = RECIPES.slots["时鱼汤"][0]
        self.assertEqual(set(entry.choices[0].names),
                         {name for name in accepts if "freshwater_fish" in RECIPES.tags[name]})
        self.assertEqual((entry.choices[0].caps, notes), ((), []))
        for preset in PRESETS:
            self.assertTrue(groups().members(f"group:{preset}"), preset)

    def test_a_group_and_single_ingredients_go_together(self):
        stored = groups(**{"u-a": {SALMON: 1, "小麦": None}})  # wheat does not fit the slot
        entry, notes = parse([["group:u-a", IDS[BLUE]], None], stored)
        self.assertEqual((entry.choices[0].names, entry.choices[0].caps, notes), ((SALMON, BLUE), ((SALMON, 1),), []))
        self.assertEqual(entry.choices[0].reserve, Reserve(stars=(1,)))

    def test_one_group_serves_several_dishes_and_slots(self):
        stored = groups(**{"u-a": {SALMON: 2, BLUE: None}})
        plan = [{"recipe": name, "portions": 1, "materials": ["group:u-a", "group:u-a"]} for name in ("时鱼汤", "汤汁番茄鱼")]
        entries, _ = parse_plan(plan, RECIPES, 0, groups=stored)
        for entry in entries:
            fitting = [index for index, slot in enumerate(RECIPES.slots[entry.recipe]) if SALMON in slot][:2]
            self.assertEqual([choice.index for choice in entry.choices], fitting)
            self.assertTrue(all(choice.names == (SALMON, BLUE) for choice in entry.choices))

    def test_an_ingredient_named_twice_goes_by_the_looser_limit(self):
        stored = groups(**{"u-a": {SALMON: 1}, "u-b": {SALMON: 2}})
        self.assertEqual(parse([["group:u-a", "group:u-b"], None], stored)[0].choices[0].caps, ((SALMON, 2),))
        self.assertEqual(parse([["group:u-a", IDS[SALMON]], None], stored)[0].choices[0].caps, ())
        self.assertEqual(parse([[IDS[SALMON], "group:u-a"], None], stored)[0].choices[0].caps, ())

    def test_the_star_limit_holds_together_with_the_reserve(self):
        stored = groups(**{"u-a": {SALMON: 2, BLUE: None}})
        entry, _ = parse(["group:u-a", None], stored, {SALMON: Reserve((0, 4, 0, 0), (1, 3))})
        self.assertEqual(entry.choices[0].reserve, Reserve((0, 4, 0, 0), (1,)))
        entry, notes = parse(["group:u-a", None], stored, {SALMON: Reserve(stars=(3,))})
        self.assertEqual(entry.choices[0].names, (BLUE,))
        self.assertIn("和保留数量里设的星级范围没有重合", notes[0])
        entry, notes = parse(["group:u-a", None], stored, {SALMON: Reserve(total=5)})
        self.assertEqual(entry.choices[0].names, (BLUE,))
        self.assertIn("旧格式", notes[0])

    def test_a_deleted_group_leaves_the_rest_or_the_game(self):
        entry, notes = parse([["group:u-gone", IDS[SALMON]], None])
        self.assertEqual((entry.choices[0].names, entry.unknown), ((SALMON,), ()))
        self.assertEqual(notes, ["「时鱼汤」第 1 格选的食材组已经删除，不用它"])
        entry, _ = parse(["group:u-gone", None])
        self.assertEqual((entry.choices, entry.unknown), ((), (0,)))
        entry, notes = parse(["group:flower", None])
        self.assertEqual((entry.choices, notes), ((), ["「时鱼汤」第 1 格选的食材组里没有能放进这一格的食材"]))

    def test_free_cooking_holds_the_ingredient_to_the_limit(self):
        data = UnlockData.load()
        name = next(name for name, recipe in data.recipes.items() if recipe.category == "free"
                    and SALMON in (recipe.slots[0].names or ()))
        entry, _ = parse(["group:u-a"], groups(**{"u-a": {SALMON: 1, BLUE: None}}), recipe=name)
        dish, why = data.dish(name, lambda text: 0, 3, entry.choices)
        self.assertEqual(why, "")
        assert dish is not None
        self.assertEqual(dish.slots[0].candidates, (SALMON, BLUE))
        self.assertFalse(dish.reserve(SALMON).allows(2, 3))
        self.assertEqual(dish.reserve(BLUE), NO_RESERVE)


class StoredGroupsTest(unittest.TestCase):
    def write(self, folder, value):
        path = groups_path(Path(folder))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(value if isinstance(value, str) else json.dumps(value), encoding="utf-8")

    def test_what_the_client_saved_is_read(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertEqual(read_ingredient_groups(Path(folder)), {})
            self.write(folder, {"schema_version": 1, "groups": [
                {"id": "u-a", "name": "下饭鱼", "items": [{"id": "41002", "max_stars": 1}, {"id": "41006"}]}]})
            self.assertEqual(read_ingredient_groups(Path(folder)),
                             {"u-a": IngredientGroup("下饭鱼", {"41002": 1, "41006": None})})
            for bad in ("{", {"schema_version": 2, "groups": []}, {"schema_version": 1},
                        {"schema_version": 1, "groups": [{"id": "u-a", "name": "鱼"}]},
                        {"schema_version": 1, "groups": [{"id": "u-a", "name": "鱼", "items": [{"id": "1", "max_stars": 9}]}]}):
                self.write(folder, bad)
                with self.subTest(bad=bad), self.assertRaises(IngredientGroupError):
                    read_ingredient_groups(Path(folder))

    def test_the_file_is_only_needed_for_the_users_own_groups(self):
        self.assertFalse(needs_stored([{"recipe": "时鱼汤", "materials": ["group:any_fish", None]}]))
        self.assertTrue(needs_stored([{"recipe": "时鱼汤", "materials": [None, ["41002", "group:u-a"]]}]))
        self.assertFalse(needs_stored("时鱼汤*5"))

    def test_groups_that_do_not_read_cook_nothing(self):
        logs: list[str] = []
        stove = SimpleNamespace(log=logs.append)

        def broken():
            raise IngredientGroupError("食材组文件无法读取。")

        plan = [{"recipe": "时鱼汤", "portions": 1, "materials": ["group:u-a", None]}]
        with patch("maapetit.agent.next.l4.cooking_auto_cook.run_plan") as run:
            self.assertFalse(auto_cook_task(kitchen_tests.parts(None, stove), {"plan": plan}, broken))
        run.assert_not_called()
        self.assertIn("食材组文件无法读取。没有做菜。", logs[-1])


if __name__ == "__main__":
    unittest.main()
