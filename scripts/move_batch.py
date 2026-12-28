"""Move files to their places, and say so wherever they are named.

    uv run --no-project python scripts/move_batch.py                  what of the table still stands where it was
    uv run --no-project python scripts/move_batch.py --all            move that, in this checkout
    uv run --no-project python scripts/move_batch.py TITLE            only what the table has under this title
    uv run --no-project python scripts/move_batch.py --check REF      what differs from REF but for what the table says more now
    uv run --no-project python scripts/move_batch.py --carry MAIN     bring this branch up to MAIN, over the moves made there

``scripts/old_places.txt`` is the table: what stood where, and where it goes, tests too. Code stays as it is. Only paths and imports
change, and the openings of the client's modules (``records/<module>/index.ts`` and ``store.ts``, ``tasks/index.ts``, ``runs/index.ts``)
are written from what others use of them. What the script cannot be sure of (a module named alone, a sentence that says where things
are) it prints, to be looked at by hand. Afterwards run the type checks and the tests of both languages.

``--check`` is for the reviewer: the script runs once more on REF, so only what was done by hand is left to read.
``--carry`` is for a pull request that was open meanwhile. For each commit of the main line that adds to the table it merges the main
line from just before, does the same to the files of the branch, and commits that as the merge with it; at last it merges the rest.
The branch keeps its own changes and its size. One that is older than this script fetches it first, and calls it from its own folder:
``git restore --source=upstream/main -- scripts/move_batch.py``.

A move writes its lines into the table, and they stay there: ``--carry`` goes by them. When no pull request from before is open any
more, this script and the table go.
"""

from __future__ import annotations

import ast
import io
import os
from collections import Counter, defaultdict
from collections.abc import Collection, Iterable, Iterator, Mapping
from dataclasses import dataclass
from functools import cache, cached_property
from pathlib import Path
import posixpath
import re
import subprocess
import sys
import tempfile

SCRIPT, TABLE = "scripts/move_batch.py", "scripts/old_places.txt"
CLIENT, AGENT = "client/src/", "src/maapetit/agent/"
# Where the names of each side are said, besides the documents.
SAID_IN = {CLIENT: (CLIENT, "client/tests/"), AGENT: ("src/", "tests/", "scripts/"), "client/src-tauri/": ("client/src-tauri/",)}
# What can name a file of the client or a module of the agent. Not the release notes: those tell what was.
TEXTS = (".ts", ".tsx", ".mjs", ".css", ".py", ".md", ".rs", ".yml", ".yaml", ".json", ".toml", "crossings.txt")
NOT_THOSE = re.compile(r"^(?:CHANGELOG\.md|resource/|options/|tasks/|changelog\.d/|licenses/)|/data/|-lock\.yaml$")
WIDTH = 120
LAYERS = {"l2": "Detections within one observation and closed-loop actions.", "l3": "Macros.", "l4": "Task flows.",
          "wiring": "Task entries: they assemble the layers over one L1 adapter, and do nothing else."}


@dataclass
class Tree:
    """What a commit or the checkout has: the texts that can name a file, and the paths of all files."""

    texts: dict[str, str]
    paths: set[str]


# ---- the table -----------------------------------------------------------------------------------------------------

@dataclass
class Batch:
    """A block of the table."""

    files: dict[str, str]  # where each stood -> its place
    kept: set[str]  # those of them that leave a line where they stood: others import them there
    names: dict[str, str]  # a name in the code -> the one that takes over. ``path: name`` is one that means other things elsewhere
    side: str = ""  # the folder in which these names are said


def batches(tree: Tree) -> dict[str, Batch]:
    """By title. A line with a path is about a file, ``=>`` when a line stays there that passes it on. Any other line is about a name in
    the code, and the title of its block ends with the folder where the name is said. ``path: old -> new`` is about the name that this
    module of the agent has, where others mean something else by it."""
    found: dict[str, Batch] = {}
    title = ""
    for line in tree.texts.get(TABLE, "").splitlines():
        entry = re.match(r"\s+(\S+(?:: \w+)?) ([-=])> (\S+)$", line)
        if not entry:
            title = line or title
            continue
        batch = found.setdefault(title, Batch({}, set(), {}, title.split()[-1].rstrip("/") + "/"))
        old, new = entry[1], entry[3]
        (batch.files if "/" in old and ": " not in old else batch.names)[old] = new
        if entry[2] == "=":
            batch.kept.add(old)
    return found


def added(before: Tree, after: Tree) -> dict[str, Batch]:
    """What the table of ``after`` says and that of ``before`` does not."""
    there = batches(before)
    more: dict[str, Batch] = {}
    for title, batch in batches(after).items():
        old = there.get(title, Batch({}, set(), {}))
        files, names = ({a: b for a, b in new.items() if was.get(a) != b} for new, was in ((batch.files, old.files), (batch.names, old.names)))
        if files or names:
            more[title] = Batch(files, batch.kept & files.keys(), names, batch.side)
    return more


# ---- files in texts ------------------------------------------------------------------------------------------------

def ways_to_say(old: str, new: str) -> Iterator[tuple[str, str]]:
    """Every way in which a file is named with a part of its path at least."""
    base = CLIENT if old.startswith(CLIENT) else AGENT
    a, b = old.removeprefix(base), new.removeprefix(CLIENT if new.startswith(CLIENT) else AGENT)
    for lead in ("client/src/", "src/", "") if base == CLIENT else ("src/maapetit/agent/", "maapetit/agent/", "agent/", ""):
        if lead or "/" in a:
            yield lead + a, lead + b
    if base == CLIENT:
        module, goes = a.rpartition(".")[0], b.rpartition(".")[0]
        yield "@/" + module, "@/" + goes
        yield f"`{module}`", f"`{goes}`"
        if "/" in module:  # as a test asks for it, and as a pattern does
            yield f"'{module}'", f"'{goes}'"
            yield module.replace("/", r"\/"), goes.replace("/", r"\/")
    elif not a.endswith("/__init__.py"):
        yield dotted(old), dotted(new)
        if "/" in a:
            yield dotted(old).removeprefix("maapetit.agent."), dotted(new).removeprefix("maapetit.agent.")


def dotted(path: str) -> str:
    return path.removeprefix("src/").removesuffix(".py").removesuffix("/__init__").replace("/", ".")


def package_of(path: str) -> str:
    """The package that a relative import in this file starts from."""
    return dotted(path) if path.endswith("/__init__.py") else dotted(path).rpartition(".")[0]


