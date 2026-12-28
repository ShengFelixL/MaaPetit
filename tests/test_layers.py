"""What may use what in the agent's packages on the layered framework (``maapetit.agent.layers``), and where a new module goes.

Every rule says what is wrong and what to do instead. None of them knows a feature by name: a new package is let in as it is
and held to the same rules (``test_a_new_feature_is_let_in_and_held_to_the_same_rules``).

- A rule that stops somebody (``STOPS``) has in ``PAIRS`` a mistake that does harm, which it refuses, and another honest way to
  write the same, which it lets pass. One that cannot tell the two apart only advises (``ADVISES``): what goes by the name of a
  file, or by a word that may be there for another reason. Its line is reported (``_report.py``), and nothing fails.
- What one module took from another before there were places is on the list ``old_crossings.txt``, with the thing that belongs elsewhere. Lines
  only leave it (``test_the_list_of_old_crossings_has_only_what_is_still_used``).
- What is found in a module outside the packages is only reported as well: there somebody may know nothing of them. To refuse that is
  for the maintainers to decide, once nothing of the packages stands outside any more: then ``test_the_program_keeps_the_rule``
  refuses all that ``STOPS`` finds.

What they hold:

- ``layers`` has what is general: how to look, click, turn pages and run a task. Take every name of the game out, and it still
  makes sense. ``shared`` has what is the same in every place of the game: its items, the account, the pictures that show in
  more than one. Every task of the agent may use them, in a package or not: one with a ``Runtime`` of its own puts
  ``RuntimeOps`` over it.
- A feature is about one place and a package of its own, with its layers (``l2``, ``l3``, ``l4``, ``wiring``) beside its data,
  records and recognition. Its layers are its own. Names use the words of the glossary.
- A place where much is done is cut into parts, a folder for each thing (``cooking/slots``), with layers of their own. The parts
  lean one way: what puts several of them together belongs to the one that starts it.
- There is one direction: a feature uses ``shared``, and ``shared`` uses ``layers``. Neither uses what is above it, and features
  do not use each other: what two places need goes below them. A module outside the packages is no way around it: what it loads
  counts as used by whoever imports it (``Tree.reaches``).
- In a package a layer uses only itself and the one directly below, and none uses ``wiring``. What stands beside the layers
  uses none: a picture, or a record, is enough to ask it. ``main`` imports the wiring entries.
- ``l2`` looks at the game, through L1. What only says what a picture shows stands beside the layers.
- In a package the L1 adapter is constructed by ``wiring`` alone. It is not re-exported from the L1 package. Nothing above L1
  imports ``Runtime``.
- The packages and their tests never reach the old cooking modules, not even through a shared module, and those take nothing
  new from the layers: so they can be deleted as they are.
- No layer opens a picture file: that is done beside the layers, once per process.
- A stop is never lost: no layer sleeps outside L1's ``wait``, or catches ``TaskStopped`` (or everything) and goes on.
- Every input that is aimed at a place names the picture it was aimed from (``basis=``), so L1 can refuse it once that is out of date. And
  nobody takes a ``Command`` for yes or no: "uncertain" is neither.
"""

from __future__ import annotations

import ast
from collections import deque
from collections.abc import Iterable, Iterator, Mapping, Sequence
from functools import cache, cached_property
import re
from typing import NamedTuple

import pytest

from tests._packages import ROOT
from tests._report import report

LAYERS = ("l1", "l2", "l3", "l4")
PRIVATE = (*LAYERS, "wiring", "whole")  # a package imported as a whole: any layer can be reached through it
# What ``layers`` has above ``l1``. A module gets in here when every feature can need it and it knows none.
FRAMEWORK = {"checkpoint", "task_report"}
# A module lying about in ``agent`` or ``agent/action`` that starts with such a word belongs to the feature. Only for features
# that have all of theirs together; one that is not here is not looked for.
WORDS = {"cooking": {"cook", "cooking", "cuisine", "dish", "ingredient", "recipe"}, "album": {"album"},
         "backpack": {"backpack", "bag"}, "crafting": {"craft", "crafting"}, "neighbors": {"neighbor", "neighbors"}}
# These stand outside the packages all the same.
OUTSIDE = {"crafting_vision": "for the resident assist", "recipe_hint_window": "the overlay window of every task",
           "action/album_sync": "the stable edition's scan of the album"}
# Words that the glossary (docs/zh-cn/develop/layered-framework.md) has another one for.
RETIRED = {"cuisine": "cooking", "bag": "backpack", "unlock": "explore", "tier": "quality or proficiency"}
A = "maapetit.agent."
ADAPTER = f"{A}layers.l1.runtime_adapter"
RUNTIME = f"{A}daily.runtime"
# What L1 sends inputs with.
INPUT = {RUNTIME, f"{A}navigation.controller", f"{A}mouse_guard"}
# The program itself, on which every task hangs. What these load is no way from one place of the game to another.
EVERYBODY = {"registration.py", "daily/runtime.py"}
# What L1 cannot do yet, so that a task that needs it stays in ``action``: walk, eat, hold a key down, run in the background.
BEYOND_L1 = (f"{A}navigation.", f"{A}stamina"), {"hold_key", "pressed_keys", "allow_background"}

# The stable edition's cooking modules, which the refactored tasks replace (``recipe_hint`` and
# ``recipe_survey`` stay for the hint overlay until that is retired). ``cooking.vision``
# and ``recipe_hint_window`` are not among them: the layers and the resident assist use them too.
OLD_COOKING = {A + name for name in ("action.cooking", "action.recipe_explore", "action.recipe_hint", "recipe_history",
                                     "recipe_inventory", "recipe_result", "recipe_survey", "recipe_vision")}
OLD_TESTS = {"tests.test_cooking_vision", "tests.test_cooking_overlay_locale", "tests.test_recipe_hint"}


# Functions where a stop may end, and why.
STOP_ENDS_HERE = {
    "layers/l4/task_report.py _stopped": "asks whether a stop broke the connection, over that connection",
}
# L1's commands (``BasicOps``); functions annotated to return a Command are added from the source.
L1_COMMANDS = {"click", "click_repeat", "click_panel", "press", "native_click", "wheel", "native_wheel", "drag", "move"}
AIMED = L1_COMMANDS - {"press"}  # those aimed at a place
OPENERS = {"np.load", "numpy.load", "cv2.imread", "IngredientAtlas"}  # they open a picture file, or build the atlas from one


# ── the modules ─────────────────────────────────────────────────────────
@cache
def _parsed(source: str) -> ast.Module:
    return ast.parse(source)


