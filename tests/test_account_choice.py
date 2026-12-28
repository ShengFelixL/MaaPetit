"""Which account the cooking record and the backpack are opened for, and which one is certain: null where
several are known and none is active.

``maapetit-account/src/account_rules.rs`` decides the same for the client, and its tests read the same cases.
Where the two differ, a scan stores what it read for another account than the page shows.
"""

import json
from pathlib import Path

import pytest

from maapetit.agent.cooking.record import certain_account_key, default_account_key

CASES = json.loads((Path(__file__).parent / "fixtures/account_choice.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("case", CASES, ids=[case["about"] for case in CASES])
def test_the_agent_chooses_the_account_the_client_does(case, tmp_path):
    config = tmp_path / "config"
    config.mkdir()
    for name in case["files"]:
        path = config / f"{name}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("{}", encoding="utf-8")
    if "current_uid" in case:
        state = json.dumps({"current_uid": case["current_uid"]})
        (config / "account_state.json").write_text(state, encoding="utf-8")
    assert (default_account_key(tmp_path), certain_account_key(tmp_path)) == (case["opened"], case["certain"])