def any_of(names: Iterable[str], before: str, after: str) -> re.Pattern[str]:
    """One pattern for all these names, the longest first."""
    return re.compile(f"{before}(?:{'|'.join(sorted(map(re.escape, names), key=len, reverse=True)) or '(?!)'}){after}")


def stems(paths: Iterable[str]) -> re.Pattern[str]:
    """The names of these files without an end: whoever says one of the files says its name."""
    return any_of({posixpath.basename(path.removesuffix("/__init__.py")).split(".")[0] for path in paths}, r"\b", r"\b")


class Said:
    """The files of a batch, wherever a text says them."""

    def __init__(self, moves: Mapping[str, str]):
        self.said = {a: b for old, new in moves.items() for a, b in ways_to_say(old, new)}
        # A package as a whole, not something in it. Import statements were turned by what they mean.
        self.packages = {dotted(old): dotted(new) for old, new in moves.items() if old.startswith(AGENT) and old.endswith("/__init__.py")}
        # From its layer on (``l2.cards``): old -> the package or the part of it (``cooking/slots``), and the same with the new name.
        self.layered: dict[str, tuple[str, str]] = {}
        # Alone and with its ending, where the name changes: then the folder is said as well, if that changes too.
        self.alone: dict[str, str] = {}
        # Two words never mean something else: alone in the texts of its own package, and anywhere before one of its names.
        self.own: dict[str, str] = {}
        for old, new in moves.items():
            a, b = posixpath.basename(old), posixpath.basename(new)
            if a != b and not a.startswith("__init__"):
                beside = posixpath.dirname(old) == posixpath.dirname(new)
                self.alone[a] = b if beside else new.removeprefix(CLIENT if old.startswith(CLIENT) else AGENT)
            if not new.startswith(AGENT) or a.startswith("__init__"):
                continue
            (*home, folder, name), was = new.removeprefix(AGENT).removesuffix(".py").split("/"), a.removesuffix(".py")
            before = posixpath.basename(posixpath.dirname(old))
            if home and (folder in LAYERS or before not in LAYERS):
                self.layered[f"{folder}/{was}.py"] = "/".join(home), f"{folder}/{name}.py"
                if folder in LAYERS:  # in another folder ``vision.result`` may be a variable's
                    self.layered[f"{folder}.{was}"] = "/".join(home), f"{folder}.{name}"
            elif before in LAYERS:  # it leaves the layers
                self.layered[f"{before}/{a}"] = "", new.removeprefix(AGENT)
            if "_" in was and folder in LAYERS:
                self.own[was] = name
        self.before = {was: name for was, name in ((dotted(old).rpartition(".")[2], dotted(new).removeprefix("maapetit.agent."))
                                                   for old, new in moves.items() if new.startswith(AGENT)) if "_" in was and was != name.rpartition(".")[2]}
        self.stem = stems(moves)
        self.patterns = (any_of(self.said, r"(?<![\w.-])(?<!\w/)", r"(?![\w-])"), any_of(self.packages, r"(?<![\w./-])", r"(?![\w-]|\.\w| import\b)"),
                         any_of(self.layered, r"(?<![\w./-])", r"(?![\w-])"), any_of(self.own, "(?<=``)", r"(?=``|\.\w+(?:\(\))?``)"),
                         any_of(self.before, "(?<=`)", r"(?=\.(?!(?:py|json|rs|ts|npz|md)`)\w+(?:\(\))?`)"), any_of(self.alone, r"(?<![\w/.-])", r"(?![\w-])"))

    def turned(self, path: str, text: str) -> str:
        """``text`` of the file that will be at ``path``."""
        return "\n".join(self.line(path, line) if self.stem.search(line) else line for line in text.split("\n"))

    def line(self, path: str, text: str) -> str:
        said, packages, layered, own, before, alone = self.patterns
        here = path.removeprefix(AGENT) if path.startswith(AGENT) else ""
        package = here.split("/")[0]

        def from_layer(match: re.Match[str]) -> str:
            home, name = self.layered[match[0]]
            if not home or here.startswith(f"{home}/") and (home != package or here.count("/") < 3):
                return name
            home = home.removeprefix(f"{package}/") if package else home  # another part of the same place
            return f"{home}/{name}" if "/" in name else f"{home.replace('/', '.')}.{name}"

        text = said.sub(lambda match: self.said[match[0]], text)
        text = packages.sub(lambda match: self.packages[match[0]], text)
        text = layered.sub(from_layer, text)
        if package in {home.split("/")[0] for home, _ in self.layered.values()}:
            text = own.sub(lambda match: self.own[match[0]], text)
        text = before.sub(lambda match: self.before[match[0]], text)
        return alone.sub(lambda match: self.alone[match[0]], text)

    def doubtful(self, path: str, before: str, text: str) -> Iterator[str]:
        """Lines where one of the names stands alone in backticks: it may mean the module, or something else of that name. And
        in a program, a file that stood alone in quotes: whoever puts a path together there has its folder somewhere else."""
        names = {name.rpartition(".")[0] for name in self.alone}
        quoted = re.compile(r"""['"]([\w./-]+)['"]""")
        files = {self.alone[name] for name in quoted.findall(before) if name in self.alone} if path.endswith((".py", ".ts", ".tsx")) else set()
        for number, line in enumerate(text.splitlines(), 1):
            if (any(name in names for name in re.findall(r"`(\w+)(?:\.\w+)?(?:\(\))?`", line))
                    or any(name in files for name in quoted.findall(line))):
                yield f"{path}:{number}: {line.strip()[:140]}"


# ---- imports of the client -----------------------------------------------------------------------------------------

# The layers of these pages: a file that has to do with them asks for a moved file where it is now.
OURS = re.compile(r"^client/src/(?:catalog|records|tasks|runs|flows|features|components/items)/")
NAMED = re.compile(r"""^import\s+(type\s+)?\{([^}]*)\}\s*from\s*(['"])([^'"\n]+)\3;?\n?""", re.M)
SPECIFIER = re.compile(r"""(['"])((?:@/|\.\.?/)[^'"\s]+)\1""")
NAMES, STAND_IN = re.compile(r"""['"]((?:@/|\.\.?/)[^'"\s]+)['"]"""), re.compile(r"""vi\.(?:do)?[mM]ock\(\s*['"]([^'"]+)['"]""")
# A module of ``records/`` is used by its openings, and so are ``tasks/`` and ``runs/``. What a module reads and saves goes through its
# ``store.ts``: such files are named so. All that it works out, and all types, through its ``index.ts``. How anything is kept for an
# account, or on a device, is no record itself, and neither is how a task runs.
KEEPS = re.compile(r"records/(?!(?:account|device)/)\w+/(?:use[A-Z]\w*|\w+(?:Store|Record))\.tsx?$")
OPENING = re.compile(r"^client/src/(?:records/\w+/(?:index|store)|(?:runs|tasks)/index)\.ts$")
ENDINGS = ("", ".ts", ".tsx", "/index.ts", "/index.tsx")