class Tree:
    """The modules of the program: the source of each file. One of the agent is named from ``agent`` on
    (``cooking/stove/l2/stove.py``), any other from ``src`` on (``maapetit/mcp/server.py``)."""

    def __init__(self, sources: Mapping[str, str]):
        self.sources = sources
        self._imports: dict[tuple[str, bool], set[str]] = {}
        self._reached: dict[str, dict[str, tuple[str, ...]]] = {}

    def adding(self, files: Mapping[str, str]) -> Tree:
        return Tree({**self.sources, **files})

    @cached_property
    def features(self) -> tuple[str, ...]:
        return tuple(sorted({file.split("/")[0] for file in self.sources if file.split("/")[1:2] == ["wiring"]}))

    @property
    def packages(self) -> tuple[str, ...]:
        return "layers", "shared", *self.features

    def file(self, module: str) -> str | None:
        base = module.replace(".", "/").removeprefix("maapetit/agent/")
        return next((file for file in (f"{base}.py", f"{base}/__init__.py") if file in self.sources), None)

    def show(self, module: str) -> str:
        """A module as the messages name it."""
        return self.file(module) or module

    def imports(self, file: str, *, loaded: bool = False) -> set[str]:
        """The modules that a file imports. ``loaded``: without those that only a type hint needs, and that never come along."""
        if (file, loaded) not in self._imports:
            package = (file if file.startswith("maapetit/") else f"maapetit/agent/{file}").rpartition("/")[0].replace("/", ".")
            self._imports[file, loaded] = self.modules(_parsed(self.sources[file]), package, loaded=loaded)
        return self._imports[file, loaded]

    def reaches(self, file: str) -> dict[str, tuple[str, ...]]:
        """The modules that a file of a package gets hold of, each with the shortest way to it: those it imports, and those that a
        module outside the packages brings along."""
        if file not in self._reached:
            found = self._reached[file] = {name: (file, self.show(name)) for name in sorted(self.imports(file))}
            ways = deque(found[name] for name in sorted(self.imports(file, loaded=True)))
            while ways:
                way = ways.popleft()
                if way[-1] in self.sources and way[-1] not in EVERYBODY and not self.own(way[-1])[0]:
                    more = {name: (*way, self.show(name)) for name in sorted(self.imports(way[-1], loaded=True)) if name not in found}
                    found.update(more)
                    ways.extend(more.values())
        return self._reached[file]

    def uses(self, file: str, name: str) -> str:
        """How the messages say it, with the way when the file does not import it itself."""
        way = self.reaches(file)[name]
        return f"{file} uses {way[-1]}" + (f" ({' → '.join(way)})" if len(way) > 2 else "")

    def modules(self, tree: ast.AST, package: str, *, loaded: bool = False) -> set[str]:
        """The modules that a module of ``package`` imports: ``from a import b`` gives ``a.b`` when that is a module,
        else ``a``."""
        names: set[str] = set()
        for_types = {id(part) for node in ast.walk(tree) if loaded and isinstance(node, ast.If) and ast.unparse(node.test).endswith("TYPE_CHECKING")
                     for line in node.body for part in ast.walk(line)}
        for node in ast.walk(tree):
            if id(node) in for_types:
                continue
            if isinstance(node, ast.Import):
                names.update(alias.name for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                module = _from_module(node, package)
                names.update(name if self.file(name := f"{module}.{alias.name}") else module for alias in node.names)
        return names

    def part(self, module: str) -> tuple[str, str]:
        """(package, layer or module of its own) for a module of the packages, else two empty texts."""
        parts = module.removeprefix(A).split(".")
        if module.startswith(A) and parts[0] in self.packages:
            return parts[0], _where(parts[1:])
        return "", ""

    def own(self, file: str) -> tuple[str, str]:
        """The same for a file."""
        package, _, rest = file.partition("/")
        return (package, _where(rest.removesuffix(".py").split("/"))) if package in self.packages and rest else ("", "")

    def thing(self, module: str) -> str | None:
        """The part of a place that a module or a file belongs to (``cooking/slots``)."""
        parts = module.removeprefix(A).removesuffix(".py").replace("/", ".").split(".")
        return "/".join(parts[:2]) if parts[0] in self.features and len(parts) > 2 and parts[2] in LAYERS else None

    def files(self, *parts: str) -> Iterator[str]:
        """The files in these layers, or in all layers and the wiring, of every package."""
        return (file for file in self.sources if self.own(file)[1] in (parts or (*LAYERS, "wiring")))


def _where(rest: Sequence[str]) -> str:
    """Where in its package a module is: in a layer, of the package or of a part of it (``slots/l3``), or beside them."""
    return "whole" if not rest else rest[1] if len(rest) > 1 and rest[1] in LAYERS else rest[0]


def _from_module(node: ast.ImportFrom, package: str) -> str:
    base = package.split(".")[: len(package.split(".")) - node.level + 1] if node.level else []
    return ".".join([*base, *([node.module] if node.module else [])])


# ── the rules: what is wrong with a tree, a line for each ───────────────
def new_modules_go_to_their_package(tree: Tree) -> list[str]:
    """Of a module in the wrong place this sees one put into ``layers`` or lying about in ``agent`` and ``agent/action``."""
    users: dict[str, set[str]] = {}  # of a module lying about: the first part of the path of all that import it
    for file in tree.sources:
        for name in tree.imports(file):
            users.setdefault(name, set()).add(file.split("/")[0])
    found = []
    for file in tree.sources:
        folder, _, name = file.removesuffix(".py").rpartition("/")
        if folder.startswith("layers") and folder != "layers/l1" and name not in {"__init__", *FRAMEWORK}:
            layer = folder.removeprefix("layers").strip("/") or "its layer"
            found.append(f"{file}: the layers of a feature are in its own package, like cooking/{layer}/, and another place of the game gets a "
                         "new one. Can every feature need it, and does it know none? Then name it in FRAMEWORK.")
        module = A + file.removesuffix(".py").replace("/", ".")
        if folder not in ("", "action") or file.removesuffix(".py") in OUTSIDE or module in OLD_COOKING:
            continue
        feature = next((feature for feature, words in WORDS.items() if name.split("_")[0] in words), None)
        ours = users.get(module, set())
        if feature and folder == "action" and _needs_more_than_l1(tree, file):
            continue
        if feature:
            found.append(f"{file} goes to {feature}/, or to shared/ when it is the same in every place of the game. Only a task that has to walk, hold a "
                         "key down, eat, or run in the background stays in action/, until L1 can do that.")
        elif ours and ours <= set(tree.packages):
            found.append(f"{file}: only {', '.join(sorted(ours))} uses it. What is about one place of the game goes to its package, "
                         "what is the same in all of them to shared/, and how to look, click or run a task to layers/.")
    return found


def _needs_more_than_l1(tree: Tree, file: str) -> bool:
    modules, names = BEYOND_L1
    said = {node.arg if isinstance(node, ast.keyword) else node.attr for node in ast.walk(_parsed(tree.sources[file]))
            if isinstance(node, (ast.keyword, ast.Attribute))}
    return bool(said & names) or any(name.startswith(modules) for name in tree.imports(file))


def names_use_the_words_of_the_glossary(tree: Tree) -> list[str]:
    return [f"{file}: say {RETIRED[word]}, not {word}" for file in tree.sources if tree.own(file)[0]
            for word in file.rpartition("/")[2].removesuffix(".py").split("_") if word in RETIRED]


def packages_go_one_way(tree: Tree) -> list[str]:
    """From a feature to ``shared`` and from there to ``layers``: never back, and never to another feature."""
    below = ("What both need goes below them: to shared/ when it is about the game's items, the account or a picture that shows in more than one "
             "place (shared/l2/ when it takes a look or a click), to layers/ when it is how to look, click, turn pages or run a task. Move it there "
             "first, in a pull request of its own that changes nothing else.")
    found = []
    for file in tree.sources:
        package, _ = tree.own(file)
        for name in sorted(tree.reaches(file)) if package else ():
            other, _ = tree.part(name)
            if other in tree.features and other != package:
                found.append(f"{tree.uses(file, name)}: features do not use each other. {below}" if package in tree.features
                             else f"{tree.uses(file, name)}: {package}/ is below the features and knows none of them.")
            elif package == "layers" and other == "shared":
                found.append(f"{tree.uses(file, name)}: layers/ is at the bottom and knows nothing of the game: take every name of the game out, "
                             "and it still makes sense. What it has to know it takes as an argument, or the part that knows the game goes to shared/.")
    return found


def the_parts_of_a_place_lean_one_way(tree: Tree) -> list[str]:
    leans: dict[str, dict[str, str]] = {}
    for file in sorted(tree.sources):
        for name in sorted(tree.imports(file)) if (own := tree.thing(file)) else ():
            if name.startswith(A) and (other := tree.thing(name)) and other != own:
                leans.setdefault(own, {}).setdefault(other, f"{file} uses {tree.show(name)}")

    def reached(part: str) -> set[str]:
        found, ways = set(), deque([part])
        while ways:
            more = leans.get(ways.popleft(), {}).keys() - found
            found |= more
            ways.extend(more)
        return found

    return [f"{use}: {part} and {other} lean on each other, so neither can be read, or changed, alone. What both need goes to the one below, "
            "and what puts them together to the part that starts it." for part, uses in sorted(leans.items()) for other, use in sorted(uses.items())
            if part in reached(other)]


def a_layer_uses_only_the_next_one_below(tree: Tree) -> list[str]:
    found = []
    for file in tree.files(*LAYERS):
        own = tree.own(file)[1]
        below = LAYERS[max(0, LAYERS.index(own) - 1)]
        found += [f"{tree.uses(file, name)}: a layer uses only itself and the one below it, here {below}. Ask {below} for it, and let that "
                  f"one ask further down. A stop, the time, the log and the account are in the task that {below} hands on (layers/task.py)."
                  for name in sorted(tree.reaches(file)) if tree.part(name)[1] in PRIVATE and tree.part(name)[1] not in (own, below)]
    return found


def what_stands_beside_the_layers_uses_none(tree: Tree) -> list[str]:
    """Data, records and recognition."""
    return [f"{tree.uses(file, name)}: what stands beside the layers says what is known or what a picture shows, and uses no layer. Take "
            "what it needs as an argument, or put it into the layer." for file in tree.sources if tree.own(file)[0] and tree.own(file)[1] not in PRIVATE
            for name in sorted(tree.reaches(file)) if tree.part(name)[1] in PRIVATE or name == RUNTIME]


def the_layers_of_a_place_are_its_own(tree: Tree) -> list[str]:
    return [f"{file} uses {tree.show(name)}: the layers of a place are its own. What every task may use is in layers/ and shared/, over "
            "RuntimeOps(runtime) of layers/l1/runtime_adapter.py. What this needs of that place moves down to shared/l2/ first."
            for file in tree.sources if not tree.own(file)[0] and file != "main.py"
            for name in sorted(tree.imports(file)) if tree.part(name)[0] in tree.features and tree.part(name)[1] in PRIVATE]


def the_old_cooking_tasks_take_nothing_new(tree: Tree) -> list[str]:
    return [f"{file} uses {tree.show(name)}: this module is deleted as it is once the refactored cooking tasks have replaced it, so nothing new "
            "goes into it." for file in sorted({tree.show(name) for name in OLD_COOKING} & tree.sources.keys())
            for name in sorted(tree.imports(file)) if tree.part(name)[0] == "layers" or tree.part(name)[0] == "shared" and tree.part(name)[1] in PRIVATE]


def main_imports_the_wiring_entries_only(tree: Tree) -> list[str]:
    return [f"main.py imports {tree.show(name)}: of a feature it imports the modules in wiring/, which register its tasks."
            for name in sorted(tree.imports("main.py")) if tree.part(name)[0] and (tree.part(name)[1], name.count(".")) != ("wiring", 4)]


def the_second_layer_looks_at_the_game(tree: Tree) -> list[str]:
    return [f"{file} never goes through L1 (layers/l1). What only says what a picture shows stands beside the layers, like cooking/vision/."
            for file in tree.files("l2") if not file.endswith("__init__.py")
            and not any(name.startswith(f"{A}layers.l1") for name in tree.imports(file))]


def only_wiring_constructs_the_l1_adapter(tree: Tree) -> list[str]:
    may = {f"{ADAPTER.removeprefix(A).replace('.', '/')}.py", *tree.files("wiring")}
    return [f"{file} imports the L1 adapter: in a package only wiring/ constructs it, once per callback, and every part of the task shares it. An L2 "
            "object takes BasicOps as an argument." for file in tree.sources if tree.own(file)[0] and file not in may and ADAPTER in tree.imports(file)]


def nothing_above_l1_asks_the_runtime(tree: Tree) -> list[str]:
    # What a wiring module does while it assembles a task is checked by ``test_layers_wiring``.
    return [f"{file} imports {tree.show(name)}: above L1 a task looks and clicks through BasicOps (layers/l1/ops.py), which knows whether a picture still "
            "holds. One that has to walk, hold a key down, eat, or run in the background goes to action/, until L1 can do that."
            for file in tree.files("l2", "l3", "l4", "wiring") for name in sorted(tree.imports(file))
            if name in INPUT or name.startswith(BEYOND_L1[0]) and name != f"{A}navigation.models"]


def no_package_uses_the_old_tasks(tree: Tree) -> list[str]:
    return [f"{tree.uses(file, name)}: the packages take nothing from action/. What both need goes to shared/."
            for file in tree.sources if tree.own(file)[0] for name in sorted(tree.reaches(file)) if name.startswith(f"{A}action")]


def no_layer_opens_a_picture_file(tree: Tree) -> list[str]:
    """One opened per construction is read again for every callback, and its arrays could be changed under another task."""
    return [f"{file}:{node.lineno} opens a picture file: that is done beside the layers, once per process and read-only, like in shared/item_icons.py. "
            "The wiring hands the pictures on." for file in tree.files() for node in ast.walk(_parsed(tree.sources[file])) if isinstance(node, ast.Call)
            and (ast.unparse(node.func) in OPENERS or ast.unparse(node.func).endswith(".IngredientAtlas"))]


def _loses_a_stop(tree: ast.AST) -> list[int]:
    """Lines that wait where a stop cannot end it (``time.sleep``), or catch a stop and go on."""
    def names(kind: ast.expr | None) -> set[str]:
        kinds = kind.elts if isinstance(kind, ast.Tuple) else [kind]
        return {ast.unparse(one).split(".")[-1] if one else "BaseException" for one in kinds}

    lines = [node.lineno for node in ast.walk(tree) if isinstance(node, ast.Call) and ast.unparse(node.func) == "time.sleep"]
    for node in ast.walk(tree):
        if isinstance(node, ast.Try):
            for handler in node.handlers:
                caught = names(handler.type)
                if caught & {"TaskStopped", "NavigationError", "Exception", "BaseException"}:
                    if not any(isinstance(inner, ast.Raise) for inner in ast.walk(handler)):
                        lines.append(handler.lineno)
                    if "TaskStopped" in caught:
                        break  # what comes after it sees no stop
    return sorted(lines)


def _stops_end_in(tree: Tree) -> dict[str, int]:
    """Where a stop is lost, as ``STOP_ENDS_HERE`` names it, and the line."""
    found = {}
    for file in tree.files():
        parsed = _parsed(tree.sources[file])
        functions = [node for node in ast.walk(parsed) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))]
        for line in _loses_a_stop(parsed):
            inner = max((node for node in functions if node.lineno <= line <= (node.end_lineno or line)), key=lambda node: node.lineno, default=None)
            found[f"{file} {inner.name if inner else line}"] = line
    return found


