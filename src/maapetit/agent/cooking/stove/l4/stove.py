"""The stove as a run uses it, whatever brought the dish there: the player, who selected it himself (``selected``), or a plan
(``cooker``). Every cook goes through here and has the same listener, so what the game says on the way is heard in one place, whoever
asked for the dish.

Targets are portions (份): each round is set to at most 5 on the batch bar and the last
round to what is left, so 12 portions cook as 5 + 5 + 2.

Without a target and with 今日熟练度已满时停止 on, a dish is cooked to fill the day's proficiency:
5 portions, then 1 a round until the game says it is full (``fills_day``). A portion that turns
out 奇怪的料理 or a 奇迹盛宴 does not count toward the day, so 5 may not be enough.
"""

from __future__ import annotations

from collections.abc import Callable, Sequence

from maapetit.agent.cooking.dish.l4.account import Account, Spending
from maapetit.agent.cooking.stock.units import Used
from maapetit.agent.cooking.stove.l3.cook import CookListener, CookOrder, CookRules, CookRun
from maapetit.agent.cooking.stove.l3.stove import StoveMacros
from maapetit.agent.cooking.text import CookingText

PERFECT = 4  # proficiency 完美: nothing left to raise


def fills_day(rules: CookRules, limited: bool, proficiency: int | None = None) -> bool:
    """Whether a dish is cooked only until 今日熟练度 is full: it stops there and has no other limit
    (``limited``). Not one the record puts at 完美, which gains nothing more and is cooked for the
    dish itself, nor with the batch left as the game shows it."""
    return rules.stop_when_daily_full and rules.auto_max and not limited and proficiency != PERFECT


def made_text(run: CookRun, target: int, rounds: int = 0, t: CookingText = CookingText()) -> str:
    """How far a dish is: of ``target`` portions or, without them, of ``rounds`` rounds (0: no limit)."""
    if target:
        return t("已做 {n}/{target} 份（{rounds} 轮）", n=run.portions, target=target, rounds=run.rounds)
    return t("已完成 {n}/{target} 轮" if rounds else "已完成 {n} 轮", n=run.rounds, target=rounds)


class RoundSpending(Spending):
    """``Spending`` for the rounds of a cook, which the stove tells of by the run so far."""

    _noted = 0  # uses of the run taken off so far

    def round_done(self, run: CookRun) -> None:
        """Take off what the round just cooked used. What the slot lists showed before it goes in first."""
        if not self._noted and run.rounds == 1 and run.surveys:
            self._account.update_stock(run.surveys, self._log)
        fresh = run.used[self._noted:]
        self._noted = len(run.used)
        self.take(fresh)

    def cook_done(self, run: CookRun) -> None:
        """A cook that made no round may have read the lists all the same."""
        if not run.rounds and run.surveys:
            self._account.update_stock(run.surveys, self._log)


class Stove:
    """The stove for one run: the ``rules`` of all its cooks, whose ``account`` they are for, and the player's language. A cook goes
    with what is known of the stock (``Account.stock``), which it counts on and keeps in step."""

    def __init__(self, macros: StoveMacros, account: Account, rules: CookRules, text: CookingText = CookingText()):
        self.macros, self.task = macros, macros.task
        self.account = account
        self.rules = rules
        self.text = text

    def _listener(self, stage: Callable[[str], None] | None, progress: Callable[[CookRun], None],
                  uncounted: Callable[[Sequence[Used]], None]) -> CookListener:
        """Who hears it: a line for each thing that the stove tells."""
        return CookListener(progress=progress, uncounted=uncounted, stage=stage, text=self.text)

    def cook(self, order: CookOrder, progress: Callable[[CookRun], None],
             stage: Callable[[str], None] | None = None) -> CookRun:
        """``progress`` is told after each round, and ``stage`` what is being done in between."""
        def round_done(run: CookRun) -> None:
            spending.round_done(run)
            progress(run)

        with RoundSpending(self.account, self.task.log, "这道菜") as spending:
            run = self.macros.cook(order, self.rules, stock=self.account.stock,
                                   listener=self._listener(stage, round_done, spending.may_have_used))
            spending.cook_done(run)
        return run