def module_of(path: str) -> str | None:
    """The folder with openings that a file belongs to."""
    found = re.match(rf"{CLIENT}(records/\w+|runs|tasks)/", path)
    return str(found[1]) if found else None


def names_in(listed: str) -> list[tuple[str, bool]]:
    """``a, b as c, type D``: each name, and whether it is said to be a type."""
    names = [name.strip() for name in re.sub(r"//[^\n]*|/\*.*?\*/", "", listed, flags=re.S).split(",")]
    return [(re.sub(r"^type\s+", "", name), name.startswith("type ")) for name in names if name]


def import_line(names: Mapping[str, bool], module: str) -> str:
    types = all(names.values())
    listed = [name if types or not is_type else f"type {name}" for name, is_type in names.items()]
    line = f"import {'type ' if types else ''}{{ {', '.join(listed)} }} from '{module}';\n"
    return line if len(line) <= 170 else "\n".join([line[: line.index("{") + 1], *(f"  {name}," for name in listed), f"}} from '{module}';\n"])


class Client:
    """The imports of a client whose files move. A module is used from outside by its openings, and those hand on what the others
    use."""

    def __init__(self, tree: Tree, moves: Mapping[str, str], kept: Collection[str] = ()):
        self.tree, self.moves, self.kept = tree, moves, kept
        self.used: dict[str, dict[str, bool]] = defaultdict(dict)  # a file of a module, at its place -> what others use of it, and whether that is a type
        self.look: list[str] = []
        # The tests put a stand-in there for ``@/x``, while ``./x`` is the file itself: one must not turn into the other.
        config = tree.texts.get("client/vitest.config.ts", "").replace("\\", "")
        self.stand_ins = {f"{CLIENT}{name}.ts" for name in re.findall(r"find: /\^@/([\w/]+)\$/", config)}

    def target(self, path: str, name: str) -> tuple[str, str] | None:
        """The file that a string names from where ``path`` stands, and the end that the string leaves out."""
        start = posixpath.normpath(CLIENT + name[2:] if name.startswith("@/") else posixpath.join(posixpath.dirname(path), name))
        return next(((start + end, end) for end in ENDINGS if start + end in self.tree.paths), None)

    def types(self, path: str) -> set[str]:
        return set(re.findall(r"^export (?:declare )?(?:interface|type) (\w+)", self.tree.texts[path], re.M))

    def opening(self, old: str, name: str) -> str:
        """Through which opening the others get a name of a file, and that they do."""
        new, bare = self.moves.get(old, old), name.split(" as ")[0].strip()
        self.used[new][bare] = bare in self.types(old)
        return f"@/{module_of(new)}{'/store' if KEEPS.search(new) and not self.used[new][bare] else ''}"

    def behind(self, here: str, old: str) -> bool:
        """Whether a file outside the module asks for one behind its openings. The tests of a module look into it."""
        new = self.moves.get(old, old)
        return here.startswith(CLIENT) and not OPENING.match(new) and module_of(new) not in (None, module_of(here))

    def named(self, path: str, names: re.Pattern[str]) -> set[str]:
        """The files of the client that a file names."""
        return {found[0] for name in names.findall(self.tree.texts.get(path, "")) if (found := self.target(path, name))}

    def ours(self, path: str) -> bool:
        return path in self.moves and path not in self.kept or OURS.match(path) is not None

    @cached_property
    def going_on(self) -> dict[str, set[str]]:
        """The files of others that ask for a moved file where it stood, which passes it on, and for which."""
        said = stems(self.kept)
        asking = (path for path, text in self.tree.texts.items() if path.startswith(CLIENT) and path not in self.kept and not self.ours(path) and said.search(text))
        return {path: asked for path in asking if (asked := self.named(path, NAMES) & {*self.kept})}

    def stays(self, path: str) -> frozenset[str]:
        """The moved files for which this one goes on asking where they stood: all of them if it is somebody else's. A test puts its
        stand-in where those ask whom it is about. So it stays there only for what it comes to in files of others."""
        if not self.kept or path in self.kept or self.ours(path):
            return frozenset()
        if path.startswith(CLIENT):
            return frozenset(self.kept)
        if any(map(self.ours, near := self.named(path, NAMES))):
            return frozenset()
        seen, asked = {*self.kept} | self.named(path, STAND_IN), set[str]()  # what a test has a stand-in for is not loaded
        while near := {file for file in near if file not in seen and not self.ours(file)}:
            asked = asked.union(*(self.going_on.get(file, ()) for file in near))
            seen |= near
            near = {file for one in near for file in self.named(one, NAMES)}
        return frozenset(asked)

    def imports(self, path: str, text: str) -> str:
        """Every string that names a file of the client from where ``path`` stands, said from where it goes."""
        here = self.moves.get(path, path)
        stays = self.stays(path)
        asked: dict[str, dict[str, bool]] = defaultdict(dict)  # an opening -> all that this file takes through it
        parts: list[tuple[int, int, list[str]]] = []
        for match in NAMED.finditer(text):
            found = self.target(path, match[4])
            if found and found[0] not in stays and self.behind(here, found[0]):
                through = []
                for name, is_type in names_in(match[2]):
                    through.append(opening := self.opening(found[0], name))
                    asked[opening][name] = is_type or bool(match[1])
                parts.append((match.start(), match.end(), through))
        for match in NAMED.finditer(text) if asked else ():  # what this file takes there already joins it
            if match[4] in asked:
                parts.append((match.start(), match.end(), [match[4]]))
                asked[match[4]] |= {name: is_type or bool(match[1]) for name, is_type in names_in(match[2])}
        written_already: set[str] = set()  # one import for each opening, where the first of its names stood
        edits = []
        for start, end, through in sorted(parts):
            new = [opening for opening in dict.fromkeys(through) if opening not in written_already]
            written_already.update(new)
            edits.append((start, end, "".join(import_line(asked[opening], opening) for opening in new)))
        for start, end, new in reversed(edits):
            text = text[:start] + new + text[end:]

        def one(match: re.Match[str]) -> str:
            quote, name = str(match[1]), str(match[2])
            found = self.target(path, name)
            if found is None or found[0] in stays or found[0] not in self.moves and (posixpath.dirname(here) == posixpath.dirname(path) or name.startswith("@/")):
                return match[0]
            if self.behind(here, found[0]):  # loaded later, or for its types alone
                before, after = text[:match.start()], text[match.end():]
                taken = (re.search(r"\{([^{}]*)\}\s*=\s*(?:await\s+)?import\(\s*$", before) or re.match(r"\s*\)\s*\.then\(\s*\(?\{([^{}]*)\}", after)
                         or re.match(r"\s*\)\.(\w+)", after))
                through: set[str] = {self.opening(found[0], re.split(r"[:=]", item)[0].strip()) for item, _ in names_in(taken[1])} if taken else set()
                if len(through) == 1:
                    return quote + through.pop() + quote
                self.look.append(f"{here}: it loads {name} as a whole. Which names does it need?")
            new, end = self.moves.get(found[0], found[0]), found[1]
            said = new[: len(new) - len(end)] if end else new
            if end.startswith("/index") and said == posixpath.dirname(here):  # a page that has moved in beside its parts
                said += "/index"
            if here.startswith(CLIENT) and not (name.startswith(".") and new in self.stand_ins):
                said = f"./{posixpath.basename(said)}" if posixpath.dirname(new) == posixpath.dirname(here) else "@/" + said.removeprefix(CLIENT)
            else:  # the tests stand outside, and most of them go by "../src/"
                said = "@/" + said.removeprefix(CLIENT) if name.startswith("@/") else posixpath.relpath(said, posixpath.dirname(here))
            return quote + (said if said.startswith(("@/", ".")) else f"./{said}") + quote

        return SPECIFIER.sub(one, text)

    def openings(self, texts: Mapping[str, str]) -> dict[str, str]:
        """The openings with all that the others use. What one hands on already stays as it is."""
        handed: dict[str, dict[str, dict[str, bool]]] = defaultdict(lambda: defaultdict(dict))
        for file, names in self.used.items():
            for name, is_type in names.items():
                opening = "store" if KEEPS.search(file) and not is_type else "index"
                handed[f"{posixpath.dirname(file)}/{opening}.ts"][posixpath.basename(file).rpartition(".")[0]][name] = is_type
        result = {}
        for path, files in handed.items():
            text = texts.get(path, "")
            for file, names in sorted(files.items()):
                line = re.search(rf"^export (type )?\{{([^}}]*)\}} from '\./{file}';\n", text, re.M)
                before = {name: is_type or bool(line[1]) for name, is_type in names_in(line[2])} if line else {}
                if not names.keys() <= before.keys():
                    every = before | names
                    types = all(every.values())
                    listed = sorted(name for name in every if not every[name]) + [name if types else f"type {name}" for name in sorted(every) if every[name]]
                    new = f"export {'type ' if types else ''}{{ {', '.join(listed)} }} from './{file}';\n"
                    text = text.replace(line[0], new) if line else text + new
            result[path] = text
        return result