def no_layer_loses_a_stop(tree: Tree) -> list[str]:
    return [f"{where} (line {line}): a stop ends here, and the task would go on or call it a failure. Catch only what you mean, or raise it again; and "
            "wait with wait(), which a stop ends, not with time.sleep()." for where, line in _stops_end_in(tree).items() if where not in STOP_ENDS_HERE]


# ── the commands of L1 ──────────────────────────────────────────────────
def _unaimed(tree: ast.AST) -> list[int]:
    """Lines where an aimed command is called without ``basis=`` (or with ``basis=None``), or
    taken as a value (``send = ops.click``), which would let a later call skip the keyword."""
    called = set()
    lines = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr in AIMED:
            called.add(id(node.func))
            basis = next((keyword.value for keyword in node.keywords if keyword.arg == "basis"), None)
            if basis is None or (isinstance(basis, ast.Constant) and basis.value is None):
                lines.append(node.lineno)
    lines += [node.lineno for node in ast.walk(tree)
              if isinstance(node, ast.Attribute) and node.attr in AIMED and id(node) not in called
              and isinstance(node.ctx, ast.Load)]
    return sorted(set(lines))


def every_aimed_input_names_its_picture(tree: Tree) -> list[str]:
    return [f"{file}:{line} aims without a picture: say with basis= which one, and L1 refuses to click where something else may be by now."
            for file in tree.files("l2") for line in _unaimed(_parsed(tree.sources[file]))]


