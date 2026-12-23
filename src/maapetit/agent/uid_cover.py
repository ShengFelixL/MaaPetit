"""Pictures of the game window from behind the app's own UID cover (Windows).

The cover (``uid_mask.rs``) is a separate window on top of the game. FramePool shows the game
window alone, but the fallbacks that copy the desktop (DXGI, ScreenDC) show the cover where the
UID is. PrintWindow draws the game window itself, so the UID can be read while the cover stays
on the screen.
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import sys

import numpy as np

from maapetit.agent.img_types import Frame

# The window class that `uid_mask.rs` registers.
COVER_CLASS = "MaaPetitUidMask"
_PW_CLIENTONLY = 0x1
_PW_RENDERFULLCONTENT = 0x2


class _BitmapHeader(ctypes.Structure):
    _fields_ = [
        ("size", wintypes.DWORD), ("width", wintypes.LONG), ("height", wintypes.LONG),
        ("planes", wintypes.WORD), ("bits", wintypes.WORD), ("compression", wintypes.DWORD),
        ("image_size", wintypes.DWORD), ("x_density", wintypes.LONG), ("y_density", wintypes.LONG),
        ("colours_used", wintypes.DWORD), ("colours_important", wintypes.DWORD),
    ]


def cover_shown() -> bool:
    """Whether the UID cover is on the screen now."""
    if sys.platform != "win32":
        return False
    from maapetit.agent.recipe_hint_window import api, u

    find = api(u, "FindWindowW", wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR)
    visible = api(u, "IsWindowVisible", wintypes.BOOL, wintypes.HWND)
    cover = find(COVER_CLASS, None)
    return bool(cover and visible(cover))


def window_picture(hwnd: int) -> Frame | None:
    """The window's client area as BGR, without the windows above it, or ``None``."""
    if sys.platform != "win32":
        return None
    from maapetit.agent.recipe_hint_window import api, configure_dpi, g, get_rect, restore_dpi, u

    get_dc = api(u, "GetDC", wintypes.HDC, wintypes.HWND)
    release_dc = api(u, "ReleaseDC", ctypes.c_int, wintypes.HWND, wintypes.HDC)
    create_dc = api(g, "CreateCompatibleDC", wintypes.HDC, wintypes.HDC)
    delete_dc = api(g, "DeleteDC", wintypes.BOOL, wintypes.HDC)
    create_bitmap = api(
        g, "CreateDIBSection", wintypes.HBITMAP, wintypes.HDC, ctypes.POINTER(_BitmapHeader),
        wintypes.UINT, ctypes.POINTER(ctypes.c_void_p), wintypes.HANDLE, wintypes.DWORD,
    )
    select = api(g, "SelectObject", wintypes.HGDIOBJ, wintypes.HDC, wintypes.HGDIOBJ)
    delete = api(g, "DeleteObject", wintypes.BOOL, wintypes.HGDIOBJ)
    print_window = api(u, "PrintWindow", wintypes.BOOL, wintypes.HWND, wintypes.HDC, wintypes.UINT)
    hung = api(u, "IsHungAppWindow", wintypes.BOOL, wintypes.HWND)

    previous_dpi = configure_dpi()
    screen = canvas = bitmap = None
    try:
        area = wintypes.RECT()
        # PrintWindow waits for the window, so leave one that does not answer alone.
        if hung(hwnd) or not get_rect(hwnd, ctypes.byref(area)):
            return None
        width, height = area.right, area.bottom
        if width <= 0 or height <= 0:
            return None
        screen = get_dc(None)
        canvas = create_dc(screen)
        # A negative height stores the rows from the top down.
        header = _BitmapHeader(ctypes.sizeof(_BitmapHeader), width, -height, 1, 32)
        pixels = ctypes.c_void_p()
        bitmap = create_bitmap(canvas, ctypes.byref(header), 0, ctypes.byref(pixels), None, 0)
        if not bitmap or not pixels.value:
            return None
        original = select(canvas, bitmap)
        drawn = print_window(hwnd, canvas, _PW_CLIENTONLY | _PW_RENDERFULLCONTENT)
        select(canvas, original)
        if not drawn:
            return None
        raw = ctypes.string_at(pixels.value, width * height * 4)
        return np.frombuffer(raw, dtype=np.uint8).reshape(height, width, 4)[:, :, :3].copy()
    finally:
        if bitmap:
            delete(bitmap)
        if canvas:
            delete_dc(canvas)
        if screen:
            release_dc(None, screen)
        restore_dpi(previous_dpi)