# ---- imports of the agent ------------------------------------------------------------------------------------------

def from_imports(body: Iterable[ast.stmt]) -> Iterator[ast.ImportFrom]:
    """Every ``from`` import of a module, those inside of functions as well."""
    for node in body:
        if isinstance(node, ast.ImportFrom):
            yield node
        for field in ("body", "orelse", "finalbody", "handlers", "cases"):
            yield from from_imports(getattr(node, field, ()))


class Agent:
    """The modules of a tree, and where each goes."""

    def __init__(self, tree: Tree, moves: Mapping[str, str]):
        self.modules = {dotted(path) for path in tree.paths if path.endswith(".py")}
        self.moved = {dotted(old): dotted(new) for old, new in moves.items() if old.endswith(".py")}
        # Names that a layer package passes on, and which module of this batch has them.
        self.passed_on: dict[tuple[str, str], str] = {}
        for path, text in tree.texts.items():
            if path.startswith(AGENT) and path.endswith(tuple(f"/{layer}/__init__.py" for layer in LAYERS)) and path not in moves:
                for node in ast.parse(text).body:
                    if isinstance(node, ast.ImportFrom) and (source := self.source(path, node)) in self.moved:
                        self.passed_on |= {(dotted(path), alias.asname or alias.name): source for alias in node.names}

    def source(self, path: str, node: ast.ImportFrom) -> str:
        """The module that an import statement names."""
        package = package_of(path).split(".")
        above = package[: len(package) - node.level + 1] if node.level else []
        return ".".join([*above, node.module] if node.module else above)

    def goes(self, package: str, name: str) -> str:
        """Where to import a name from that a layer package passed on: the module itself when it is of that layer, or of none any
        more, else that layer beside it, which passes it on in its turn."""
        home, layer = self.passed_on[package, name], package.rpartition(".")[2]
        new = self.moved[home].split(".")
        above = next((depth for depth, part in enumerate(new) if part in {"l1", *LAYERS}), None)
        return ".".join(new if home.split(".")[-2] == layer or above is None else [*new[:above], layer])

    def statement(self, path: str, here: str, node: ast.ImportFrom) -> dict[str, list[str]] | None:
        """What an import statement becomes: module -> names. None when it stays."""
        source, stays = self.source(path, node), True
        found: dict[str, list[str]] = {}
        for alias in node.names:
            module, item = source, alias.name
            if f"{source}.{alias.name}" in self.modules:  # a module as a whole
                new = self.moved.get(f"{source}.{alias.name}", f"{source}.{alias.name}")
                module, _, item = new.rpartition(".")
                stays &= new == f"{source}.{alias.name}"
            elif (source, alias.name) in self.passed_on:
                module, stays = self.goes(source, alias.name), False
            elif source in self.moved:
                module, stays = self.moved[source], False
            bound = alias.asname or alias.name
            beside = here.startswith("src/") and module.rpartition(".")[0] == package_of(here) and module in self.moved.values()
            found.setdefault("." + module.rpartition(".")[2] if beside else module, []).append(item if item == bound else f"{item} as {bound}")
        return None if stays and (not node.level or here == path) else found

    def imports(self, path: str, here: str, text: str) -> str:
        """Every import statement of a module, by what it means."""
        tree, lines = ast.parse(text), text.split("\n")
        edits: list[tuple[int, int, list[str]]] = []
        ours = [node.end_lineno or 0 for node in tree.body if isinstance(node, ast.ImportFrom) and not node.level and (node.module or "").startswith("maapetit")]
        from_afar: list[str] = []  # what a module had beside it and now has not: that goes to the other absolute imports
        for node in from_imports(tree.body):
            if (found := self.statement(path, here, node)) is not None:
                first = lines[node.lineno - 1]
                indent, comment = first[: len(first) - len(first.lstrip())], re.search(r"(?<=[\w)])  #.*$", first)
                new: list[str] = []
                for module, names in found.items():
                    apart = node.level and node in tree.body and not module.startswith(".") and ours and ours[-1] < node.lineno
                    (from_afar if apart else new).extend(written(module, names, indent))
                if comment and new:
                    new[0] += comment[0]
                edits.append((node.lineno, node.end_lineno or node.lineno, new))
        if from_afar:
            edits.append((ours[-1] + 1, ours[-1], from_afar))
        for start, end, new in sorted(edits, key=lambda edit: edit[0], reverse=True):
            lines[start - 1:end] = new
        if not edits:
            return text
        return self.in_order(text, tree, "\n".join(lines))

    def in_order(self, old_text: str, old: ast.Module, text: str) -> str:
        """Our own imports at the top: sorted by module, what one module now gives in two parts joined, and as much room below as before."""
        def ours(tree: ast.Module) -> list[ast.ImportFrom]:
            return [node for node in tree.body if isinstance(node, ast.ImportFrom) and not node.level and (node.module or "").startswith("maapetit")]

        def room(tree: ast.Module, text: str) -> tuple[int, int]:
            """The end of the last import at the top, and how many empty lines follow."""
            imports = [node.end_lineno or 0 for node in tree.body if isinstance(node, (ast.Import, ast.ImportFrom))]
            below = text.split("\n")[max(imports, default=0):]
            return max(imports, default=0), next((number for number, line in enumerate(below) if line.strip()), 0)

        tree, lines = ast.parse(text), text.split("\n")
        (last, empty), (_, before) = room(tree, text), room(old, old_text)
        lines[last:last + empty] = [""] * before
        nodes = ours(tree)
        ends = [node.end_lineno or node.lineno for node in nodes]
        if any(end + 1 != node.lineno for end, node in zip(ends, nodes[1:])):  # something else stands between them
            return "\n".join(lines)
        were = Counter(self.moved.get(str(node.module), node.module) for node in ours(old))
        parts: dict[str, list[ast.ImportFrom]] = defaultdict(list)
        for node in nodes:
            parts[str(node.module)].append(node)
        block: list[str] = []
        for module, some in sorted(parts.items()):
            sources = [line for node in some for line in lines[node.lineno - 1:node.end_lineno]]
            if len(some) > max(1, were[module]) and not any("#" in line for line in sources):
                names = {alias.name + (f" as {alias.asname}" if alias.asname else "") for node in some for alias in node.names}
                sources = written(module, sorted(names, key=lambda name: (0 if name.split()[0].isupper() else 1 if name[0].isupper() else 2, name.lower())), "")
            block += sources
        return "\n".join([*lines[:nodes[0].lineno - 1], *block, *lines[ends[-1]:]] if nodes else lines)

    def layer_package(self, path: str, text: str) -> str:
        """The package of a layer passes on nothing any more of the modules that go."""
        gone = {name for package, name in self.passed_on if package == dotted(path)}
        if not gone:
            return text
        tree, lines = ast.parse(text), text.split("\n")
        for node in reversed(tree.body):
            if isinstance(node, ast.ImportFrom) and self.source(path, node) in self.moved:
                del lines[node.lineno - 1:node.end_lineno]
            elif isinstance(node, ast.Assign) and ast.unparse(node.targets[0]) == "__all__":
                names = [name for name in ast.literal_eval(node.value) if name not in gone]
                lines[node.lineno - 1:node.end_lineno] = filled(names)
        return re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).rstrip("\n") + "\n"

    def new_packages(self, paths: set[str]) -> Iterator[tuple[str, str]]:
        """The ``__init__.py`` of each package that gets its first module, or its first name to pass on. What a place of the game is
        about is for a person to say there."""
        ours = [module.split(".") for module in self.moved.values() if module.startswith("maapetit.agent.")]
        packages = {".".join(module[:depth]) for module in ours for depth in range(3, len(module))}
        for package in sorted(packages | {self.goes(*passed) for passed in self.passed_on} - {*self.moved.values()}):
            path = f"src/{package.replace('.', '/')}/__init__.py"
            layer = package.rpartition(".")[2]
            if path in paths or package == "maapetit.agent":
                continue
            handed: dict[str, list[str]] = {}
            for (source, name), home in self.passed_on.items():
                if self.goes(source, name) == package:
                    handed.setdefault(self.moved[home], []).append(name)
            text = f'"""{LAYERS[layer]}"""\n' if layer in LAYERS else ""
            if handed:
                names = sorted(name for some in handed.values() for name in some)
                text = "\n".join([f'"""{LAYERS[layer]}', "", f"{', '.join(f'``{name}``' for name in names)}: of the layer below, passed on for the one above.", '"""', "",
                                  *(line for module, some in sorted(handed.items()) for line in written(module, sorted(some), "")), "", *filled(names), ""])
            yield path, text