def _returns_command(node: ast.AST) -> bool:
    returns = getattr(node, "returns", None)
    return returns is not None and "Command" in ast.unparse(returns)


@cache
def _command_names(tree: Tree) -> frozenset[str]:
    return frozenset(L1_COMMANDS | {node.name for file in tree.files() for node in ast.walk(_parsed(tree.sources[file]))
                                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)) and _returns_command(node)})


def _truth_tests(tree: ast.AST, commands: Iterable[str]) -> list[int]:
    """Lines that take the truth value of a command call, or of a name bound to one in the same function."""
    def is_call(node: ast.AST) -> bool:
        if not isinstance(node, ast.Call):
            return False
        func = node.func
        return (isinstance(func, ast.Attribute) and func.attr in commands) or (
            isinstance(func, ast.Name) and func.id in commands)

    lines = []
    scopes = [node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda))]
    for scope in [tree, *scopes]:
        bound = {target.id for node in ast.walk(scope) if isinstance(node, ast.Assign) and is_call(node.value)
                 for target in node.targets if isinstance(target, ast.Name)}
        tested: list[ast.AST] = []
        for node in ast.walk(scope):
            if isinstance(node, (ast.If, ast.While, ast.IfExp, ast.Assert)):
                tested.append(node.test)
            elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.Not):
                tested.append(node.operand)
            elif isinstance(node, ast.BoolOp):
                tested.extend(node.values)
            elif isinstance(node, ast.comprehension):
                tested.extend(node.ifs)
            elif isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "bool":
                tested.extend(node.args)
        lines += [node.lineno for node in tested
                  if is_call(node) or (isinstance(node, ast.Name) and node.id in bound)]
    return sorted(set(lines))


def no_layer_takes_a_command_for_yes_or_no(tree: Tree) -> list[str]:
    return [f"{file}:{line} takes a command for yes or no, and it can be uncertain. Ask for its state: sent, uncertain, not_sent."
            for file in tree.files() for line in _truth_tests(_parsed(tree.sources[file]), _command_names(tree))]


STOPS = (packages_go_one_way, the_parts_of_a_place_lean_one_way, a_layer_uses_only_the_next_one_below, what_stands_beside_the_layers_uses_none,
         the_layers_of_a_place_are_its_own, the_old_cooking_tasks_take_nothing_new, main_imports_the_wiring_entries_only,
         only_wiring_constructs_the_l1_adapter, nothing_above_l1_asks_the_runtime, no_package_uses_the_old_tasks, no_layer_opens_a_picture_file,
         no_layer_loses_a_stop, every_aimed_input_names_its_picture, no_layer_takes_a_command_for_yes_or_no)
ADVISES = (new_modules_go_to_their_package, names_use_the_words_of_the_glossary, the_second_layer_looks_at_the_game)
RULES = (*STOPS, *ADVISES)

PROGRAM = Tree({path.relative_to(ROOT / "src").as_posix().removeprefix("maapetit/agent/"): path.read_text(encoding="utf-8")
                for path in (ROOT / "src" / "maapetit").rglob("*.py")})
# What was used before there were places: the first uses the second.
OLD_CROSSINGS = {f"{user} uses {used}" for user, arrow, used in (line.strip().partition(" -> ") for line in
                 (ROOT / "tests" / "old_crossings.txt").read_text(encoding="utf-8").splitlines()) if arrow}
# The same modules with nothing in them but what a rule asks for, and without those that lie in a wrong place, so that one more
# is all there is to see.
MISPLACED = {problem.split(maxsplit=1)[0].strip(":") for problem in new_modules_go_to_their_package(PROGRAM)}
EMPTY = Tree({file: "from maapetit.agent.layers.l1 import BasicOps" if "/l2/" in file else "" for file in PROGRAM.sources if file not in MISPLACED})


