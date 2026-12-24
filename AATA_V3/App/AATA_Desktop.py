from __future__ import annotations

import atexit
import json
import os
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any, Optional

from aata_desktop_logic import AATAWindowController


APP_DIR = Path(__file__).resolve().parent
FRONTEND_URL = "http://127.0.0.1:5500/AATA.html"
HEALTH_URL = "http://127.0.0.1:8000/health"
RUNTIME_DIR = Path(tempfile.gettempdir()) / "aata-desktop"
RUNTIME_DIR.mkdir(parents=True, exist_ok=True)


def http_ready(url: str, timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen(url, timeout=timeout) as response:
            return 200 <= int(response.status) < 400
    except Exception:
        return False


def port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(0.3)
        return connection.connect_ex(("127.0.0.1", port)) == 0


class ManagedServices:
    def __init__(self):
        self.backend: Optional[subprocess.Popen] = None
        self.frontend: Optional[subprocess.Popen] = None
        self._logs: list[Any] = []

    @property
    def owns_services(self) -> bool:
        return self.backend is not None or self.frontend is not None

    def start(self) -> None:
        if http_ready(HEALTH_URL) and http_ready(FRONTEND_URL):
            return
        if port_in_use(8000) or port_in_use(5500):
            raise RuntimeError("AATA ports are occupied by an incomplete or unrelated service. Stop that process and try again.")

        environment = os.environ.copy()
        backend_log = open(RUNTIME_DIR / "backend.log", "a", encoding="utf-8")
        frontend_log = open(RUNTIME_DIR / "frontend.log", "a", encoding="utf-8")
        self._logs.extend([backend_log, frontend_log])
        self.backend = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "AATA_Backend:app", "--host", "127.0.0.1", "--port", "8000"],
            cwd=APP_DIR,
            env=environment,
            stdout=backend_log,
            stderr=subprocess.STDOUT,
        )
        self.frontend = subprocess.Popen(
            [sys.executable, str(APP_DIR.parent / "Setup" / "serve_page.py"), "5500"],
            cwd=APP_DIR,
            env=environment,
            stdout=frontend_log,
            stderr=subprocess.STDOUT,
        )

        deadline = time.monotonic() + 18
        while time.monotonic() < deadline:
            if self.backend.poll() is not None or self.frontend.poll() is not None:
                self.stop()
                raise RuntimeError(f"AATA services exited during startup. See {RUNTIME_DIR}.")
            if http_ready(HEALTH_URL) and http_ready(FRONTEND_URL):
                return
            time.sleep(0.25)
        self.stop()
        raise RuntimeError(f"AATA services did not become ready. See {RUNTIME_DIR}.")

    def stop(self) -> None:
        for process in (self.frontend, self.backend):
            if process and process.poll() is None:
                process.terminate()
        for process in (self.frontend, self.backend):
            if not process:
                continue
            try:
                process.wait(timeout=4)
            except subprocess.TimeoutExpired:
                process.kill()
        self.frontend = None
        self.backend = None
        for log in self._logs:
            try:
                log.close()
            except Exception:
                pass
        self._logs.clear()


class DesktopAPI:
    def __init__(self):
        self.window = None
        # The window controller used to be reached through GestureController, which owned
        # it. Gesture control is gone; mini mode still needs it, so DesktopAPI holds it directly.
        self.window_controller: Optional[AATAWindowController] = None

    def bind(self, window, window_controller: AATAWindowController) -> None:
        self.window = window
        self.window_controller = window_controller

    def desktop_status(self) -> dict[str, Any]:
        mini_mode = bool(self.window_controller and self.window_controller.mini_mode)
        return {"desktop": True, "mini_mode": mini_mode}

    def set_mini_mode(self, enabled: bool) -> dict[str, Any]:
        if not self.window_controller:
            return {"mini_mode": False, "error": "WINDOW_CONTROLLER_UNAVAILABLE"}
        geometry = self.window_controller.set_mini_mode(bool(enabled))
        return {"mini_mode": self.window_controller.mini_mode, "geometry": {"x": geometry.x, "y": geometry.y, "width": geometry.width, "height": geometry.height}}

    def desktop_notify(self, title: str, message: str) -> dict[str, Any]:
        clean_title = str(title or "AATA")[:80]
        clean_message = str(message or "")[:260]
        script = f"display notification {json.dumps(clean_message)} with title {json.dumps(clean_title)}"
        try:
            completed = subprocess.run(["osascript", "-e", script], check=False, capture_output=True, text=True, timeout=3)
            return {"delivered": completed.returncode == 0}
        except Exception as exc:
            return {"delivered": False, "error": str(exc)}

    def _push_event(self, name: str, detail: dict[str, Any]) -> None:
        if not self.window:
            return
        payload = json.dumps(detail, separators=(",", ":")).replace("</", "<\\/")
        script = "window.dispatchEvent(new CustomEvent(%s,{detail:%s}));" % (json.dumps(name), payload)
        try:
            self.window.run_js(script)
        except Exception:
            pass


def run() -> int:
    try:
        import webview  # type: ignore
    except Exception as exc:
        print(f"AATA Desktop requires pywebview: {exc}", file=sys.stderr)
        return 2

    services = ManagedServices()
    try:
        services.start()
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 3
    atexit.register(services.stop)

    api = DesktopAPI()
    webview.settings["ALLOW_DOWNLOADS"] = True
    webview.settings["OPEN_EXTERNAL_LINKS_IN_BROWSER"] = True
    window = webview.create_window(
        "AATA",
        FRONTEND_URL,
        js_api=api,
        width=1320,
        height=840,
        min_size=(360, 460),
        resizable=True,
        frameless=False,
        background_color="#181410",
        text_select=True,
        zoomable=False,
    )
    window_controller = AATAWindowController(window, lambda: webview.screens)
    api.bind(window, window_controller)

    def on_loaded():
        window.run_js("document.body.dataset.aataDesktop='true';window.dispatchEvent(new CustomEvent('aata:desktop-ready'));" )

    def on_closed():
        services.stop()

    window.events.loaded += on_loaded
    window.events.closed += on_closed
    try:
        webview.start(
            gui="cocoa",
            debug=False,
            private_mode=False,
            storage_path=str(APP_DIR / ".desktop-state"),
        )
    finally:
        services.stop()
    return 0


if __name__ == "__main__":
    sys.exit(run())
