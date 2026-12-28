"""What the type check refuses on behalf of the layers, wherever such code stands: in a package, in ``action/`` or in a helper.

Each of these mistakes looks right, and works as long as nothing goes wrong in the game. Beside each stands another honest way to
write it, which passes. The whole program is checked by ``ty check`` (``AGENTS.md``); here it is seen to refuse what it should.
"""

import re
import subprocess
import sys

import pytest

from tests._packages import ROOT

HEAD = """
from maapetit.agent.layers.l1 import BasicOps, Observation
from maapetit.agent.layers.l3.coverage import Covered, Part, Whole
from maapetit.agent.layers.task import Task
from maapetit.agent.shared.account_files import LockedFiles, locked_files
from maapetit.agent.shared.current_account import RunAccount
"""
# What goes wrong, and then: how it is refused, and how it is written instead.
PAIRS = {
    "an input that may have gone out is sent once more": (
        """def press(ops: BasicOps, seen: Observation) -> None:
    if not ops.click(9, 9, basis=seen):
        ops.click(9, 9, basis=seen)""",
        """def press(ops: BasicOps, seen: Observation) -> None:
    if ops.click(9, 9, basis=seen).not_sent:
        ops.click(9, 9, basis=seen)"""),
    "a click at a place in a picture that no longer holds": (
        """def press(ops: BasicOps) -> None:
    ops.click(9, 9)""",
        """def press(ops: BasicOps) -> None:
    ops.click(9, 9, basis=ops.observe())
    ops.press("menu")"""),
    "the part of a list that was seen passes for all of it": (
        """def count(found: Covered[list[str]]) -> int:
    return len(found.all)""",
        """def count(found: Covered[list[str]]) -> int | None:
    return len(found.all) if isinstance(found, Whole) else None"""),
    "what the part that was seen does not have passes for what the list does not have": (
        """def lacks(found: Covered[bool]) -> bool:
    return not found""",
        """def lacks(found: Covered[bool]) -> bool | None:
    return not found.all if isinstance(found, Whole) else None"""),
    "a record is written over what the client has saved in between": (
        """def forget(key: str) -> None:
    LockedFiles(None, None).save("cuisine", key, {})""",
        """def forget(key: str) -> None:
    with locked_files("cuisine", busy=OSError) as files:
        files.save("cuisine", key, {})"""),
    "nobody thought of a UID that does not read, and what was found goes into the record of somebody else": (
        """def whose(task: Task) -> str:
    return RunAccount(task.account_key).key""",
        """def whose(task: Task) -> str:
    return RunAccount(task.account_key, unread="refuse").key"""),
}


def test_the_type_check_refuses_what_does_harm_and_lets_the_other_way_pass(tmp_path):
    pytest.importorskip("ty")
    samples = {f"{kind}_{index}.py": source for index, pair in enumerate(PAIRS.values()) for kind, source in zip(("wrong", "right"), pair)}
    for name, source in samples.items():
        (tmp_path / name).write_text(f"{HEAD}\n{source}\n", encoding="utf-8")
    done = subprocess.run([sys.executable, "-X", "utf8", "-m", "ty", "check", "--project", str(ROOT), "--python", sys.prefix, "--output-format", "concise",
                           *(str(tmp_path / name) for name in samples)], cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=120)
    refused = {name: re.findall(rf"{name}:\d+:\d+: (error\[[^\n]*)", done.stdout) for name in samples}
    assert [name for name, errors in refused.items() if name.startswith("right") and errors] == [], done.stdout
    for index, harm in enumerate(PAIRS):
        assert refused[f"wrong_{index}.py"], f"{harm}: nothing says so\n{done.stdout}{done.stderr}"