@pytest.mark.parametrize("rule", RULES, ids=lambda rule: rule.__name__)
def test_the_program_keeps_the_rule(rule, capfd):
    refused = _held_to_the_rules(rule(PROGRAM), capfd, stops=rule in STOPS)
    if refused:
        pytest.fail("\n".join(refused), pytrace=False)


def _crossing(problem: str) -> str:
    """A problem as the list has it: ``a uses b``, without the way there and what to do."""
    return re.split(r": | \(", problem)[0]


def _held_to_the_rules(problems: list[str], capfd: pytest.CaptureFixture[str], tree: Tree = PROGRAM, *, stops: bool = True) -> list[str]:
    """The problems that are refused: those of the packages, by a rule that ``stops``. The others are reported. A problem starts
    with the file that has it."""
    found = [(re.split("[: ]", problem)[0], problem) for problem in problems if _crossing(problem) not in OLD_CROSSINGS]
    report([(f"src/{file}" if file.startswith("maapetit/") else f"src/maapetit/agent/{file}", problem)
            for file, problem in found if not stops or not tree.own(file)[0]], capfd)
    return [problem for file, problem in found if stops and tree.own(file)[0]]


@cache
def _problems(tree: Tree) -> list[str]:
    return [problem for rule in RULES for problem in rule(tree)]


def mistakes(files: Mapping[str, str], tree: Tree = EMPTY) -> list[str]:
    """What is said about these files when they are added, or stand in the place of the ones there."""
    return [problem for problem in _problems(tree.adding(files)) if problem not in _problems(tree)]


def test_what_is_found_outside_the_packages_or_goes_by_a_name_is_only_reported(monkeypatch, tmp_path, capfd):
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    other = "from maapetit.agent.cooking.stove.l3.stove import StoveMacros"
    tree = EMPTY.adding({"action/npc_chat.py": other, "backpack/bag_notes.py": "", "backpack/l3/sorting.py": other})
    with pytest.warns(UserWarning, match="^action/npc_chat.py uses cooking/stove/l3/stove.py"):
        refused, = _held_to_the_rules([problem for rule in STOPS for problem in rule(tree)], capfd, tree)
    assert refused.startswith("backpack/l3/sorting.py uses cooking/stove/l3/stove.py")
    with pytest.warns(UserWarning, match="^backpack/bag_notes.py: say backpack, not bag"):
        assert _held_to_the_rules(names_use_the_words_of_the_glossary(tree), capfd, tree, stops=False) == []
    assert (tmp_path / "summary.md").read_text(encoding="utf-8").startswith("### Layers (advisory)\n- action/npc_chat.py uses cooking/")


def test_the_list_of_old_crossings_has_only_what_is_still_used():
    found = OLD_CROSSINGS - {_crossing(problem) for rule in RULES for problem in rule(PROGRAM)}
    assert not found, "not any more: take these lines out of old_crossings.txt"


def test_the_exceptions_are_still_there(capfd):
    assert set(STOP_ENDS_HERE) <= set(_stops_end_in(PROGRAM))
    # Whoever takes one of these away need not know of our list.
    report([("tests/test_layers.py", f"{file}.py is not there any more: its line in OUTSIDE can go") for file in OUTSIDE if f"{file}.py" not in PROGRAM.sources], capfd)
    report([("tests/test_layers.py", f"layers/ has no {name} any more: it can go from FRAMEWORK") for name in FRAMEWORK
            if not any(PROGRAM.file(f"{A}layers{layer}.{name}") for layer in ("", ".l2", ".l3", ".l4"))], capfd)


# ── what each rule lets pass, and what it refuses ───────────────────────
class Pair(NamedTuple):
    harm: str
    wrong: dict[str, str]  # somebody writes this
    right: dict[str, str]  # and could write that


SEES = "from maapetit.agent.layers.l1 import BasicOps\n"
PAIRS = {
    packages_go_one_way: Pair(
        "cooking cannot be changed, or taken out, without a look at the backpack",
        {"backpack/l4/sorting.py": "from maapetit.agent.fish_notes import fish", "fish_notes.py": "from maapetit.agent.cooking.record import read_record"},
        {"backpack/l4/sorting.py": "from maapetit.agent.fish_notes import fish", "fish_notes.py": "from maapetit.agent.shared.item_lists import living_items"}),
    the_parts_of_a_place_lean_one_way: Pair(
        "who changes how a slot is filled has to know how the stove goes on, and the other way round",
        {"cooking/slots/l3/heat.py": "from maapetit.agent.cooking.stove.l3.stove import StoveMacros",
         "cooking/stove/l3/heat.py": "from maapetit.agent.cooking.slots.l3.slots import SlotMacros"},
        {"cooking/plans/l4/heat.py": "from maapetit.agent.cooking.slots.l3.slots import SlotMacros\nfrom maapetit.agent.cooking.stove.l3.stove import StoveMacros"}),
    a_layer_uses_only_the_next_one_below: Pair(
        "the task aims at a picture that nobody has looked at again, and its tests need a whole game",
        {"cooking/stove/l4/menu.py": "from ..l2.stove import CookingStoveVision"},
        {"cooking/stove/l4/menu.py": "from ..l3.stove import StoveMacros\ndef menu(macros: StoveMacros):\n    macros.log('菜单')"}),
    what_stands_beside_the_layers_uses_none: Pair(
        "the resident assist, which runs no task, cannot ask it any more, nor can a test with one picture",
        {"cooking/bars.py": "from maapetit.agent.daily.runtime import Runtime\ndef full(runtime: Runtime):\n    return runtime.capture()[0, 0, 0] > 9"},
        {"cooking/bars.py": "def full(frame):\n    return frame[0, 0, 0] > 9"}),
    the_layers_of_a_place_are_its_own: Pair(
        "who changes a step of the backpack breaks a task that he never heard of",
        {"action/npc_chat.py": "from maapetit.agent.backpack.l3.backpack import BackpackMacros"},
        {"action/npc_chat.py": "from maapetit.agent.shared.l2.backpack_panel import BackpackPanel"}),
    the_old_cooking_tasks_take_nothing_new: Pair(
        "they can no longer be deleted as they are",
        {"recipe_vision.py": "from maapetit.agent.layers.l4.task_report import run_task"},
        {"recipe_vision.py": "from maapetit.agent.shared.item_cell import read_number"}),
    main_imports_the_wiring_entries_only: Pair(
        "nothing is registered, and the task is not there when a player starts it",
        {"main.py": "import maapetit.agent.cooking.plans.l4.auto_cook"},
        {"main.py": "from maapetit.agent.cooking.wiring import auto_cook"}),
    only_wiring_constructs_the_l1_adapter: Pair(
        "a second adapter does not hear of the clicks of the first one, and takes an old picture for a new one",
        {"cooking/stove/l2/bars.py": f"{SEES}from maapetit.agent.layers.l1 import runtime_adapter\nclass Bars:\n    def __init__(self, context):\n"
                               "        self._ops: BasicOps = runtime_adapter.runtime_ops(context)"},
        {"cooking/stove/l2/bars.py": f"{SEES}class Bars:\n    def __init__(self, ops: BasicOps):\n        self._ops = ops"}),
    nothing_above_l1_asks_the_runtime: Pair(
        "a click at a place in a picture that no longer holds",
        {"cooking/stove/l2/bars.py": f"{SEES}from maapetit.agent.daily.runtime import Runtime\ndef press(runtime: Runtime):\n    runtime.click(9, 9)"},
        {"cooking/stove/l2/bars.py": f"{SEES}from maapetit.agent.navigation.models import GameWindowClosed\ndef press(ops: BasicOps, seen):\n    ops.click(9, 9, basis=seen)"}),
    no_package_uses_the_old_tasks: Pair(
        "a change of one task changes another",
        {"backpack/parcels.py": "from maapetit.agent.action.npc_chat import talk"},
        {"backpack/parcels.py": "from maapetit.agent.shared.item_names import name_on_card"}),
    no_layer_opens_a_picture_file: Pair(
        "read again for every callback, and changed under another task",
        {"cooking/stove/l3/bars.py": "import numpy as np\nclass Bars:\n    def __init__(self):\n        self._pictures = np.load('bars.npz')"},
        {"cooking/stove/l3/bars.py": "class Bars:\n    def __init__(self, pictures):\n        self._pictures = pictures",
         "cooking/bars.py": "from functools import cache\nimport numpy as np\n@cache\ndef pictures():\n    return np.load('bars.npz')"}),
    no_layer_loses_a_stop: Pair(
        "the player stops the task, and it goes on",
        {"cooking/stove/l2/bars.py": f"{SEES}def count(ops: BasicOps):\n    try:\n        return int(number_on(ops.observe()))\n    except Exception:\n        return None"},
        {"cooking/stove/l2/bars.py": f"{SEES}def count(ops: BasicOps):\n    text = number_on(ops.observe())\n    try:\n        return int(text)\n    except ValueError:\n        return None"}),
    every_aimed_input_names_its_picture: Pair(
        "the click lands on what has taken the place of the button since",
        {"cooking/stove/l2/bars.py": f"{SEES}def press(ops: BasicOps, seen):\n    return ops.click(*button(seen))"},
        {"cooking/stove/l2/bars.py": f"{SEES}def press(ops: BasicOps, seen):\n    return ops.click(*button(seen), basis=seen)"}),
    no_layer_takes_a_command_for_yes_or_no: Pair(
        "a click that perhaps went through is made once more, and two dishes are cooked",
        {"cooking/stove/l2/bars.py": f"{SEES}def press(ops: BasicOps, seen):\n    if not ops.click(9, 9, basis=seen):\n        ops.click(9, 9, basis=seen)"},
        {"cooking/stove/l2/bars.py": f"{SEES}def press(ops: BasicOps, seen):\n    if ops.click(9, 9, basis=seen).not_sent:\n        ops.click(9, 9, basis=seen)"}),
}


