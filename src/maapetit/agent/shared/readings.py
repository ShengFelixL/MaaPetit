"""Combining independent looks at one field of one object, after the caller established its identity."""

from collections.abc import Iterable


def agreed[T](readings: Iterable[T | None]) -> T | None:
    """A missing reading says nothing. Two different known values cannot be settled by repetition.

    The caller decides what counts as missing (a covered star, an unread number, etc.).
    Zero and False can be valid answers. Never combine different slots or different accounts.
    """
    found = None
    for reading in readings:
        if reading is None:
            continue
        if found is not None and reading != found:
            return None
        found = reading
    return found
