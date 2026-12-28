"""Registers ``maapetit.next.bag_scan``."""

from __future__ import annotations

from maa.custom_action import CustomAction

from maapetit.agent.backpack.l3.backpack import BagMacros
from maapetit.agent.backpack.l4.backpack_scan import bag_scan_task
from maapetit.agent.client_config import parse_custom_param
from maapetit.agent.layers.l1 import runtime_adapter
from maapetit.agent.registration import agent_action
from maapetit.agent.shared.item_lists import bag_goods, living_items
from maapetit.agent.shared.l2.backpack_panel import BagVision


def assemble(context) -> BagMacros:
    return BagMacros(BagVision(runtime_adapter.runtime_ops(context)), {**bag_goods(), **living_items()})


@agent_action("maapetit.next.bag_scan")
class BagScanAction(CustomAction):
    def run(self, context, argv):
        params = parse_custom_param(argv.custom_action_param, "背包扫描参数")
        return bag_scan_task(assemble(context), params)
