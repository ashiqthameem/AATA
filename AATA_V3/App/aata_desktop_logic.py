from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, Iterable, Optional


@dataclass(frozen=True)
class ScreenBounds:
    x: int
    y: int
    width: int
    height: int

    @property
    def right(self) -> int:
        return self.x + self.width

    @property
    def bottom(self) -> int:
        return self.y + self.height


@dataclass(frozen=True)
class WindowGeometry:
    x: int
    y: int
    width: int
    height: int


def normalized_screens(raw_screens: Iterable[Any]) -> list[ScreenBounds]:
    screens = [
        ScreenBounds(
            int(getattr(item, "x", 0)),
            int(getattr(item, "y", 0)),
            max(1, int(getattr(item, "width", 1))),
            max(1, int(getattr(item, "height", 1))),
        )
        for item in raw_screens
    ]
    return sorted(screens or [ScreenBounds(0, 0, 1440, 900)], key=lambda item: (item.x, item.y))


class AATAWindowController:
    MIN_WIDTH = 720
    MIN_HEIGHT = 540
    MINI_WIDTH = 380
    MINI_HEIGHT = 520
    MOVE_GAIN_X = 3.05
    MOVE_GAIN_Y = 3.2
    TOP_INSET = 28

    def __init__(self, window: Any, screens_provider: Callable[[], Iterable[Any]]):
        self.window = window
        self.screens_provider = screens_provider
        self._move_origin: Optional[tuple[float, float, WindowGeometry, ScreenBounds]] = None
        self._resize_origin: Optional[tuple[float, WindowGeometry, ScreenBounds]] = None
        self._normal_geometry: Optional[WindowGeometry] = None
        self._mini_mode = False

    def geometry(self) -> WindowGeometry:
        return WindowGeometry(
            int(getattr(self.window, "x", 0)),
            int(getattr(self.window, "y", 0)),
            max(1, int(getattr(self.window, "width", 1200))),
            max(1, int(getattr(self.window, "height", 780))),
        )

    def handle(self, event: dict[str, Any]) -> str:
        action = str(event.get("action") or "")
        if action == "move_start":
            self.start_move(float(event.get("x", 0.5)), float(event.get("y", 0.5)))
        elif action == "move":
            self.move(float(event.get("x", 0.5)), float(event.get("y", 0.5)))
        elif action == "move_end":
            self._move_origin = None
        elif action == "resize_start":
            self.start_resize(float(event.get("distance", 0.2)))
        elif action == "resize":
            self.resize(float(event.get("distance", 0.2)))
        elif action == "resize_end":
            self._resize_origin = None
        elif action == "snap_left":
            self.snap_horizontal(-1)
        elif action == "snap_right":
            self.snap_horizontal(1)
        elif action == "snap_up":
            self.snap_full()
        elif action == "snap_down":
            self.restore_geometry()
        elif action == "minimize":
            self._remember_normal_geometry()
            self.window.minimize()
        elif action == "restore":
            self.window.restore()
            self.window.show()
        else:
            return "ignored"
        return action

    def start_move(self, x: float, y: float) -> None:
        geometry = self.geometry()
        self._normal_geometry = geometry
        self._move_origin = (x, y, geometry, self._screen_for_geometry(geometry))

    def move(self, x: float, y: float) -> None:
        if not self._move_origin:
            return
        start_x, start_y, geometry, screen = self._move_origin
        target = WindowGeometry(
            round(geometry.x + (x - start_x) * screen.width * self.MOVE_GAIN_X),
            round(geometry.y + (y - start_y) * screen.height * self.MOVE_GAIN_Y),
            geometry.width,
            geometry.height,
        )
        target = self._clamp_to_desktop(target)
        self.window.move(target.x, target.y)

    def start_resize(self, distance: float) -> None:
        geometry = self.geometry()
        self._normal_geometry = geometry
        self._resize_origin = (max(0.04, distance), geometry, self._screen_for_geometry(geometry))

    def resize(self, distance: float) -> None:
        if not self._resize_origin:
            return
        start_distance, geometry, screen = self._resize_origin
        scale = min(1.95, max(0.55, (distance / start_distance) ** 1.2))
        max_width = max(self.MIN_WIDTH, screen.width)
        max_height = max(self.MIN_HEIGHT, screen.height - self.TOP_INSET)
        width = min(max_width, max(self.MIN_WIDTH, round(geometry.width * scale)))
        height = min(max_height, max(self.MIN_HEIGHT, round(geometry.height * scale)))
        center_x = geometry.x + geometry.width / 2
        center_y = geometry.y + geometry.height / 2
        target = self._clamp_to_desktop(WindowGeometry(
            round(center_x - width / 2),
            round(center_y - height / 2),
            width,
            height,
        ))
        self.window.resize(target.width, target.height)
        self.window.move(target.x, target.y)

    def snap_horizontal(self, direction: int) -> None:
        geometry = self.geometry()
        self._remember_normal_geometry()
        screens = normalized_screens(self.screens_provider())
        current = self._screen_for_geometry(geometry, screens)
        index = screens.index(current)
        half_width = max(self.MIN_WIDTH, current.width // 2)
        is_left = abs(geometry.x - current.x) <= 24 and abs(geometry.width - half_width) <= 48
        is_right = abs(geometry.x - (current.right - half_width)) <= 24 and abs(geometry.width - half_width) <= 48

        target = current
        side = "left" if direction < 0 else "right"
        if direction < 0 and is_left and index > 0:
            target = screens[index - 1]
            side = "right"
        elif direction > 0 and is_right and index < len(screens) - 1:
            target = screens[index + 1]
            side = "left"

        width = max(self.MIN_WIDTH, target.width // 2)
        width = min(width, target.width)
        height = max(self.MIN_HEIGHT, target.height - self.TOP_INSET)
        x = target.x if side == "left" else target.right - width
        y = target.y + self.TOP_INSET
        self.window.resize(width, height)
        self.window.move(x, y)

    def snap_full(self) -> None:
        geometry = self.geometry()
        self._remember_normal_geometry()
        screen = self._screen_for_geometry(geometry)
        self.window.resize(screen.width, max(self.MIN_HEIGHT, screen.height - self.TOP_INSET))
        self.window.move(screen.x, screen.y + self.TOP_INSET)

    def restore_geometry(self) -> None:
        self.window.restore()
        geometry = self._normal_geometry
        if not geometry:
            screen = normalized_screens(self.screens_provider())[0]
            width = min(1240, screen.width)
            height = min(820, screen.height - self.TOP_INSET)
            geometry = WindowGeometry(
                screen.x + max(0, (screen.width - width) // 2),
                screen.y + max(self.TOP_INSET, (screen.height - height) // 2),
                width,
                height,
            )
        geometry = self._clamp_to_desktop(geometry)
        self.window.resize(geometry.width, geometry.height)
        self.window.move(geometry.x, geometry.y)
        self.window.show()

    @property
    def mini_mode(self) -> bool:
        return self._mini_mode

    def set_mini_mode(self, enabled: bool) -> WindowGeometry:
        enabled = bool(enabled)
        if enabled == self._mini_mode:
            return self.geometry()
        if enabled:
            self._normal_geometry = self.geometry()
            screen = self._screen_for_geometry(self._normal_geometry)
            width = min(self.MINI_WIDTH, screen.width)
            height = min(self.MINI_HEIGHT, max(1, screen.height - self.TOP_INSET))
            target = WindowGeometry(
                screen.right - width - 16,
                screen.y + self.TOP_INSET + 16,
                width,
                height,
            )
            self.window.resize(target.width, target.height)
            self.window.move(target.x, target.y)
            self.window.show()
            self._mini_mode = True
        else:
            self._mini_mode = False
            self.restore_geometry()
        try:
            self.window.on_top = enabled
        except Exception:
            pass
        return self.geometry()

    def _remember_normal_geometry(self) -> None:
        geometry = self.geometry()
        screen = self._screen_for_geometry(geometry)
        looks_snapped = geometry.width >= screen.width - 40 or abs(geometry.width - max(self.MIN_WIDTH, screen.width // 2)) <= 48
        if not looks_snapped:
            self._normal_geometry = geometry

    def _screen_for_geometry(self, geometry: WindowGeometry, screens: Optional[list[ScreenBounds]] = None) -> ScreenBounds:
        candidates = screens or normalized_screens(self.screens_provider())
        center_x = geometry.x + geometry.width / 2
        center_y = geometry.y + geometry.height / 2
        containing = [item for item in candidates if item.x <= center_x < item.right and item.y <= center_y < item.bottom]
        if containing:
            return containing[0]
        return min(candidates, key=lambda item: abs(center_x - (item.x + item.width / 2)) + abs(center_y - (item.y + item.height / 2)))

    def _clamp_to_desktop(self, geometry: WindowGeometry) -> WindowGeometry:
        screens = normalized_screens(self.screens_provider())
        left = min(item.x for item in screens)
        top = min(item.y for item in screens) + self.TOP_INSET
        right = max(item.right for item in screens)
        bottom = max(item.bottom for item in screens)
        width = min(max(self.MIN_WIDTH, geometry.width), max(item.width for item in screens))
        height = min(max(self.MIN_HEIGHT, geometry.height), max(item.height for item in screens) - self.TOP_INSET)
        x = min(max(left, geometry.x), max(left, right - width))
        y = min(max(top, geometry.y), max(top, bottom - height))
        return WindowGeometry(round(x), round(y), round(width), round(height))
