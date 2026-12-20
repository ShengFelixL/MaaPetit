"""L3 macros for the cooking screen's ingredient slots: put a chosen ingredient into a slot
through its list, and check what a slot shows.

Split out of ``cooking_stove`` (behaviour unchanged). These macros read the slot list and the
slots with the existing L2 detectors (``IngredientPicker`` and the stove's slot finder) and
return the units put in and, when that failed, why. They never click 开始烹饪: what they may use
of the cooking screen is ``StoveView``, which has no start; ``StoveMacros`` decides on cooking.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from maapetit.agent.cooking_vision import CookStartButton, SlotSafetyReport
from maapetit.agent.next.l2 import DetectionFailed, Observation
from maapetit.agent.next.l2.cooking_picker import IngredientPicker, SlotIcon
from maapetit.agent.next.l2.cooking_stove import MAX_BATCH
from maapetit.agent.task_control import TaskStopped

from .cooking_budget import Stack, read_stock, slot_share

MAX_PICKER_PAGES = 30
PLUS_RUNS = 3  # runs of "+" for one stack, each read once after it
PLUS_STALE_LOOKS = 2  # runs refused unsent (stale) before giving up on the stack
STOPPED = "任务已停止"


class StoveView(Protocol):
    """What the slot macros may use of the cooking screen (``CookingStoveVision``): looking,
    waiting and the log. It has no 开始烹饪."""

    @property
    def stopped(self) -> bool: ...

    def observe(self) -> Observation: ...

    def wait(self, seconds: float) -> None: ...

    def slots(self, observation: Observation, tier: str) -> SlotSafetyReport: ...

    def button(self, observation: Observation) -> CookStartButton | None: ...

    def log(self, text: str) -> None: ...


@dataclass(frozen=True)
class SlotChoice:
    """Put ``name`` into slot ``index`` (top to bottom); ``candidates`` are what the slot accepts.
    ``tabs`` gives the list tab (``INVENTORY_TABS`` index) each candidate sits under. ``keep``
    units of the ingredient, every star level and quality together, are to be left after cooking."""

    index: int
    name: str
    candidates: tuple[str, ...]
    tabs: tuple[tuple[str, int], ...] = ()
    keep: int = 0

    def tab(self, name: str) -> int:
        """The list tab holding ``name``; 0 (全部) when not known."""
        return next((tab for known, tab in self.tabs if known == name), 0)


@dataclass
class SlotPlan:
    """A chosen slot during one ``cook``: what the list showed and which stack fed it last."""

    choice: SlotChoice
    stock: int | None = None  # units it may use: within the quality and star range, less the reserve
    stack: tuple[int, int] | None = None  # (stars, rank) of the one stack that filled it last
    left: int = 0  # units that stack still holds after the rounds cooked from it
    shared: bool = False  # the ingredient is chosen for another slot too


@dataclass(frozen=True)
class SlotSeen:
    """A chosen slot on one picture: where it is and what its icon reads as."""

    index: int
    want: str
    center: tuple[int, int] | None  # None: the picture shows no slot at that place
    icon: SlotIcon | None

    @property
    def verdict(self) -> bool | None:
        """True: surely the chosen ingredient. False: surely another one, or no slot there. None:
        this picture cannot tell (the icon matches nothing well enough, or two too closely)."""
        if self.center is None or self.icon is None:
            return False
        if self.icon.sure:
            return self.icon.name == self.want
        return None

    def describe(self) -> str:
        """For the log: what the slot was taken for."""
        slot = f"第 {self.index + 1} 格指定「{self.want}」"
        if self.center is None or self.icon is None:
            return f"{slot}，画面上没有找到这一格"
        if self.icon.sure:
            return f"{slot}，认出的是「{self.icon.name}」"
        guesses = "、".join(f"「{name}」{score:.2f}" for name, score in self.icon.ranking[:2])
        return f"{slot}，认不准（最像{guesses}）"

    def record(self) -> dict[str, object]:
        """For the failure record: the slot, what was wanted and what each candidate scored."""
        found: dict[str, object] = {"slot": self.index + 1, "want": self.want, "center": self.center}
        if self.icon is not None:
            found.update(self.icon.record())
        return found


class SlotMacros:
    """L3 for the ingredient slots of the cooking screen. Holds only L2 visions: what it may use
    of the stove (``StoveView``) and the slot picker."""

    def __init__(self, stove: StoveView, picker: IngredientPicker):
        self._stove = stove
        self._picker = picker

    def _check_stop(self) -> None:
        if self._stove.stopped:
            raise TaskStopped(STOPPED)

    def _walk_picker(self, visit: Callable[[Observation], bool]) -> bool:
        """From the top of the picker list, page down and call ``visit`` on each page until it
        returns True (True) or the list ends (False). The first page turn waits for the list to
        hold still (it slides in, and redraws after a tab change)."""
        picker = self._picker
        observation = picker.settled(self._stove.observe())
        for _ in range(MAX_PICKER_PAGES):
            upper = picker.scroll(observation, upward=True)
            if upper is None or upper is observation:
                break
            observation = upper
        for _ in range(MAX_PICKER_PAGES):
            self._check_stop()
            if visit(observation):
                return True
            following = picker.scroll(self._stove.observe())
            if following is None:
                return False
            observation = following
        return False

    def prepare(self, plan: SlotPlan, want: int, max_rank: int = 3,
                need: tuple[int, int] | None = None, max_stars: int = 3, *,
                uses: int = 1, budget: dict[str, int] | None = None) -> tuple[int, str | None]:
        """Make the slot of ``plan`` hold ``want`` units of its chosen ingredient, from the cooking
        screen back to it. Returns (units in the slot, None) or (0, why not, user-facing).

        When the slot already shows the ingredient and the one stack it was filled from still
        holds a round, the game refills from that stack: nothing to do. Otherwise, as players do
        it, in the slot's list: read every stack of the ingredient with its count, take as usable
        the stacks within ``max_rank`` and ``max_stars`` less what the choice's ``keep`` leaves of
        all of them, refuse when ``need`` (units, portions) is more than that (the game would
        quietly mix in another ingredient and still show this one), take the game's choice out
        with its badge ``−``, then click the stacks with the fewest stars first and ``+`` up to
        ``want``, never past the usable units.

        ``uses`` is how many slots of the dish the ingredient is chosen for: a slot then takes at
        most its share of the usable units. ``budget`` holds the usable units read for each
        ingredient in this round: the first of its slots reads them, and the others go by that
        count, since a list that shows what is left drops once the first slot is filled."""
        try:
            return self._prepare(plan, want, max_rank, need, max_stars, uses=uses, budget=budget)
        except DetectionFailed as error:  # the picture kept going out of date: nothing old was clicked
            return 0, str(error)

    def _prepare(self, plan: SlotPlan, want: int, max_rank: int = 3,
                 need: tuple[int, int] | None = None, max_stars: int = 3, *,
                 uses: int = 1, budget: dict[str, int] | None = None) -> tuple[int, str | None]:
        """The steps of ``prepare``."""
        stove, picker = self._stove, self._picker
        choice = plan.choice
        observation = stove.observe()
        centers = self._slot_centers(observation)
        if choice.index >= len(centers):
            return 0, f"没有找到第 {choice.index + 1} 个食材槽"
        center = centers[choice.index]
        others = [c for i, c in enumerate(centers) if i != choice.index]
        held = picker.slot_icon(observation, center, choice.candidates)
        _, placed = self._read_placed(center)
        if placed is None:
            return 0, f"读不到第 {choice.index + 1} 个槽位的数量"
        if (plan.stack is not None and plan.left >= want and placed >= want
                and held.sure and held.name == choice.name):
            return want, None
        if placed > 0 and (not held.sure or held.name is None):
            return 0, f"认不出第 {choice.index + 1} 个槽位里现在的食材"
        index = choice.index

        def slot_center(seen: Observation) -> tuple[int, int] | None:
            found = self._slot_centers(seen)
            return found[index] if index < len(found) else None

        picker.click_found(observation, slot_center, delay=0.4)  # aimed again on a new picture when stale
        for _ in range(4):
            if picker.is_open(stove.observe()):
                break
            stove.wait(0.25)
        else:
            return 0, "点开食材槽后没有出现食材列表"
        problem, units = self._swap(plan, center, others, held.name if placed > 0 else None, want, max_rank, need,
                                    max_stars, uses=uses, budget=budget)
        if problem is not None:
            picker.diagnostic(f"指定食材：{problem}", stove.observe(),
                              {"slot": choice.index, "want": choice.name, "count": want, "held": held.name,
                               "stock": plan.stock})
        picker.back(stove.observe())
        for _ in range(4):
            stove.wait(0.3)
            back = stove.observe()
            if not picker.is_open(back) and stove.button(back) is not None:
                break
        else:
            return 0, problem or "没能从食材列表回到烹饪界面"
        return (0, problem) if problem is not None else (units, None)

    def seen(self, plan: SlotPlan, observation: Observation) -> SlotSeen:
        """What the plan's slot shows on ``observation`` (``SlotSeen``)."""
        centers = self._slot_centers(observation)
        index = plan.choice.index
        if index >= len(centers):
            return SlotSeen(index, plan.choice.name, None, None)
        icon = self._picker.slot_icon(observation, centers[index], plan.choice.candidates)
        return SlotSeen(index, plan.choice.name, centers[index], icon)

    def matches(self, plan: SlotPlan, observation: Observation | None = None) -> bool:
        """The cooking screen (``observation``, else a fresh picture) surely shows the chosen
        ingredient in the plan's slot."""
        return self.seen(plan, observation if observation is not None else self._stove.observe()).verdict is True

    def _slot_centers(self, observation: Observation) -> list[tuple[int, int]]:
        return sorted((slot.center for slot in self._stove.slots(observation, "gold").slots), key=lambda c: c[1])

    def _read_placed(self, center: tuple[int, int]) -> tuple[Observation, int | None]:
        """Units in the slot: its ``placed/portions`` text, and 0 for an empty slot (dark, no text)."""
        stove, picker = self._stove, self._picker
        for _ in range(2):
            observation = stove.observe()
            counts = picker.slot_counts(observation, center)
            if counts is not None:
                return observation, counts[0]
            if picker.slot_empty(observation, center):
                return observation, 0
            stove.wait(0.2)
        return observation, None

    def _swap(self, plan: SlotPlan, center: tuple[int, int], others: Sequence[tuple[int, int]], held: str | None,
              want: int, max_rank: int, need: tuple[int, int] | None,
              max_stars: int = 3, *, uses: int = 1, budget: dict[str, int] | None = None) -> tuple[str | None, int]:
        """In the slot's list: survey, refuse a short stock, take the game's choice out, fill.
        Each step works under the ingredient's own tab (shorter than 全部), and falls back to
        全部 when the tab does not show it."""
        choice, picker = plan.choice, self._picker
        shown: list[int | None] = [None]

        def show(tab: int) -> bool:
            if shown[0] == tab:
                return True
            if picker.show_tab(tab):
                shown[0] = tab
                return True
            return tab != 0 and show(0)

        tab = choice.tab(choice.name)
        if not show(tab):
            return "食材列表没能切换分类", 0
        stacks = self._survey(choice)
        if not stacks and shown[0] != 0 and show(0):
            stacks = self._survey(choice)
        tab = shown[0] if shown[0] is not None else 0
        if not stacks:
            return f"食材列表里没有找到「{choice.name}」", 0
        stock = read_stock(stacks, max_rank=max_rank, max_stars=max_stars, keep=choice.keep)
        scope = "品质范围" if max_stars >= 3 else "品质和星级范围"
        if stock.problem == "out_of_range":
            return f"「{choice.name}」只有超出{scope}的", 0
        if stock.problem == "unreadable":
            return f"读不清「{choice.name}」的库存数量", 0
        plan.stock = stock.usable
        if stock.problem == "reserve_unreadable":
            return f"读不清「{choice.name}」每一格的库存数量，无法核对要保留的 {choice.keep} 个", 0
        total, reserved = stock.total, stock.reserved
        if budget is not None:
            # The round's first read of this ingredient counts for all its slots (see ``prepare``).
            plan.stock = budget.setdefault(choice.name, plan.stock)
        if need is not None and plan.stock < need[0]:
            portions = f"{need[1]} 份" + (f"（需 {need[0]} 个）" if need[0] != need[1] else "")
            if reserved:
                return (f"「{choice.name}」共 {total} 个，要保留 {choice.keep} 个，只能用 {plan.stock} 个，"
                        f"不够还要做的 {portions}；指定食材时不做超出可用数量的份数"), 0
            return (f"「{choice.name}」在{scope}内只有 {plan.stock} 个，不够还要做的 {portions}；"
                    "指定食材时不做超出库存的份数"), 0
        if reserved and plan.stock <= 0:
            return f"「{choice.name}」共 {total} 个，要保留 {choice.keep} 个，没有可以用的了", 0
        share = slot_share(plan.stock, uses)
        if share <= 0:
            usable = f"只能用 {plan.stock} 个" if reserved else f"在{scope}内只有 {plan.stock} 个"
            slots = f"，{uses} 格都用它" if uses > 1 else ""
            return f"「{choice.name}」{usable}{slots}，不够做 1 份", 0
        if held is not None:
            if not show(choice.tab(held)):
                return "食材列表没能切换分类", 0
            problem = self._take_out(center, others, held, choice.candidates)
            if problem is not None and shown[0] != 0 and show(0):
                problem = self._take_out(center, others, held, choice.candidates)
            if problem is not None:
                return problem, 0
        if not show(tab):
            return "食材列表没能切换分类", 0
        units, used = self._fill(center, choice, min(want, share), stock.allowed)
        if not units:
            return f"没能把「{choice.name}」放进槽位", 0
        if len(used) == 1:
            plan.stack, plan.left = (used[0][0], used[0][1]), used[0][2] or 0
        else:
            plan.stack, plan.left = None, 0
        return None, units

    def _survey(self, choice: SlotChoice) -> list[Stack]:
        """Every stack of the chosen ingredient as (stars, rank, count), top to bottom. Its stacks
        sit together in the list, so the walk stops at the first page past them."""
        picker = self._picker
        stacks: list[Stack] = []

        def visit(observation: Observation) -> bool:
            found = [cell for cell in picker.cells(observation, {choice.name}, choice.candidates, counts=True)
                     if cell.name == choice.name]
            for cell in found:
                key = (cell.stars, cell.rank, cell.count)
                if key not in stacks:
                    stacks.append(key)
            return bool(stacks) and not found

        self._walk_picker(visit)
        return stacks

    def _take_out(self, center: tuple[int, int], others: Sequence[tuple[int, int]], held: str,
                  accepts: Sequence[str]) -> str | None:
        """Take every unit out of the active slot through the badges of ``held``'s stacks."""
        picker = self._picker
        problem: list[str] = []

        def visit(observation: Observation) -> bool:
            observation, placed = self._read_placed(center)
            if placed is None:
                problem.append("读不到槽位里的数量")
                return True
            if placed == 0:
                return True
            # The badge covers a corner of its stack's icon: name such a stack by a whole-icon match.
            mine = []
            for minus, stack in picker.badges(observation):
                guess = picker.slot_icon(observation, stack, accepts)
                if guess.name == held and guess.score >= 0.6 and guess.margin >= 0.04:
                    mine.append(minus)
            for minus in mine:
                # The cursor stays on the badge after a click and can hide it: keep clicking the
                # same point while the active slot's count goes down.
                for _ in range(MAX_BATCH + 1):
                    before = placed
                    others_before = [picker.slot_counts(observation, other) for other in others]
                    stale = picker.click(observation, minus).stale  # decided on the latest picture
                    observation, placed = self._read_placed(center)
                    if stale:
                        if placed is None:
                            problem.append("读不到槽位里的数量")
                            return True
                        continue  # nothing went out: decide again on the new picture
                    if placed is None:
                        problem.append("读不到槽位里的数量")
                        return True
                    if placed == 0:
                        return True
                    if placed < before:
                        continue
                    if any(old is not None and new is not None and new[0] < old[0] for old, new in
                           zip(others_before, (picker.slot_counts(observation, other) for other in others))):
                        problem.append(f"「{held}」也放在别的槽位里，减少的是别的槽位")
                        return True
                    break  # this stack holds none of the active slot's units
            return False

        self._walk_picker(visit)
        if problem:
            return problem[0]
        _, placed = self._read_placed(center)
        return None if placed == 0 else f"没能把「{held}」从槽位里拿出来"

    def _fill(self, center: tuple[int, int], choice: SlotChoice, count: int,
              stacks: Sequence[tuple[int, int, int | None]]) -> tuple[int, list[tuple[int, int, int | None]]]:
        """Click the stacks in order and ``+`` until the slot holds ``count``. Returns the units in
        the slot and the stacks that gave some."""
        picker = self._picker
        used: list[tuple[int, int, int | None]] = []
        for stack in stacks:
            _, placed = self._read_placed(center)
            if placed is not None and placed >= count:
                break
            if not stack[2]:
                continue

            def find(observation: Observation, stack: tuple[int, int, int | None] = stack) -> tuple[int, int] | None:
                same = [cell for cell in picker.cells(observation, {choice.name}, choice.candidates, counts=True)
                        if cell.name == choice.name and (cell.stars, cell.rank) == stack[:2]]
                # Two stacks can share stars and quality; their counts tell them apart.
                return min(same, key=lambda cell: cell.count != stack[2]).center if same else None

            def visit(observation: Observation, stack: tuple[int, int, int | None] = stack) -> bool:
                if find(observation) is not None:
                    _, held = self._read_placed(center)
                    if held is None or held >= count:
                        return True
                    before = held
                    picker.click_found(observation, find, delay=0.35)  # aimed again on a new picture when stale
                    fresh, held = self._read_placed(center)
                    bar = picker.popup(fresh)
                    # "+" in runs: as many as the slot still needs, read once after each run; a run
                    # that fell short is made up by the next (at most ``PLUS_RUNS``).
                    runs = looks = 0
                    while runs < PLUS_RUNS and looks <= PLUS_STALE_LOOKS:
                        if held is None or held >= count or bar is None:
                            break
                        if runs:
                            self._stove.log(f"选料连点「+」后槽位里是 {held} 个，要 {count} 个，补点第 {runs + 1} 轮。")
                        step = held
                        stale = picker.press(fresh, bar.plus, count - held).stale  # decided on the latest picture
                        fresh, held = self._read_placed(center)
                        if stale:
                            looks += 1
                            bar = picker.popup(fresh) or bar
                            continue  # nothing went out: decide again on the new picture
                        runs += 1
                        if held == step:
                            break  # this stack has no more
                    if held is not None and held > before:
                        used.append(stack)
                    return True
                return False

            self._walk_picker(visit)
        _, placed = self._read_placed(center)
        return placed or 0, used