def test_a_rule_that_stops_somebody_has_both():
    """Who adds a rule writes them first. One that cannot be told from the other is for ``ADVISES``."""
    assert set(PAIRS) == set(STOPS)


@pytest.mark.parametrize("rule", STOPS, ids=lambda rule: rule.__name__)
def test_a_rule_refuses_what_does_harm_and_lets_the_other_way_pass(rule):
    harm, wrong, right = PAIRS[rule]
    assert set(rule(EMPTY.adding(wrong))) - set(rule(EMPTY)), harm
    assert {problem for one in STOPS for problem in one(EMPTY.adding(right))} - {problem for one in STOPS for problem in one(EMPTY)} == set()


# ── a new feature ───────────────────────────────────────────────────────
EXAMPLE = {  # as small as a feature gets, with a page that others open, too
    "shared/l2/__init__.py": "", "shared/l2/phone.py": "from maapetit.agent.layers.l1 import BasicOps",
    "example/__init__.py": "", "example/letters.py": "import cv2\nfrom maapetit.agent.shared.item_cell import read_number",
    "example/l2/__init__.py": "", "example/l2/page.py": "from maapetit.agent.layers.l1 import BasicOps\nfrom maapetit.agent.shared.l2.phone import Phone\n"
                                                        "from maapetit.agent.shared.item_names import name_on_card\nfrom ..letters import letters",
    "example/l3/__init__.py": "", "example/l3/page.py": "from maapetit.agent.layers.l3.checkpoint import checkpoint\nfrom ..l2.page import PageVision",
    "example/l4/__init__.py": "", "example/l4/visit.py": "from maapetit.agent.layers.l4.task_report import TaskReport, run_task\n"
                                                         "from maapetit.agent.shared.item_lists import living_items\nfrom ..l3.page import PageMacros",
    "example/wiring/__init__.py": "", "example/wiring/visit.py": "from maapetit.agent.layers.l1 import runtime_adapter\nfrom ..l2.page import PageVision\n"
                                                                 "from ..l3.page import PageMacros\nfrom ..l4.visit import visit_task",
}


def test_a_new_feature_is_let_in_and_held_to_the_same_rules():
    """It takes no line in here, nor in the other tests that ask every package (``tests._packages``)."""
    registered = {"main.py": PROGRAM.sources["main.py"] + "\nimport maapetit.agent.example.wiring.visit"}
    assert mistakes({**EXAMPLE, **registered}, PROGRAM) == []
    for file, line, said in (
        ("example/l2/page.py", "from maapetit.agent.backpack.l2.backpack import BackpackVision", "shared/l2/"),
        ("example/l4/visit.py", "from ..l2.page import PageVision", "here l3"),
        ("example/letters.py", "from .l2.page import PageVision", "uses no layer"),
        ("shared/l2/phone.py", "from maapetit.agent.example.l2.page import PageVision", "below the features"),
        ("backpack/l3/backpack.py", "from maapetit.agent.example import letters", "features do not use each other"),
        ("layers/l3/checkpoint.py", "from maapetit.agent.shared.l2.phone import Phone", "knows nothing of the game"),
        ("layers/l4/task_report.py", "from maapetit.agent.shared.item_lists import living_items", "takes as an argument"),
        ("action/npc_chat.py", "from maapetit.agent.example.l2.page import PageVision", "the layers of a place are its own"),
    ):
        tree = EMPTY.adding(EXAMPLE)
        problem, = mistakes({file: f"{tree.sources[file]}\n{line}"}, tree)
        assert problem.startswith(f"{file} uses ") and said in problem


COMMON = """
from maapetit.agent.layers.l1.runtime_adapter import RuntimeOps
from maapetit.agent.layers.l3.checkpoint import checkpoint
from maapetit.agent.layers.l4.task_report import run_task
from maapetit.agent.shared.l2.phone import Phone
"""