def written(module: str, names: Iterable[str], indent: str) -> list[str]:
    names = list(names)
    line = f"{indent}from {module} import {', '.join(names)}"
    return [line] if len(line) <= WIDTH else [f"{indent}from {module} import (", *(f"{indent}    {name}," for name in names), f"{indent})"]


def filled(names: list[str]) -> list[str]:
    """``__all__``, as many names to a line as fit."""
    line = "__all__ = [" + ", ".join(f'"{name}"' for name in names) + "]"
    if len(line) <= WIDTH:
        return [line] if names else []
    lines = [""]
    for name in names:
        if len(lines[-1]) + len(name) + 8 > WIDTH - 4:
            lines.append("")
        lines[-1] += f' "{name}",' if lines[-1] else f'    "{name}",'
    return ["__all__ = [", *lines, "]"]


# ---- moving ----------------------------------------------------------------------------------------------------------

def wanted(path: str) -> bool:
    return path == TABLE or path.endswith(TEXTS) and not NOT_THOSE.search(path)


def moved(tree: Tree, moves: Mapping[str, str], kept: Collection[str] = ()) -> tuple[Tree, list[str]]:
    """The tree with these files at their places, and what to look at by hand."""
    moves = {old: new for old, new in moves.items() if old in tree.paths}
    files, client, agent = Said(moves), Client(tree, moves, kept), Agent(tree, moves)
    said_but = cache(lambda stays: Said({old: new for old, new in moves.items() if old not in stays}) if stays else files)
    result = Tree({}, {moves.get(path, path) for path in tree.paths})
    look: list[str] = []
    # Whoever names one of these files, or imports it through the package of its layer, says one of these words.
    said = stems([*moves, *(package.replace(".", "/") for package, _ in agent.passed_on)])
    for path, text in tree.texts.items():
        here = moves.get(path, path)
        if path == TABLE or here == path and not said.search(text):
            result.texts[path] = text
            continue
        turned = files
        if path.startswith("client/") and path.endswith((".ts", ".tsx", ".mjs")):
            turned = said_but(client.stays(path))
            text = client.imports(path, text)
        elif path.endswith(".py") and agent.moved:
            text = agent.imports(path, here, agent.layer_package(path, text) if path.endswith("/__init__.py") else text)
        result.texts[here] = turned.turned(here, text)
        look += files.doubtful(here, text, result.texts[here])
    for path in sorted({*kept} & moves.keys()):  # after the texts were turned, which would have it say itself
        module = "@/" + moves[path].removeprefix(CLIENT).rpartition(".")[0]
        result.texts[path] = f"/** Now `{moves[path].removeprefix(CLIENT)}`. Here it is only passed on to those who import it by this name; once nobody does, this file can go */\nexport * from '{module}';\n"
        result.paths.add(path)
    for path, text in [*client.openings(result.texts).items(), *agent.new_packages(result.paths)]:
        result.texts[path] = text
        result.paths.add(path)
    for path in emptied(moves, result.paths):
        result.paths.remove(path)
        del result.texts[path]
    return result, client.look + look


