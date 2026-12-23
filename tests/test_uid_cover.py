"""Reading the account while the app's own UID cover hides it in the picture."""
import re
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import numpy as np
import pytest

from maapetit.agent import stats_accounts, uid_cover
from maapetit.agent.action import glenn_food
from maapetit.agent.action.tree_chopping_orchard import Controller
from maapetit.agent.stats_accounts import compute_uid_ocr_roi, detect_account_key, uncovered_uid_frame

ROOT = Path(__file__).resolve().parents[1]
WINDOW = {"type": "win32", "hwnd": 42}
COVERED, GAME = 10, 200


class Reader:
    """Reads the made-up UID only where the picture shows the game's own pixels."""

    capture_vertical_scale = 1.0

    def __init__(self, frame, info=WINDOW, text="UID: 102337275"):
        self.controller = SimpleNamespace(info=info)
        self.frame, self.text = frame, text
        self.seen = []

    def capture(self):
        return self.frame

    def sleep(self, seconds):
        del seconds

    def ocr(self, *, roi, frame=None, **_):
        self.seen.append(frame)
        x, y, w, h = roi
        if (frame[y:y + h, x:x + w] == COVERED).any():
            return []
        return [SimpleNamespace(text=self.text, score=.99, box=(x, y, w, h))]


def covered(height=720, width=1280):
    return np.full((height, width, 3), COVERED, np.uint8)


def game(height=1080, width=1920):
    picture = np.full((height, width, 3), GAME, np.uint8)
    picture[-1, -1] = 255  # Not one flat colour, as an undrawn window would be.
    return picture


def behind(picture, shown=True):
    return patch.multiple(
        stats_accounts,
        cover_shown=MagicMock(return_value=shown),
        window_picture=MagicMock(return_value=picture),
    )


def test_the_cover_is_looked_up_by_the_class_the_client_registers():
    source = ROOT / "client/src-tauri/crates/maapetit-maa/src/commands/uid_mask.rs"
    assert re.findall(r'const CLASS: .*w!\("(\w+)"\)', source.read_text(encoding="utf-8")) == [uid_cover.COVER_CLASS]


@pytest.mark.parametrize(("frame", "picture"), [
    (covered(), game()),
    (covered(), game(720, 1280)),
    (covered(800), game(1200, 1920)),
    (covered(720, 1603), game(1440, 3206)),
])
def test_a_covered_uid_is_read_from_the_game_window(frame, picture, tmp_path):
    reader = Reader(frame)
    with behind(picture):
        assert detect_account_key(reader, frame, root=tmp_path) == "CN:102337275"
        stats_accounts.window_picture.assert_called_once_with(42)
    first, second = reader.seen
    x, y, w, h = compute_uid_ocr_roi(frame.shape)
    assert (second[y:y + h, x:x + w] >= GAME).all()
    second = second.copy()
    second[y:y + h, x:x + w] = COVERED
    # Only the UID strip changes, and the caller's own picture stays as it was.
    assert (second == COVERED).all() and (first == COVERED).all()


def test_a_readable_uid_needs_no_second_picture(tmp_path):
    reader = Reader(game(720, 1280))
    with behind(game()):
        assert detect_account_key(reader, root=tmp_path) == "CN:102337275"
        stats_accounts.window_picture.assert_not_called()
    assert len(reader.seen) == 1


@pytest.mark.parametrize(("picture", "shown", "info"), [
    (game(), False, WINDOW),  # Nothing covers the UID, it just cannot be read.
    (game(), True, {"type": "adb"}),
    (game(), True, None),
    (None, True, WINDOW),
    (np.zeros((1080, 1920, 3), np.uint8), True, WINDOW),  # The window was not drawn.
    (game(1080, 2560), True, WINDOW),  # The frame is only a part of this window.
])
def test_the_account_stays_unknown_without_a_usable_picture(picture, shown, info, tmp_path):
    reader = Reader(covered(), info)
    with behind(picture, shown):
        assert uncovered_uid_frame(reader, reader.frame) is None
        assert detect_account_key(reader, root=tmp_path) is None
    assert len(reader.seen) == 1


def test_the_orchard_checks_the_account_behind_the_cover():
    orchard = Controller.__new__(Controller)
    orchard.rt = Reader(covered())
    with behind(game()):
        assert orchard.read_uid(covered()) == "102337275"
        orchard.rt.text = "102337275"  # Still not enough without its label.
        assert orchard.read_uid(covered()) is None
    with behind(game(), shown=False):
        assert orchard.read_uid(covered()) is None


def test_the_food_shop_checks_the_account_behind_the_cover():
    reader = Reader(covered())
    shop = SimpleNamespace(runtime=reader, capture=reader.capture, ocr=reader.ocr)
    with behind(game()):
        assert glenn_food.shop_uid(shop) == "102337275"
    with behind(None), pytest.raises(glenn_food.Unreadable, match="UID"):
        glenn_food.shop_uid(shop)


@pytest.mark.skipif(sys.platform != "win32", reason="needs Windows windows")
def test_the_window_picture_leaves_out_the_window_on_top():
    from ctypes import c_int, windll, wintypes

    from maapetit.agent.recipe_hint_window import (
        api, configure_dpi, destroy, restore_dpi, service_messages, show_window, u,
    )

    create = api(
        u, "CreateWindowExW", wintypes.HWND, wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR,
        wintypes.DWORD, c_int, c_int, c_int, c_int, wintypes.HWND, wintypes.HMENU,
        wintypes.HINSTANCE, wintypes.LPVOID,
    )
    quiet = 0x08000000 | 0x00000080 | 0x00000008  # Never activated, no taskbar button, topmost.
    previous_dpi = configure_dpi()
    windows = []
    try:
        for style in (0x6, 0x4):  # SS_WHITERECT below, SS_BLACKRECT on top.
            windows.append(create(quiet, "STATIC", "", 0x80000000 | style, 0, 0, 64, 40, None, None, None, None))
            show_window(windows[-1], 4)
        for _ in range(3):  # Let both paint themselves and reach the desktop.
            service_messages()
            windll.dwmapi.DwmFlush()
        picture = uid_cover.window_picture(windows[0])
        assert picture is not None and picture.shape == (40, 64, 3)
        assert (picture == 255).all()
    finally:
        for window in windows:
            destroy(window)
        restore_dpi(previous_dpi)
    assert uid_cover.window_picture(windows[0]) is None