@pytest.mark.parametrize("file", ["action/npc_chat.py", "glenn_food.py", "daily/exploration.py"])
def test_what_is_common_is_for_every_task(file):
    tree = EMPTY.adding(EXAMPLE)
    assert mistakes({file: COMMON}, tree) == []
    assert "goes into it" in mistakes({"action/cooking.py": COMMON}, tree)[0]


# ── what the rules see ──────────────────────────────────────────────────
@pytest.mark.parametrize("source, found", [
    ("from maapetit.agent.cooking.slots.l3.slots import SlotMacros", "cooking/slots/l3/slots.py"),
    ("from maapetit.agent.cooking.plans.l4 import auto_cook", "cooking/plans/l4/auto_cook.py"),
    ("from maapetit.agent.cooking import wiring", "cooking/wiring/__init__.py"),
    ("import maapetit.agent.cooking.wiring.kitchen", "cooking/wiring/kitchen.py"),
    ("from ...cooking.stove import l3\nfrom ...cooking import record", "cooking/record.py cooking/stove/l3/__init__.py"),
    ("def f():\n    from ...cooking.vision import CookingVision", "cooking/vision/__init__.py"),
    ("from maapetit.agent import cooking", "cooking/__init__.py"),
    ("import maapetit.agent.cooking", "cooking/__init__.py"),
    ("from maapetit.agent.layers.l3.checkpoint import checkpoint", ""),
    ("from maapetit.agent.shared.item_cell import stars", ""),
    ("from ..l2 import backpack", ""),
])
def test_a_feature_that_uses_another_one_is_found(source, found):
    said = packages_go_one_way(EMPTY.adding({"backpack/l3/sorting.py": source}))
    assert [line.split(": ")[0] for line in said] == [f"backpack/l3/sorting.py uses {name}" for name in found.split()]


def test_a_module_outside_the_packages_is_no_way_around_a_rule():
    """The shortest way is said, for whoever wrote none of the modules on it. What only a type hint needs is never loaded."""
    helpers = {"notes.py": "from maapetit.agent import prices, more_notes", "more_notes.py": "from maapetit.agent import prices",
               "prices.py": "from maapetit.agent.cooking import record\nfrom maapetit.agent.cooking.stove.l2 import stove\nfrom maapetit.agent.action import npc_chat"}
    way = "backpack/l4/sorting.py → notes.py → prices.py → "
    tree = EMPTY.adding({**helpers, "backpack/l4/sorting.py": "from maapetit.agent.notes import f"})
    assert [line.split(": ")[0] for rule in (packages_go_one_way, a_layer_uses_only_the_next_one_below, no_package_uses_the_old_tasks) for line in rule(tree)] == [
        f"backpack/l4/sorting.py uses {name} ({way}{name})" for name in ("cooking/record.py", "cooking/stove/l2/stove.py", "cooking/stove/l2/stove.py", "action/npc_chat.py")]
    for_a_type = "from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from maapetit.agent.prices import Price"
    for file, source in (("notes.py", for_a_type), ("notes.py", "from maapetit.agent.shared import item_lists"), ("backpack/l4/sorting.py", "from maapetit.agent.registration import agent_action")):
        assert packages_go_one_way(tree.adding({"registration.py": "from maapetit.agent import prices", file: source})) == []


@pytest.mark.parametrize("source, found", [
    ("from maapetit.agent.cooking.stove.l2.stove import Batch", "cooking/stove/l2/stove.py"),
    ("import maapetit.agent.cooking.stove.l2.stove", "cooking/stove/l2/stove.py"),
    ("from maapetit.agent.cooking.stove import l2", "cooking/stove/l2/__init__.py"),
    ("from .. import l2", "cooking/stove/l2/__init__.py"),
    ("from ..l2 import stove", "cooking/stove/l2/stove.py"),
    ("def f():\n    from ..l2.stove import Batch", "cooking/stove/l2/stove.py"),
    ("from maapetit.agent.cooking import wiring", "cooking/wiring/__init__.py"),
    ("from ...wiring.kitchen import Kitchen", "cooking/wiring/kitchen.py"),
    ("from maapetit.agent.layers import l1", "layers/l1/__init__.py"),
    ("from maapetit.agent import cooking", "cooking/__init__.py"),
    ("from .. import l3, record", ""),
    ("from maapetit.agent.layers.l3.checkpoint import checkpoint", ""),
    ("from . import groups", ""),
])
def test_a_layer_that_uses_one_further_down_is_found(source, found):
    said = a_layer_uses_only_the_next_one_below(EMPTY.adding({"cooking/stove/l4/menu.py": source}))
    assert [line.split(": ")[0] for line in said] == [f"cooking/stove/l4/menu.py uses {name}" for name in found.split()]


@pytest.mark.parametrize("file, source, said", [
    ("layers/l3/oven.py", "", "cooking/l3/"),
    ("dish_prices.py", "", "goes to cooking/"),
    ("action/neighbor_visit.py", "", "goes to neighbors/"),
    ("action/backpack_parcels.py", "from maapetit.agent.shared.l2.backpack_panel import BackpackPanel", "goes to backpack/"),
    ("cooking/bag_notes.py", "", "say backpack, not bag"),
    ("cooking/stove/l2/bars.py", "import cv2", "never goes through L1"),
    ("cooking/stove/l2/bars.py", "from maapetit.agent.layers.l1 import BasicOps\nfrom maapetit.agent.daily.runtime import Runtime", "through BasicOps"),
    ("cooking/stove/l4/snack.py", "from maapetit.agent.stamina import StaminaService", "goes to action/, until L1 can"),
    ("cooking/stove/l3/bars.py", "from maapetit.agent.layers.l1.runtime_adapter import runtime_ops", "takes BasicOps as an argument"),
    ("cooking/bars.py", "from maapetit.agent.cooking.slots.l3.slots import SlotMacros", "Take what it needs as an argument"),
    ("cooking/bars.py", "from maapetit.agent.daily.runtime import Runtime", "Take what it needs as an argument"),
    ("cooking/bars.py", "from maapetit.agent.action.npc_chat import talk", "What both need goes to shared/"),
    ("action/npc_chat.py", "from maapetit.agent.backpack.l3.backpack import BackpackMacros", "RuntimeOps(runtime) of layers/l1/runtime_adapter.py"),
    ("recipe_vision.py", "from maapetit.agent.layers.l4.task_report import run_task", "deleted as it is"),
    ("main.py", "import maapetit.agent.cooking.plans.l4.auto_cook", "the modules in wiring/"),
    ("cooking/stove/l3/bars.py", "import numpy as np\nnp.load('bars.npz')", "bars.py:2 opens a picture file"),
    ("crafting/l3/crafting.py", "def make():\n    try:\n        f()\n    except Exception:\n        pass", "crafting.py make (line 4): a stop ends here"),
])
def test_a_mistake_is_named_with_what_to_do_instead(file, source, said):
    assert any(said in problem for problem in mistakes({file: source}))


