"""Progress window beside the game: the stable text overlay plus a row of small pictures.

Read-only and click-through like ``progress_overlay``. Pictures are BGR crops (for example
the stacks a scan could not read) drawn under the text. Windows only; elsewhere ``show``
does nothing. If a picture cannot be drawn, the text still shows.
"""

from __future__ import annotations

from collections.abc import Callable, Generator, Sequence
from contextlib import closing, contextmanager
import sys
from typing import Any

import cv2
import numpy as np

from maapetit.agent.img_types import Frame

Show = Callable[..., None]
MAX_PICTURES = 6


def _thumbnails(images: Sequence[Frame], side: int) -> list[Frame]:
    """BGRA, top-down, ``side`` px squares; at most the last ``MAX_PICTURES``."""
    thumbs = []
    for image in list(images)[-MAX_PICTURES:]:
        if image is None or not getattr(image, "size", 0):
            continue
        small = cv2.resize(image, (side, side), interpolation=cv2.INTER_AREA)
        thumbs.append(np.ascontiguousarray(cv2.cvtColor(small, cv2.COLOR_BGR2BGRA)))
    return thumbs


def _picture_overlay_class() -> Any:
    import ctypes as win
    from ctypes import wintypes as t

    from maapetit.agent.recipe_hint_window import Overlay, api, g, get_rect, set_position, set_text, to_screen, u

    class BitmapInfo(win.Structure):
        _fields_ = [("size", t.DWORD), ("width", t.LONG), ("height", t.LONG), ("planes", t.WORD),
                    ("bit_count", t.WORD), ("compression", t.DWORD), ("image_size", t.DWORD),
                    ("x_ppm", t.LONG), ("y_ppm", t.LONG), ("used", t.DWORD), ("important", t.DWORD),
                    ("colors", t.DWORD * 3)]

    class Blend(win.Structure):
        _fields_ = [(key, win.c_ubyte) for key in ("operation", "flags", "opacity", "format")]

    set_bits = api(g, "SetDIBitsToDevice", win.c_int, t.HDC, win.c_int, win.c_int, t.DWORD, t.DWORD,
                   win.c_int, win.c_int, t.UINT, t.UINT, win.c_void_p, win.POINTER(BitmapInfo), t.UINT)

    class PictureOverlay(Overlay):
        """``recipe_hint_window.Overlay`` with pictures under the text."""

        def show(self, game, card: str, images: Sequence[Frame]) -> None:
            origin, area = t.POINT(), t.RECT()
            if not get_rect(game, win.byref(area)) or not to_screen(game, win.byref(origin)):
                self.hide()
                return
            width, height = area.right, area.bottom
            font_size = max(15, min(27, round(height * 0.023)))
            card_width = min(round(width * 0.31), 480)
            x = origin.x + round(width * 0.56)
            y = origin.y + round(height * 0.085)
            side = font_size * 3
            thumbs = _thumbnails(images, side)
            surface = (x, y, card_width, font_size, card, tuple(hash(thumb.tobytes()) for thumb in thumbs))
            if surface != self.surface:
                self._draw(x, y, card_width, font_size, card, thumbs, side)
                self.surface = surface
                set_text(self.hwnd, card)
            set_position(self.hwnd, t.HWND(-1), 0, 0, 0, 0, 0x0053)

        def _draw(self, x, y, width, font_size, text, thumbs, side):
            get_dc = api(u, "GetDC", t.HDC, t.HWND)
            release_dc = api(u, "ReleaseDC", win.c_int, t.HWND, t.HDC)
            delete_dc = api(g, "DeleteDC", t.BOOL, t.HDC)
            delete = api(g, "DeleteObject", t.BOOL, t.HGDIOBJ)
            select = api(g, "SelectObject", t.HGDIOBJ, t.HDC, t.HGDIOBJ)
            draw_text = api(u, "DrawTextW", win.c_int, t.HDC, t.LPCWSTR, win.c_int,
                            win.POINTER(t.RECT), t.UINT)
            screen = get_dc(None)
            canvas = api(g, "CreateCompatibleDC", t.HDC, t.HDC)(screen)
            font = api(g, "CreateFontW", t.HFONT, *([win.c_int] * 5), *([t.DWORD] * 8), t.LPCWSTR)(
                -font_size, 0, 0, 0, 500, 0, 0, 0, 1, 0, 0, 4, 0, "Microsoft YaHei UI")
            original_font = select(canvas, font)
            bitmap = brush = original_bitmap = None
            try:
                padding, gap = 14, 6
                layout = t.RECT(padding, padding, width - padding, 0)
                options = 0x0010 | 0x0800  # word wrap, literal ampersands
                draw_text(canvas, text, -1, win.byref(layout), options | 0x0400)
                text_bottom = layout.bottom
                per_row = max(1, (width - 2 * padding + gap) // (side + gap))
                rows = (len(thumbs) + per_row - 1) // per_row
                height = text_bottom + padding + (rows * (side + gap) if rows else 0)
                bitmap = api(g, "CreateCompatibleBitmap", t.HBITMAP, t.HDC, win.c_int, win.c_int)(
                    screen, width, height)
                original_bitmap = select(canvas, bitmap)
                brush = api(g, "CreateSolidBrush", t.HBRUSH, t.COLORREF)(0x2F2120)
                bounds = t.RECT(0, 0, width, height)
                api(u, "FillRect", win.c_int, t.HDC, win.POINTER(t.RECT), t.HBRUSH)(canvas, win.byref(bounds), brush)
                api(g, "SetBkMode", win.c_int, t.HDC, win.c_int)(canvas, 1)
                api(g, "SetTextColor", t.COLORREF, t.HDC, t.COLORREF)(canvas, 0xF5FAFF)
                layout = t.RECT(padding, padding, width - padding, text_bottom)
                draw_text(canvas, text, -1, win.byref(layout), options)
                for index, thumb in enumerate(thumbs):
                    try:
                        info = BitmapInfo(win.sizeof(BitmapInfo) - win.sizeof(t.DWORD * 3), side, -side, 1, 32, 0)
                        left = padding + (index % per_row) * (side + gap)
                        top = text_bottom + gap + (index // per_row) * (side + gap)
                        set_bits(canvas, left, top, side, side, 0, 0, 0, side,
                                 thumb.ctypes.data_as(win.c_void_p), win.byref(info), 0)
                    except (OSError, ValueError, TypeError):
                        continue  # the text matters more than any one picture
                update = api(u, "UpdateLayeredWindow", t.BOOL, t.HWND, t.HDC, win.POINTER(t.POINT),
                             win.POINTER(t.SIZE), t.HDC, win.POINTER(t.POINT), t.COLORREF,
                             win.POINTER(Blend), t.DWORD)
                if not update(self.hwnd, screen, win.byref(t.POINT(x, y)), win.byref(t.SIZE(width, height)),
                              canvas, win.byref(t.POINT()), 0, win.byref(Blend(0, 0, 220, 0)), 2):
                    raise RuntimeError("无法提交进度窗口画面。")
            finally:
                if original_bitmap:
                    select(canvas, original_bitmap)
                if original_font:
                    select(canvas, original_font)
                for handle in (brush, bitmap, font):
                    if handle:
                        delete(handle)
                delete_dc(canvas)
                release_dc(None, screen)

    return PictureOverlay


@contextmanager
def picture_overlay(runtime) -> Generator[Show, None, None]:
    """``show(text, images=())`` next to the game window while it has focus."""
    info = runtime.controller.info
    hwnd = info.get("hwnd") if isinstance(info, dict) else None
    if sys.platform != "win32" or not hwnd:
        yield lambda text, images=(): None
        return

    from maapetit.agent.recipe_hint_window import configure_dpi, game_is_foreground, restore_dpi, service_messages

    prev_dpi = configure_dpi()
    try:
        with closing(_picture_overlay_class()()) as overlay:
            def show(text: str, images: Sequence[Frame] = ()) -> None:
                service_messages()
                if game_is_foreground(hwnd):
                    overlay.show(hwnd, text, images)
                else:
                    overlay.hide()

            yield show
    finally:
        restore_dpi(prev_dpi)