def emptied(moves: Mapping[str, str], paths: set[str]) -> list[str]:
    """A package of the agent goes with the last module that stood in it."""
    folders = {posixpath.dirname(old) for old in moves if old.startswith(AGENT)}
    return [f"{folder}/__init__.py" for folder in folders if {path for path in paths if path.startswith(f"{folder}/")} == {f"{folder}/__init__.py"}]


def takers(tree: Tree, home: str, name: str) -> tuple[set[str], set[str]]:
    """Who means the ``name`` of this module of the agent by it: itself, whoever takes something from it, be it by way of a package, and
    the tests of all these. Then the tests that also have to do with another module that calls something of its own so."""
    agent, found = Agent(tree, {}), {home}

    def names_one(path: str, text: str, modules: Collection[str]) -> bool:
        """Whether a file imports one of these, or something of it, or says its whole path."""
        if not any(module.rpartition(".")[2] in text for module in modules):
            return False
        return any(re.search(rf"\b{re.escape(module)}\b", text) for module in modules) or bool({*modules} & {
            said for node in from_imports(ast.parse(text).body) for said in (agent.source(path, node), *(f"{agent.source(path, node)}.{alias.name}" for alias in node.names))})

    passing = {dotted(home)}
    while passing:  # a package that passes on what it takes from there is as good as the file
        more: set[str] = {path for path, text in tree.texts.items() if path.startswith(AGENT) and path.endswith(".py") and path not in found and names_one(path, text, passing)}
        found |= more
        passing = {dotted(path) for path in more if path.endswith("/__init__.py")}
    has_one = re.compile(rf"^\s*(?:def |class )?{name}\b\s*(?:[(:=]|$)", re.M)
    others = {dotted(path) for path, text in tree.texts.items() if path.startswith(AGENT) and path not in found and has_one.search(text)}
    tests: set[str] = {path for path, text in tree.texts.items() if path.startswith("tests/") and path.endswith(".py") and re.search(rf"\b{name}\b", text) and names_one(path, text, {dotted(path) for path in found})}
    both: set[str] = set()
    for path in sorted(tests):  # the import says whose name it is; where there is none, whom the test has to do with
        sources = {agent.source(path, node) for node in from_imports(ast.parse(tree.texts[path]).body) if any(alias.name == name for alias in node.names)}
        if sources and not sources <= {dotted(one) for one in found}:
            tests.remove(path)
        elif not sources and names_one(path, tree.texts[path], others):
            both.add(path)
    return {*found, *tests} - both, both


def renamed(tree: Tree, side: str, names: Mapping[str, str]) -> tuple[Tree, list[str]]:
    """The tree with these names replaced on their side and in the documents, and what to look at by hand. They are replaced as words,
    in strings and comments too: so a name that means other things elsewhere is on the list with the file that has it."""
    plain = {old: new for old, new in names.items() if old.isidentifier() or "$" in old}
    # Not as a part of a path: a file is called what the block about files says. ``</Name>`` is no path.
    around = r"(?:(?<=</)|(?<![\w$/-]))", r"(?![\w$/-]|\.(?:tsx?|py)\b)"
    word = any_of(plain, *around)
    left, taken = any_of(plain, r"(?<![\w$-])", r"(?![\w$-])"), any_of(plain.values(), r"(?<![\w$/-])", r"(?![\w$/-])")
    result = Tree(dict(tree.texts), tree.paths)
    look: list[str] = []

    def turn(path: str, pattern: re.Pattern[str], to: Mapping[str, str]) -> None:
        text = result.texts[path]
        new = pattern.sub(lambda match: to[match[0]], text)
        for name in {to[match[0]] for match in pattern.finditer(text)}:  # ``a as b`` when a is b now
            new = re.sub(rf"(?<!\w){re.escape(name)} as {re.escape(name)}(?!\w)", name, new)
        result.texts[path] = new

    for path, text in tree.texts.items():
        if path == TABLE:
            continue
        ours = path.startswith(SAID_IN[side]) or path.endswith(".md")
        if ours and word.search(text):
            before = {match[0] for match in taken.finditer(text)}
            look += [f"{path}: said {name} before; is that another thing?" for name in sorted(before & {plain[match[0]] for match in word.finditer(text)})]
            turn(path, word, plain)
        elif not ours and left.search(text):  # what another language says of it. Something of its own may be called the same there
            look += [f"{path}:{number}: {line.strip()[:140]}" for number, line in enumerate(text.splitlines(), 1)
                     if any(left.search(said) for said in re.findall(r"`([^`]+)`", line))]
    for old, new in names.items():
        if ": " in old:
            home, _, name = old.partition(": ")
            own = any_of([name], *around)
            theirs, both = takers(result, posixpath.join("/", side, home)[1:], name)
            for path in sorted(theirs):
                turn(path, own, {name: new})
            look += [f"{path}: said {name}, is it that of {home}?" for path in sorted(both | {path for path, text in result.texts.items() if path.endswith(".md") and own.search(text)})]
    return result, look


