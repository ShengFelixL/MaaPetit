"""How much of an ingredient 自动做菜 may use: the cases the agent and the client both have to get right."""

import json
from pathlib import Path

import pytest

from maapetit.agent.cooking.catalog import load_kinds
from maapetit.agent.cooking.plans.l4.auto_cook import Recipes, parse_reserve
from maapetit.agent.cooking.plans.l4.explore import QUALITY_RANK
from maapetit.agent.cooking.stock import NO_RESERVE, read_stock

CASES = json.loads((Path(__file__).parent / "fixtures" / "stock_cases.json").read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def recipes():
    return Recipes.load()


@pytest.mark.parametrize("case", CASES, ids=[case["says"] for case in CASES])
def test_the_agent_uses_as_much(case, recipes):
    name, rank, have = case["material"], recipes.quality[case["material"]], case["have"]
    ids = {known: material for material, known in recipes.materials.items()}
    # A row for a whole kind of ingredients stands under the kind's own name.
    asked = {ids[name]: case.get("reserve"), **{kind: case.get(kind) for kind in load_kinds()}}
    keep, notes = parse_reserve({key: value for key, value in asked.items() if value is not None}, recipes)
    stacks = [(stars, rank, count) for stars, count in enumerate(have, start=1 if name in recipes.starred else 0)]
    stock = read_stock(stacks, max_rank=QUALITY_RANK[case["quality"]], reserve=keep.get(name, NO_RESERVE))
    usable = {str(pool.stars or 0): pool.usable for pool in stock.pools if pool.usable}
    assert notes == []
    # As long as no level keeps any, the agent counts them together.
    assert usable == case["usable"] or usable == {"0": sum(case["usable"].values())} and "reserve" not in case


def test_every_kind_of_ingredients_has_a_case():
    assert [kind for kind in load_kinds() if not any(kind in case for case in CASES)] == []
