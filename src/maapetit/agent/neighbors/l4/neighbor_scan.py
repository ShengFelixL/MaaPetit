"""扫描友邻喜好: which gift preferences of the neighbors the player has found out, for the client to show.

Plan: see whose account it is → open 星湾 and there 资料 → from the first neighbor to the last, read
喜爱, 好感 and 反感. Nothing is changed in the game and nothing is guessed: what could not be told is
left out, so the client keeps what it knew about it. A neighbor whose page is not clear does not end
the scan. The last line names them, and those on the list whose page did not come up.

The result goes to ``cache/neighbor-scan.json`` (``task_report``).
"""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
import re
from typing import Any

from maapetit.agent.cooking.ingredients.l3.ingredient_list import MacroFailed
from maapetit.agent.layers.l4.task_report import TaskReport, run_task, scan_account
from maapetit.agent.neighbors.l3.neighbors import NeighborMacros, NeighborReading
from maapetit.agent.runtime_paths import cache_path

LABEL = "友邻喜好扫描"


def report_path() -> Path:
    return cache_path("neighbor-scan.json")


class NeighborReport(TaskReport):
    """What this scan reports: the ``account`` it belongs to and whether that is certain, and per neighbor
    (by the id of the handbook) and kind (``love``, ``like``, ``dislike``) whether each thing or tag was
    found out. ``settled`` says who moved in, as far as that is certain."""

    def __init__(self, session: str, path: Path | None = None):
        super().__init__(LABEL, session, path or report_path())
        self.account: str | None = None
        self._certain = True
        self._results: dict[str, Mapping[str, Mapping[str, bool]]] = {}
        self._settled: dict[str, bool] = {}

    def assume(self, text: str) -> None:
        """The game did not show whose it is: the client compares what was read with the account's record."""
        self._certain = False
        self.note(text)

    def found(self) -> dict[str, Any]:
        return {"account": self.account, "account_certain": self._certain, "results": self._results,
                "settled": self._settled}

    def read(self, reading: NeighborReading) -> None:
        if reading.id is not None:
            if reading.found:
                self._results[reading.id] = reading.found
            if reading.settled is not None:
                self._settled[reading.id] = reading.settled
        self.publish(_summary(reading), required=True)


def _summary(reading: NeighborReading) -> str:
    if not reading.clear:
        return f"{reading.name} · 资料没读清，没有记下"
    if reading.id is None:
        return f"{reading.name} · 程序的资料里还没有这位友邻，没有记下"
    known = [found for kind in reading.found.values() for found in kind.values()]
    text = f"{reading.name} · 已解锁 {sum(known)} 条，未解锁 {len(known) - sum(known)} 条"
    if reading.settled is False:
        text += "，还没入住"
    names = [f"「{name}」" for name in reading.odd if name]
    if names:
        text += f"，{'、'.join(names)}不在程序的资料里"
    # Not both together: a picture that was not told mostly is what leaves an entry open.
    unsure = max(reading.left_open, len(reading.odd) - len(names))
    return text + (f"，{unsure} 条没认准" if unsure else "")


def scan_neighbors(macros: NeighborMacros, report: NeighborReport) -> str:
    """Read every neighbor and return how that went. Raises ``MacroFailed``; what was read before stays
    reported."""
    report.account = scan_account(macros, report.assume)
    report.note("正在打开星湾")
    readings: list[NeighborReading] = []
    reading: NeighborReading | None = macros.first()
    while reading is not None:
        report.read(reading)
        readings.append(reading)
        reading = macros.next()
    unclear = [reading.name for reading in readings if not reading.clear]
    if len(unclear) == len(readings):
        raise MacroFailed("友邻的资料都没读清，请确认游戏使用简体中文，并保持资料页打开。")
    return f"读了 {len(readings) - len(unclear)} 位友邻。" + "".join(
        f"{what}：{'、'.join(names)}。" for what, names in (("没读清", unclear), ("没看到", macros.not_seen())) if names)


def neighbor_scan_task(macros: NeighborMacros, params: Mapping[str, Any]) -> bool:
    """The task ``maapetit.neighbor_scan`` (registered in ``neighbors.wiring``)."""
    session = str(params.get("session", ""))
    if not re.fullmatch(r"[a-f0-9]{32}", session):
        macros.log(f"{LABEL}未开始：缺少有效的会话编号。")
        return False
    report = NeighborReport(session)
    return run_task(macros, report, lambda: f"{LABEL}完成，{scan_neighbors(macros, report)}")


__all__ = ["MacroFailed", "NeighborReport", "neighbor_scan_task", "report_path", "scan_neighbors"]