def done(tree: Tree, wanted: Iterable[Batch]) -> tuple[Tree, list[str]]:
    """The tree with these batches done, all files at once, and what to look at by hand."""
    wanted = list(wanted)
    look: list[str] = []
    if moves := {old: new for batch in wanted for old, new in batch.files.items()}:
        tree, look = moved(tree, moves, {old for batch in wanted for old in batch.kept})
    for batch in wanted:
        if batch.names:
            tree, more = renamed(tree, batch.side, batch.names)
            look += more
    return tree, look


# ---- git ---------------------------------------------------------------------------------------------------------------

def ask(*args: str, data: bytes = b"", index: str = "") -> subprocess.CompletedProcess[bytes]:
    """Git gets no terminal, so it cannot wait there for somebody to type."""
    return subprocess.run(["git", "-c", "core.quotepath=off", *args], input=data, capture_output=True,
                          env=os.environ | ({"GIT_INDEX_FILE": index} if index else {}))


def refused(args: Iterable[str], answer: subprocess.CompletedProcess[bytes]) -> SystemExit:
    """In git's own words."""
    reason = (answer.stderr or answer.stdout).decode("utf-8", "replace").strip()
    return SystemExit(f"git {' '.join(args)[:120]} failed:\n{reason}")


def git(*args: str, data: bytes = b"", index: str = "") -> str:
    answer = ask(*args, data=data, index=index)
    if answer.returncode:
        raise refused(args, answer)
    return answer.stdout.decode("utf-8", "replace").rstrip("\n")


