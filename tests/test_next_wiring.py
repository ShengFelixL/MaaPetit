"""Assembly and L1 semantics of the refactored edition (draft v1.2).

- Assembly only constructs: one L1 adapter per callback, shared by every component, and
  no screenshot, input or record write while assembling.
- L1 commands are not sent / sent / uncertain; anything but "not sent" makes earlier
  observations stale for every component over the same adapter, and so does a focus change.
- A stop raises ``TaskStopped`` before anything is sent.
"""

import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np

from maapetit.agent.next.l1 import Command, Observation, Sent
from maapetit.agent.next.l1 import runtime_adapter
from maapetit.agent.next.l1.runtime_adapter import RuntimeOps
from maapetit.agent.next.l2 import CookingCatalogVision, CookingInventoryVision
from maapetit.agent.next.wiring import cooking_inventory_scan, cooking_recipe_scan
from maapetit.agent.task_control import TaskStopped

FRAME = np.zeros((720, 1280, 3), np.uint8)


class FakeRuntime:
    def __init__(self, *, click=True, stopped=False):
        self.result = click
        self.stopped = stopped
        self.sent = []

    def capture(self):
        return FRAME

    def click(self, x, y, *, post_delay=0.45):
        self.sent.append(("click", x, y))
        if isinstance(self.result, BaseException):
            raise self.result
        return self.result

    def scroll(self, x, y, **_):
        self.sent.append(("wheel", x, y))
        return True

    def press_key(self, key, **_):
        self.sent.append(("press", key))
        return True

    def sleep(self, seconds):
        pass

    def log(self, text):
        pass


class RecordingOps:
    """A fake L1 that fails the test on any use: assembly must only construct."""

    def __init__(self):
        self.used = []

    def __getattr__(self, name):
        def record(*args, **kwargs):
            self.used.append(name)
            raise AssertionError(f"assembly used L1: {name}")
        return record


def _adapters(root, seen=None, depth=0):
    """Every L1 adapter reachable from ``root`` through instance attributes."""
    seen = set() if seen is None else seen
    found = []
    if id(root) in seen or depth > 6:
        return found
    seen.add(id(root))
    if isinstance(root, RecordingOps):
        return [root]
    for value in vars(root).values() if hasattr(root, "__dict__") else ():
        if isinstance(value, RecordingOps):
            found.append(value)
        elif hasattr(value, "__dict__") and type(value).__module__.startswith("maapetit.agent.next"):
            found.extend(_adapters(value, seen, depth + 1))
    return found


class AssemblyTest(unittest.TestCase):
    ENTRIES = {
        "inventory scan": cooking_inventory_scan.assemble,
        "recipe scan": cooking_recipe_scan.assemble,
    }

    def test_each_callback_builds_one_adapter_and_uses_nothing_while_assembling(self):
        for name, assemble in self.ENTRIES.items():
            with self.subTest(name), patch.object(runtime_adapter, "runtime_ops") as factory, \
                    patch("maapetit.agent.cuisine_record.replace_inventory", side_effect=AssertionError), \
                    patch("maapetit.agent.cuisine_record.apply_recipe_scan", side_effect=AssertionError):
                ops = RecordingOps()
                factory.return_value = ops
                built = assemble(object())
                self.assertEqual(factory.call_count, 1)
                self.assertEqual(ops.used, [])
                adapters = _adapters(built)
                self.assertTrue(adapters)
                self.assertTrue(all(adapter is ops for adapter in adapters))

    def test_callbacks_do_not_share_adapters(self):
        with patch.object(runtime_adapter, "runtime_ops", side_effect=lambda context: RecordingOps()):
            first, second = cooking_recipe_scan.assemble(object()), cooking_recipe_scan.assemble(object())
        self.assertIsNot(_adapters(first)[0], _adapters(second)[0])


class CommandTest(unittest.TestCase):
    def test_three_states(self):
        self.assertEqual(RuntimeOps(FakeRuntime(click=True)).click(1, 2).state, Sent.SENT)
        uncertain = RuntimeOps(FakeRuntime(click=False)).click(1, 2)
        self.assertEqual(uncertain.state, Sent.UNCERTAIN)
        self.assertTrue(uncertain)  # it may have reached the game: callers look before retrying
        not_sent = RuntimeOps(SimpleNamespace(stopped=False)).drag((0, 0), (1, 1), duration_ms=100)
        self.assertEqual(not_sent.state, Sent.NOT_SENT)
        self.assertFalse(not_sent)

    def test_a_drag_reports_its_release(self):
        runtime = SimpleNamespace(stopped=False, swipe=lambda *a, **k: True)
        self.assertIs(RuntimeOps(runtime).drag((0, 0), (1, 1), duration_ms=100).released, True)
        runtime.swipe = lambda *a, **k: False
        self.assertIsNone(RuntimeOps(runtime).drag((0, 0), (1, 1), duration_ms=100).released)

    def test_a_stop_raises_before_anything_is_sent(self):
        runtime = FakeRuntime(stopped=True)
        with self.assertRaises(TaskStopped):
            RuntimeOps(runtime).click(1, 2)
        self.assertEqual(runtime.sent, [])

    def test_a_command_that_raises_still_makes_observations_stale(self):
        ops = RuntimeOps(FakeRuntime(click=RuntimeError("lost")))
        observation = ops.observe()
        with self.assertRaises(RuntimeError):
            ops.click(1, 2)
        self.assertFalse(ops.is_current(observation))

    def test_command_values(self):
        self.assertFalse(Command(Sent.NOT_SENT))
        self.assertTrue(Command(Sent.UNCERTAIN).uncertain)


class ValidityTest(unittest.TestCase):
    def test_an_input_through_one_component_makes_the_others_observations_stale(self):
        ops = RuntimeOps(FakeRuntime())
        catalog = CookingCatalogVision(ops)
        inventory = CookingInventoryVision(ops, SimpleNamespace())  # type: ignore[arg-type]
        seen = catalog.observe()
        self.assertTrue(ops.is_current(seen))
        self.assertTrue(inventory.toggle_mode(seen))  # 自由烹饪 toggle, through the inventory's L2
        self.assertFalse(ops.is_current(seen))
        self.assertTrue(ops.is_current(catalog.observe()))

    def test_not_sent_leaves_observations_current(self):
        ops = RuntimeOps(SimpleNamespace(stopped=False, capture=lambda: FRAME))
        seen = ops.observe()
        ops.drag((0, 0), (1, 1), duration_ms=100)
        ops.move(1, 1)
        self.assertTrue(ops.is_current(seen))

    def test_a_focus_change_makes_observations_stale(self):
        session = SimpleNamespace(generation=1)
        with patch.object(runtime_adapter, "active_session", return_value=session):
            ops = RuntimeOps(FakeRuntime())
            seen = ops.observe()
            session.generation = 2
            self.assertFalse(ops.is_current(seen))

    def test_unseen_work_and_foreign_observations_are_stale(self):
        ops = RuntimeOps(FakeRuntime())
        seen = ops.observe()
        ops.invalidate()
        self.assertFalse(ops.is_current(seen))
        self.assertFalse(ops.is_current(Observation(FRAME)))


if __name__ == "__main__":
    unittest.main()
