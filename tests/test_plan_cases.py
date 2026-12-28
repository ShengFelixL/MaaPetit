"""A plan on its way to the agent: it has to make something of every part of what the client sends.

``fixtures/plan_cases.json`` holds the client to what it sends for a saved plan (``client/tests/planCases.test.ts``).
A name only one of the two knows makes the option useless: the agent refuses what it has never heard of, and what nobody
sends does nothing.
"""

import json
from pathlib import Path

import pytest

from maapetit.agent.cooking.plans.l4.auto_cook import PARAMS, Recipes, _is_left_out, only_explore_when_asked, option_value, parse_plan, parse_reserve, settings_from
from maapetit.agent.cooking.plans.l4.groups import Groups

ROOT = Path(__file__).resolve().parents[1]
NODE = "MaaPetit_AutoCook"
CASES = json.loads((Path(__file__).parent / "fixtures" / "plan_cases.json").read_text(encoding="utf-8"))
SENT = pytest.mark.parametrize("sent", [case["sent"] for case in CASES], ids=[case["says"] for case in CASES])


@pytest.fixture(scope="module")
def recipes():
    return Recipes.load()


def read(sent, recipes):
    """What the agent takes ``sent`` for: the settings, what to keep and the dishes. It has nothing to say against any of it."""
    said: list[str] = []
    settings = settings_from(sent, said)
    keep, notes = parse_reserve(sent.get("reserve"), recipes, errors=said)
    dishes = [dish for dish in option_value(sent.get("plan")) or () if not _is_left_out(dish)]
    plan, unknown = parse_plan(dishes, recipes, settings.max_portions, keep=keep, notes=notes, errors=said, groups=Groups(recipes.materials, recipes.tags))
    assert (said, notes, unknown) == ([], [], [])
    return settings, keep, only_explore_when_asked(plan, sent.get("explore") is True)


def one_less(parts):
    """``parts`` without each of them in turn; 0 portions say what none say."""
    return {name: {key: value for key, value in parts.items() if key != name} for name in parts if parts[name] != 0}


def set_by_the_task(part) -> set[str]:
    """The names that the node and its options set, wherever they stand."""
    if isinstance(part, list):
        return {name for one in part for name in set_by_the_task(one)}
    if not isinstance(part, dict):
        return set()
    return {*part.get(NODE, {}).get("custom_action_param", {}), *(name for one in part.values() for name in set_by_the_task(one))}


def test_every_setting_is_known_to_both_sides():
    files = [*(ROOT / "resource/pipeline").glob("**/*.json"), *(ROOT / "tasks").glob("*.json")]
    options = {name for path in files for name in set_by_the_task(json.loads(path.read_text(encoding="utf-8")))}
    assert "max_rounds" in options
    assert set(PARAMS) == options | {name for case in CASES for name in case["sent"]}


@SENT
def test_every_part_counts(sent, recipes):
    first, *others = sent["plan"]
    less = one_less(sent) | {f"plan: {name}": {**sent, "plan": [dish, *others]} for name, dish in one_less(first).items() if name != "recipe"}
    assert [name for name, rest in less.items() if read(rest, recipes) == read(sent, recipes)] == []


@SENT
def test_the_options_of_the_task_say_the_same_as_text(sent, recipes):
    """自动流 keeps the list and the reserve as JSON text."""
    text = {name: json.dumps(sent[name], ensure_ascii=False) for name in ("plan", "reserve")}
    assert read({**sent, **text}, recipes) == read(sent, recipes)