def checkout() -> Tree:
    paths = {path for path in git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0") if Path(path).is_file()}
    return Tree({path: Path(path).read_text(encoding="utf-8") for path in sorted(paths) if wanted(path)}, paths)


def committed(ref: str) -> Tree:
    return tree_of(git("rev-parse", f"{ref}^{{commit}}"))


@cache
def tree_of(commit: str) -> Tree:
    paths = git("ls-tree", "-r", "-z", "--name-only", commit).split("\0")
    texts, at = {}, 0
    names = [path for path in paths if wanted(path)]
    out = ask("cat-file", "--batch", data="".join(f"{commit}:{path}\n" for path in names).encode()).stdout
    for path in names:
        end = out.index(b"\n", at)
        size = int(out[at:end].split()[-1])
        texts[path], at = out[end + 1:end + 1 + size].decode("utf-8").replace("\r\n", "\n"), end + 2 + size
    return Tree(texts, set(paths))


def write(before: Tree, after: Tree) -> int:
    """Put what changed into the checkout, with the line ends that each file has there. How many files were written."""
    changed = [path for path, text in after.texts.items() if before.texts.get(path) != text]
    for path in changed:
        file = Path(path)
        crlf = file.is_file() and b"\r\n" in file.read_bytes()
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes((after.texts[path].replace("\n", "\r\n") if crlf else after.texts[path]).encode("utf-8"))
    for path in before.texts.keys() - after.texts.keys():
        Path(path).unlink()
    return len(changed)


@cache
def table(ref: str) -> Tree:
    """The table alone, as a commit has it."""
    return Tree({TABLE: git("show", f"{ref}:{TABLE}")} if git("ls-tree", "--name-only", ref, "--", TABLE) else {}, set())


def done_since(ref: str, now: Tree) -> tuple[Tree, list[str]]:
    """``ref`` with all done that the table of ``now`` says more than its own, the table as it is now, and the titles of it."""
    before = committed(ref)
    more = added(before, now)
    tree, _ = done(before, more.values())
    own = {TABLE: now.texts[TABLE]} if TABLE in now.texts else {}
    return Tree({path: text for path, text in tree.texts.items() if path != TABLE} | own, tree.paths - {TABLE} | own.keys()), list(more)


def commit(tree: Tree, on: str) -> str:
    """A commit on top of ``on`` with these texts, and all else as it is there."""
    was = committed(on)
    changed = {path: text for path, text in tree.texts.items() if was.texts.get(path) != text}
    with tempfile.TemporaryDirectory() as folder:
        files = [Path(folder) / str(number) for number in range(len(changed))]
        for file, text in zip(files, changed.values()):
            file.write_bytes(text.encode("utf-8"))
        ids = git("hash-object", "-w", "--no-filters", "--stdin-paths", data="\n".join(map(str, files)).encode("utf-8")).split()
        rows = [f"0 {'0' * 40}\t{path}" for path in was.texts.keys() - tree.texts.keys()] + [f"100644 {name}\t{path}" for name, path in zip(ids, changed)]
        index = str(Path(folder) / "index")
        git("read-tree", on, index=index)
        git("update-index", "--index-info", data="\n".join(rows).encode("utf-8") + b"\n", index=index)
        return git("commit-tree", git("write-tree", index=index), "-p", on, "-m", SCRIPT)


def solve(refusal: SystemExit | None = None) -> SystemExit:
    """What to do about the files that a merge left open. Without any, it was refused for another reason."""
    if not (files := git("diff", "--name-only", "--diff-filter=U")):
        return refusal or SystemExit("nothing is open")
    return SystemExit(f"You and others changed the same lines in\n  {files.replace(chr(10), chr(10) + '  ')}\n"
                      "Solve them and commit, as in any merge. Then call this again: it goes on from there.")


def settled() -> bool:
    """Whether nothing is open any more but the script and its table. Somebody may have committed the script that he fetched together with what he
    solved, and a later merge brings another one. Both are the main line's, so there is nothing to solve."""
    files = git("diff", "--name-only", "--diff-filter=U").splitlines()
    for path in {SCRIPT, TABLE} & {*files}:
        git("checkout", "MERGE_HEAD", "--", path)
    return bool(files) and not {*files} - {SCRIPT, TABLE}


def merge(ref: str) -> None:
    args = ("merge", "--no-edit", ref)
    if (answer := ask(*args)).returncode:
        if not settled():
            raise solve(refused(args, answer))
        git("commit", "--no-edit", "--quiet")


def merge_done(ref: str, own: str, plain: str, titles: list[str]) -> None:
    """Commit the branch with the batches of ``ref`` done (``own``) as the merge with it. ``plain`` is the main line from before
    ``ref`` with the same done: from there ``ref`` has what was changed by hand, and the branch what is its own."""
    args = ("merge-tree", "--write-tree", f"--merge-base={plain}", own, ref)
    answer = ask(*args)
    if answer.returncode > 1:
        raise refused(args, answer)
    tree, *lines = answer.stdout.decode("utf-8", "replace").split("\n")
    message = f"合并主线：{titles[0]}" if len(titles) == 1 else "\n".join([f"合并主线：搬了位置、换了名字的 {len(titles)} 批", "", *(f"- {title}" for title in titles)])
    if not answer.returncode:
        git("merge", "--ff-only", "--quiet", git("commit-tree", tree, "-p", "HEAD", "-p", ref, "-m", message))
        return
    # Leave it in the checkout as git leaves a merge: the files with both versions in them, and marked as open.
    git("merge", "--no-commit", "--no-ff", "--strategy=ours", "-m", message, ref)
    try:
        git("read-tree", "-m", "-u", "HEAD", tree)
    except SystemExit:
        git("merge", "--abort")
        raise
    stages = [line for line in lines if re.match(r"\d{6} [0-9a-f]+ [123]\t", line)]
    rows = [f"0 {'0' * 40}\t{path}" for path in dict.fromkeys(line.partition("\t")[2] for line in stages)] + stages
    git("update-index", "--index-info", data="\n".join(rows).encode("utf-8") + b"\n")
    if not settled():
        raise solve()
    git("commit", "--no-edit", "--quiet")


def fetched(main: str) -> bytes:
    """This script as it was fetched from ``main`` by hand; nothing where it is the one that the branch has."""
    file = Path(SCRIPT)
    if not file.is_file() or git("ls-tree", "--name-only", "HEAD", "--", SCRIPT) and not git("status", "--porcelain", "--", SCRIPT):
        return b""
    was = file.read_bytes()
    if was.replace(b"\r\n", b"\n").decode("utf-8").rstrip("\n") != git("show", f"{main}:{SCRIPT}"):
        raise SystemExit(f"{SCRIPT} is not the one of {main}. Commit your changes to it, or fetch it again: git restore --source={main} -- {SCRIPT}")
    return was


def set_aside(main: str) -> bytes:
    """Take what was fetched out of the way: the merges bring it, and git writes over no change. What it was, in case it is needed again."""
    file = Path(SCRIPT)
    if not (was := fetched(main)):
        return was
    if git("ls-tree", "--name-only", "HEAD", "--", SCRIPT):
        git("checkout", "HEAD", "--", SCRIPT)
    else:
        git("rm", "--cached", "--quiet", "--ignore-unmatch", "--", SCRIPT)
        file.unlink()
    return was


def newest(main: str) -> None:
    """Go on with the script as ``main`` has it. Whoever stopped to solve something in between has an older one in his checkout, and that one knows
    less than the table asks for further on."""
    if not git("ls-tree", "--name-only", main, "--", SCRIPT):
        return
    theirs = git("show", f"{main}:{SCRIPT}")
    if theirs == Path(__file__).read_text(encoding="utf-8").replace("\r\n", "\n").rstrip("\n"):
        return
    with tempfile.TemporaryDirectory() as folder:
        script = Path(folder) / Path(SCRIPT).name
        script.write_text(theirs + "\n", encoding="utf-8", newline="\n")
        raise SystemExit(subprocess.run([sys.executable, "-X", "utf8", str(script), "--carry", main]).returncode)


def carry(main: str) -> None:
    if [int(number) for number in re.findall(r"\d+", git("version"))[:2]] < [2, 40]:
        raise SystemExit("This needs git 2.40 or newer: git merge-tree --merge-base.")
    fetched(main)
    newest(main)
    if git("status", "--porcelain", "--untracked-files=no", "--", ".", f":(exclude){SCRIPT}"):
        raise SystemExit("Commit your changes first. When a merge is open, solve it and commit that.")
    # Oldest first, the main line before and after each move. Moves that follow each other directly are one step.
    steps: list[tuple[str, str]] = []
    for ref in git("rev-list", "--reverse", "--first-parent", f"HEAD..{main}", "--", TABLE).splitlines():
        before = git("rev-parse", f"{ref}^")
        if added(table(before), table(ref)):
            before = steps.pop()[0] if steps and steps[-1][1] == before else before
            steps.append((before, ref))
    script = set_aside(main)
    try:
        for before, after in steps:
            print("Merging the main line up to:", git("log", "-1", "--format=%h %s", before), flush=True)
            merge(before)
            titles = list(added(table(before), table(after)))
            print("Carrying over, up to a minute:", *titles, sep="\n  ", flush=True)
            plain, _ = done_since(before, table(after))
            ours, _ = done_since("HEAD", table(after))
            merge_done(after, commit(ours, "HEAD"), commit(plain, before), titles)
        print("Merging the rest of the main line.", flush=True)
        merge(main)
    except SystemExit:
        if script and not Path(SCRIPT).exists():
            Path(SCRIPT).write_bytes(script)
        raise
    print(f"The branch is up to {main}. Now run the type checks of both languages: what is new in it may still say something old.")


def main(args: list[str]) -> None:
    os.chdir(git("rev-parse", "--show-toplevel"))  # the repository is the one it is called in, wherever the script lies
    match args:
        case []:
            now = checkout()
            for title, batch in batches(now).items():
                print(f"{sum(old in now.paths for old in batch.files):4} of {len(batch.files):3} files left  {title}" if batch.files else f"{len(batch.names):4} names  {title}")
        case ["--check", ref]:
            now = checkout()
            made, titles = done_since(ref, now)
            left = sorted(path for path in made.texts.keys() | now.texts.keys() if wanted(path) and made.texts.get(path) != now.texts.get(path))
            print(f"Moved since {ref}: {', '.join(titles) or 'nothing'}. Changed by hand: {len(left)} files.", *left, sep="\n  ")
        case ["--carry", ref]:
            carry(ref)
        case [title] if title in {"--all", *batches(before := checkout())}:
            after, look = done(before, [batch for name, batch in batches(before).items() if title == name or title == "--all" and batch.files])
            count = write(before, after)
            print(f"{len(before.texts.keys() - after.texts.keys())} files moved, {count} written.")
            if look:
                print("Look at these by hand:", *look, sep="\n  ")
        case _:
            raise SystemExit(__doc__)


if __name__ == "__main__":
    for stream in (sys.stdout, sys.stderr):
        if isinstance(stream, io.TextIOWrapper):
            stream.reconfigure(encoding="utf-8")
    main(sys.argv[1:])