@pytest.mark.parametrize("source", [
    "from maapetit.agent.navigation import map_return", "from maapetit.agent.stamina import StaminaService",
    "def run(rt):\n    rt.hold_key('forward', 2)", "def run(rt):\n    with rt.pressed_keys(['forward']):\n        pass",
    "from ..daily.runtime import Runtime\ndef run(context, background):\n    Runtime(context, allow_background=background)",
])
def test_a_task_that_needs_more_than_l1_has_stays_in_action(source):
    """The first question of the list (docs/zh-cn/develop/layered-framework.md, 一个新文件放哪)."""
    assert mistakes({"action/backpack_parcels.py": source}) == []
    assert mistakes({"backpack_parcels.py": source}) != []


def test_modules_lying_about_are_looked_at_by_who_uses_them():
    def said(file: str, *users: str) -> str:
        name = file.removesuffix(".py").replace("/", ".")
        tree = EMPTY.adding({file: "", **{user: f"import maapetit.agent.{name}" for user in users}})
        return "\n".join(problem for problem in new_modules_go_to_their_package(tree) if problem.startswith(file))

    assert "goes to its package" in said("oven_tray.py", "cooking/stove/l3/stove.py")
    assert "to shared/" in said("percent.py", "cooking/stove/l3/stove.py", "album/l3/album.py")
    assert said("photo_page.py", "cooking/stove/l3/stove.py", "action/npc_chat.py") == said("action/fishing_new.py") == ""
    assert said("cooking/stove/l3/oven.py") == said("layers/l1/clock.py") == said("shared/percent.py", "cooking/stove/l3/stove.py") == ""


@pytest.mark.parametrize("source, found", [
    ("time.sleep(1)", [1]),
    ("ops.wait(1)", []),
    ("try:\n    f()\nexcept Exception:\n    pass", [3]),
    ("try:\n    f()\nexcept:\n    pass", [3]),
    ("try:\n    f()\nexcept (ValueError, TaskStopped):\n    log()", [3]),
    ("try:\n    f()\nexcept TaskStopped:\n    log()\n    raise\nexcept Exception:\n    log()", []),
    ("try:\n    f()\nexcept ValueError:\n    pass", []),
])
def test_a_lost_stop_is_found_in_its_usual_forms(source, found):
    assert _loses_a_stop(ast.parse(source)) == found


def test_an_input_without_a_picture_is_found_in_its_usual_forms():
    source = (
        "def f(self, observation, o):\n"
        "    self._ops.click(1, 2)\n"
        "    self._ops.drag(a, b, duration_ms=1, basis=None)\n"
        "    send = self._ops.native_click\n"
        "    self._ops.move(1, 2, basis=observation)\n"
        "    self._ops.press(27)\n"
        "    self._ops.wheel(1, 2, dy=1, ticks=1, **options)\n"
        "    self._ops.click_panel(1, 2, basis=o)\n"
        "    self._ops.click_repeat(1, 2, times=3)\n"
        "    self._ops.click_repeat(1, 2, times=3, basis=o)\n"
        "    tap = self._ops.click_repeat\n"
    )
    assert _unaimed(ast.parse(source)) == [2, 3, 4, 7, 9, 11]


def test_a_command_taken_for_yes_or_no_is_found_in_its_usual_forms():
    source = (
        "def f(ops, move):\n"
        "    if not ops.click(1, 2):\n"
        "        pass\n"
        "    sent = move()\n"
        "    note = '' if sent else 'x'\n"
        "    ok = ops.drag(a, b) and ops.press(1)\n"
        "    command = ops.native_click(1, 2)\n"
        "    if command.not_sent:\n"
        "        pass\n"
        "    if ops.click_repeat(1, 2, times=3):\n"
        "        pass\n"
    )
    assert _truth_tests(ast.parse(source), {"click", "click_repeat", "drag", "press", "native_click", "move"}) == [2, 5, 6, 10]


# ── what is only seen by loading the modules, or in the tests ───────────
def test_the_l1_package_does_not_re_export_the_adapter():
    import maapetit.agent.layers.l1 as l1

    assert "RuntimeOps" not in getattr(l1, "__all__", ())
    assert ADAPTER not in PROGRAM.imports("layers/l1/__init__.py")


def test_the_aimed_inputs_are_the_ones_l1_lets_aim():
    import inspect

    from maapetit.agent.layers.l1 import AIMED as L1_AIMED, BasicOps
    from maapetit.agent.layers.l1.runtime_adapter import RuntimeOps

    assert set(L1_AIMED) == AIMED
    for kind in (BasicOps, RuntimeOps):
        assert {name for name in L1_COMMANDS if "basis" in inspect.signature(getattr(kind, name)).parameters} == AIMED


def test_the_old_cooking_modules_can_be_deleted_as_they_are(capfd):
    """Nothing in the packages reaches them, directly or through others. Importing a module runs the packages it is in, too."""
    reached: dict[str, str] = {}
    queue = list(PROGRAM.files())
    while queue:
        file = queue.pop()
        for module in PROGRAM.imports(file):
            parts = module.split(".")
            for name in (".".join(parts[:end]) for end in range(1, len(parts) + 1)):
                if name not in reached and (target := PROGRAM.file(name)):
                    reached[name] = file
                    queue.append(target)
    assert f"{A}cooking.vision" in reached  # the walk does follow imports
    assert {name: by for name, by in reached.items() if name in OLD_COOKING} == {}
    # Nothing else in the program uses them either: only each other and the registration in main.
    old = {PROGRAM.show(name) for name in OLD_COOKING}
    assert _held_to_the_rules([f"{file} uses {PROGRAM.show(name)}: that is deleted once the refactored cooking tasks have replaced it"
                               for file in PROGRAM.sources if file not in old and file != "main.py"
                               for name in sorted(PROGRAM.imports(file) & OLD_COOKING)], capfd) == []


def test_the_tests_of_the_packages_do_not_need_the_old_ones(capfd):
    """They stay when the old cooking modules and their own tests go."""
    found, seen = [], 0
    for path in sorted((ROOT / "tests").glob("*.py")):
        name, tree = f"tests.{path.stem}", ast.parse(path.read_text(encoding="utf-8"))
        imports = PROGRAM.modules(tree, "tests") | {f"tests.{alias.name}" for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module == "tests"
                                                    for alias in node.names}
        if name not in OLD_TESTS and any(PROGRAM.part(module)[0] in ("layers", *PROGRAM.features) for module in imports):
            seen += 1
            found += [(f"tests/{path.name}", f"{path.name} imports {module}, which is deleted once the refactored cooking tasks have replaced it")
                      for module in sorted(imports & (OLD_COOKING | OLD_TESTS))]
    report(found, capfd)  # a test of the old modules may use what stands beside the layers: both read the same pictures
    assert seen > 15


def test_the_rules_look_at_all_there_is():
    assert PROGRAM.features and {PROGRAM.part(name)[0] for name in PROGRAM.imports("main.py")} >= {*PROGRAM.features}
