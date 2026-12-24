#!/usr/bin/env python3
from __future__ import annotations

import sys
import unittest
from pathlib import Path
from types import SimpleNamespace


APP_DIR = Path(__file__).resolve().parents[1] / "App"
sys.path.insert(0, str(APP_DIR))

from aata_desktop_logic import AATAWindowController  # noqa: E402


class FakeWindow:
    def __init__(self, x=100, y=80, width=1100, height=700):
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.minimized = False
        self.visible = True

    def move(self, x, y):
        self.x, self.y = x, y

    def resize(self, width, height):
        self.width, self.height = width, height

    def minimize(self):
        self.minimized = True

    def restore(self):
        self.minimized = False

    def show(self):
        self.visible = True


class WindowControllerTests(unittest.TestCase):
    def setUp(self):
        self.window = FakeWindow()
        self.screens = [
            SimpleNamespace(x=-1920, y=0, width=1920, height=1080),
            SimpleNamespace(x=0, y=0, width=1440, height=900),
        ]
        self.controller = AATAWindowController(self.window, lambda: self.screens)

    def test_drag_requires_start_and_clamps_to_desktop(self):
        self.controller.move(0.9, 0.9)
        self.assertEqual((self.window.x, self.window.y), (100, 80))
        self.controller.start_move(0.5, 0.5)
        self.controller.move(1.5, 1.5)
        self.assertEqual(self.window.x, 340)
        self.assertEqual(self.window.y, 380)

    def test_resize_respects_minimum_and_current_display(self):
        self.controller.start_resize(0.4)
        self.controller.resize(0.05)
        self.assertEqual((self.window.width, self.window.height), (720, 540))
        self.controller.start_resize(0.1)
        self.controller.resize(0.3)
        self.assertEqual((self.window.width, self.window.height), (1404, 872))

    def test_snap_and_cross_display_traversal(self):
        self.controller.snap_horizontal(-1)
        self.assertEqual((self.window.x, self.window.width), (0, 720))
        self.controller.snap_horizontal(-1)
        self.assertEqual((self.window.x, self.window.width), (-960, 960))
        self.controller.snap_horizontal(1)
        self.assertEqual((self.window.x, self.window.width), (0, 720))

    def test_minimize_restore_and_full_snap(self):
        self.controller.handle({"action": "minimize"})
        self.assertTrue(self.window.minimized)
        self.controller.handle({"action": "restore"})
        self.assertFalse(self.window.minimized)
        self.controller.handle({"action": "snap_up"})
        self.assertEqual((self.window.x, self.window.y, self.window.width, self.window.height), (0, 28, 1440, 872))
        self.controller.handle({"action": "snap_down"})
        self.assertEqual((self.window.x, self.window.y, self.window.width, self.window.height), (100, 80, 1100, 700))

    def test_mini_mode_is_compact_on_top_and_restores_geometry(self):
        compact = self.controller.set_mini_mode(True)
        self.assertTrue(self.controller.mini_mode)
        self.assertEqual((compact.width, compact.height), (380, 520))
        self.assertEqual((compact.x, compact.y), (1044, 44))
        self.assertTrue(self.window.on_top)
        restored = self.controller.set_mini_mode(False)
        self.assertFalse(self.controller.mini_mode)
        self.assertEqual((restored.x, restored.y, restored.width, restored.height), (100, 80, 1100, 700))
        self.assertFalse(self.window.on_top)


if __name__ == "__main__":
    unittest.main(verbosity=2)
