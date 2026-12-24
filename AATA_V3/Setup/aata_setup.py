"""The part of AATA's setup that is the same on Mac and Windows.

setup_mac.sh and setup_windows.ps1 look at the computer, show the summary, ask for the yes and
make sure there is a Python. They then hand over to this file, which installs only what was agreed
to, starts AATA and stops it again. Uses only Python's own library.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

WINDOWS = os.name == "nt"
SETUP_DIR = Path(__file__).resolve().parent
APP_DIR = SETUP_DIR.parent / "App"
RUNTIME_DIR = SETUP_DIR.parent / "Runtime"
REQUIREMENTS = APP_DIR / "requirements.txt"
VENV_DIR = APP_DIR / ".venv"
VENV_PYTHON = VENV_DIR / ("Scripts/python.exe" if WINDOWS else "bin/python")
STAMP = VENV_DIR / "aata-requirements.sha256"

# AATA's page always talks to 8000, so other ports are only useful to the tests.
BACKEND_PORT = int(os.getenv("AATA_SETUP_BACKEND_PORT") or 8000)
FRONTEND_PORT = int(os.getenv("AATA_SETUP_FRONTEND_PORT") or 5500)
HEALTH_URL = f"http://127.0.0.1:{BACKEND_PORT}/health"
PAGE_URL = f"http://127.0.0.1:{FRONTEND_PORT}/AATA.html"
OLLAMA_URL = (os.getenv("OLLAMA_URL") or "http://127.0.0.1:11434").rstrip("/")
OLLAMA_WAIT = float(os.getenv("AATA_SETUP_OLLAMA_WAIT") or 60)

MAC_OLLAMA_TEAM = "3MU9H2V9Y9"  # the Apple developer ID that signs Ollama.app
WINDOWS_OLLAMA_SIGNER = re.compile(r"(^|, )O=Ollama Inc\.(,|$)")  # same check as ollama.com/install.ps1
# Control+C should reach only this program, which then stops the others in order. They stay in this
# window, so closing it stops them too.
OWN_GROUP = {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if WINDOWS else {"start_new_session": True}
aata_started = False
AGAIN = "Double-click the Start AATA file again to continue."


class SetupError(Exception):
    """Something the person needs to read. The message is shown as it is."""


# Local addresses must never go through a school or company proxy.
LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Stopped(BaseException):
    """Control+C, or the window was closed."""


stop_requested = False


def request_stop(signum, frame) -> None:
    # Only a note. Raising from here could hit subprocess while it holds its internal lock, and the
    # clean-up would then wait forever.
    global stop_requested
    stop_requested = True


def pause(seconds: float) -> None:
    time.sleep(seconds)
    if stop_requested:
        raise Stopped


def say(text: str = "") -> None:
    print(text, flush=True)


def run(command: list, **options) -> int:
    process = subprocess.Popen([str(part) for part in command], **options)
    try:
        while process.poll() is None:
            pause(0.1)
        pause(0)
        return process.returncode
    except BaseException:
        stop_process(process)
        raise


def stop_ollama(process: subprocess.Popen | None) -> None:
    if WINDOWS and process is not None and process.poll() is None:
        try:  # lets Ollama close its model programs too, which a hard stop would leave behind
            process.send_signal(signal.CTRL_BREAK_EVENT)
            process.wait(timeout=6)
        except (OSError, subprocess.TimeoutExpired):
            pass
    stop_process(process)


def stop_process(process: subprocess.Popen | None) -> None:
    if process is None or process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=6)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()


# ---- Python packages ---------------------------------------------------------------------------

def requirements_hash() -> str:
    return hashlib.sha256(REQUIREMENTS.read_bytes().replace(b"\r\n", b"\n")).hexdigest()


def packages_ready(desktop: bool = False) -> bool:
    if not VENV_PYTHON.exists():
        return False
    # A folder prepared by an older start file has no stamp; the import check covers it.
    if STAMP.exists() and STAMP.read_text().strip() != requirements_hash():
        return False
    modules = "bs4, fastapi, pdfplumber, pydantic, pypdf, pypdfium2, requests, uvicorn"
    if sys.platform == "darwin":
        modules += ", Vision" + (", webview" if desktop else "")
    try:
        return subprocess.run([str(VENV_PYTHON), "-c", f"import {modules}"], capture_output=True, timeout=180).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


def install_packages(desktop: bool = False) -> None:
    works = False
    if VENV_PYTHON.exists():
        try:
            works = subprocess.run([str(VENV_PYTHON), "-m", "pip", "--version"], capture_output=True, timeout=120).returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            pass
    if not works:
        say("Preparing AATA's own Python folder...")
        # --clear replaces a half-made folder, or one that stopped working because it was moved.
        if run([sys.executable, "-m", "venv", "--clear", VENV_DIR]) != 0:
            raise SetupError("AATA could not prepare its Python folder. The reason is shown above.")
    say("Downloading and installing AATA's packages. This can take a few minutes...")
    if run([VENV_PYTHON, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "-r", REQUIREMENTS]) != 0:
        raise SetupError(
            "AATA's packages could not be installed. The reason is shown above.\n"
            "Most often the internet connection dropped, or a school network blocks pypi.org.\n" + AGAIN)
    STAMP.write_text(requirements_hash())
    if not packages_ready(desktop):
        raise SetupError("AATA's packages were installed but do not load. " + AGAIN)


# ---- Ollama ------------------------------------------------------------------------------------

def ollama_models() -> list[str] | None:
    """Names of the installed models, or None when Ollama is not answering."""
    try:
        with LOCAL.open(OLLAMA_URL + "/api/tags", timeout=4) as response:
            return [str(item.get("name")) for item in json.load(response).get("models") or []]
    except Exception:
        return None


def mac_app_folders() -> list[Path]:
    return [Path(os.getenv("AATA_SETUP_FAKE_ROOT") or "/") / "Applications", Path.home() / "Applications"]


def find_ollama() -> tuple[Path | None, Path | None]:
    """(the app to open, the ollama command). Either can be missing."""
    if WINDOWS:
        folder = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama"
        apps, commands = [folder / "ollama app.exe"], [folder / "ollama.exe"]
    else:
        apps = [folder / "Ollama.app" for folder in mac_app_folders()]
        root = Path(os.getenv("AATA_SETUP_FAKE_ROOT") or "/")
        commands = [app / "Contents/Resources/ollama" for app in apps]
        commands += [root / "usr/local/bin/ollama", root / "opt/homebrew/bin/ollama"]
    on_path = shutil.which("ollama")
    if on_path:
        commands.insert(0, Path(on_path))
    return next((a for a in apps if a.exists()), None), next((c for c in commands if c.exists()), None)


def download(url: str, name: str) -> Path:
    """Download over HTTPS with curl, which both systems include. Continues a stopped download."""
    folder = RUNTIME_DIR / "downloads"
    folder.mkdir(parents=True, exist_ok=True)
    # Short names from inside the folder: curl on Windows cannot open every non-English path.
    curl = "curl.exe" if WINDOWS else "curl"
    code = run([curl, "--fail", "--location", "--proto", "=https", "--retry", "3", "--connect-timeout", "20",
                "--continue-at", "-", "--progress-bar", "--output", name + ".part", url], cwd=folder)
    if code != 0:
        raise SetupError(f"The download from {urllib.parse.urlsplit(url).hostname} did not finish. The part already downloaded is kept.")
    os.replace(folder / (name + ".part"), folder / name)
    return folder / name


def ollama_release(url: str) -> str:
    """The version behind ollama.com's "latest" link, so a continued download never mixes two."""
    curl = "curl.exe" if WINDOWS else "curl"
    headers = subprocess.run([curl, "--silent", "--head", "--location", "--proto", "=https", "--max-time", "30", url],
                             capture_output=True, text=True, errors="replace").stdout
    found = re.search(r"^location:\s*\S+/releases/download/(v[0-9][\w.\-]*)/", headers, re.I | re.M)
    return found.group(1) if found else "latest"


def mac_signature_ok(app: Path) -> bool:
    rule = f'=anchor apple generic and certificate leaf[subject.OU] = "{MAC_OLLAMA_TEAM}"'
    signed = subprocess.run(["codesign", "--verify", "--deep", "--strict", "-R" + rule, str(app)], capture_output=True)
    approved = subprocess.run(["spctl", "--assess", "--type", "execute", str(app)], capture_output=True)
    return signed.returncode == 0 and approved.returncode == 0


def windows_signature_ok(installer: Path) -> bool:
    script = ("$s = Get-AuthenticodeSignature -LiteralPath $env:AATA_CHECK_FILE; "
              "Write-Output $s.Status; Write-Output $s.SignerCertificate.Subject")
    result = subprocess.run(["powershell.exe", "-NoProfile", "-Command", script], capture_output=True, text=True,
                            errors="replace", env={**os.environ, "AATA_CHECK_FILE": str(installer)})
    lines = result.stdout.splitlines() + ["", ""]
    return lines[0].strip() == "Valid" and bool(WINDOWS_OLLAMA_SIGNER.search(lines[1].strip()))


def install_ollama(url: str) -> None:
    say("Downloading Ollama from ollama.com...")
    suffix = ".exe" if WINDOWS else ".zip"
    package = RUNTIME_DIR / "downloads" / f"Ollama-{ollama_release(url)}{suffix}"
    if not package.exists():
        package = download(url, package.name)
    say("Checking that it really comes from Ollama's makers...")
    bad = SetupError("The Ollama download did not pass its signature check, so it was not installed.")
    if WINDOWS:
        if not windows_signature_ok(package):
            package.unlink()
            raise bad
        say("Installing Ollama. This can take a few minutes...")
        if run([package, "/SILENT", "/NORESTART", "/SUPPRESSMSGBOXES"]) != 0:
            raise SetupError("The Ollama installer did not finish.")
        package.unlink()
        return
    unpacked = RUNTIME_DIR / "downloads" / "ollama-unpacked"
    shutil.rmtree(unpacked, ignore_errors=True)
    app = unpacked / "Ollama.app"
    if run(["ditto", "-x", "-k", package, unpacked]) != 0 or not app.exists() or not mac_signature_ok(app):
        shutil.rmtree(unpacked, ignore_errors=True)
        package.unlink()
        raise bad
    target = next((f for f in mac_app_folders() if f.is_dir() and os.access(f, os.W_OK)), None)
    if target is None:
        target = mac_app_folders()[-1]
        target.mkdir(parents=True)
    say(f"Installing Ollama in {target}...")
    # Another disk means a slow copy that can fail halfway. Copy under another name first, so a
    # half-copied app never looks like an installed one.
    copy = target / ".Ollama-being-installed-by-AATA.app"
    shutil.rmtree(copy, ignore_errors=True)
    try:
        shutil.move(str(app), str(copy))
        os.rename(copy, target / "Ollama.app")
    except OSError:
        shutil.rmtree(copy, ignore_errors=True)
        raise
    shutil.rmtree(unpacked, ignore_errors=True)
    package.unlink()


def wait_for_ollama(seconds: float) -> bool:
    deadline = time.monotonic() + seconds
    while ollama_models() is None:
        if time.monotonic() > deadline:
            return False
        pause(0.5)
    return True


def ollama_environment() -> dict:
    # Make the ollama command use the same address AATA uses.
    return {**os.environ, "OLLAMA_HOST": urllib.parse.urlsplit(OLLAMA_URL).netloc}


def start_ollama() -> subprocess.Popen | None:
    """Start Ollama if it is not running. Returns a process only when we must stop it ourselves."""
    if ollama_models() is not None:
        return None
    if urllib.parse.urlsplit(OLLAMA_URL).hostname not in {"127.0.0.1", "localhost", "::1"}:
        return None
    app, command = find_ollama()
    if app is None and command is None:
        return None
    say("Starting Ollama...")
    if app is not None:
        if WINDOWS:
            subprocess.Popen([str(app)])
        else:
            subprocess.run(["open", "-g", "-a", str(app)], capture_output=True)
        if wait_for_ollama(OLLAMA_WAIT):
            return None
    if command is None:
        return None
    RUNTIME_DIR.mkdir(exist_ok=True)
    # NOPRUNE: otherwise a starting Ollama deletes model downloads that stopped over an hour ago.
    with open(RUNTIME_DIR / "ollama.log", "w") as log:
        process = subprocess.Popen([str(command), "serve"], env={**ollama_environment(), "OLLAMA_NOPRUNE": "1"},
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log, **OWN_GROUP)
    try:
        ready = wait_for_ollama(OLLAMA_WAIT)
    except BaseException:
        stop_ollama(process)
        raise
    if ready:
        return process
    stop_ollama(process)
    return None


def has_model(name: str, installed: list[str] | None) -> bool:
    wanted = name if ":" in name else name + ":latest"
    return wanted in (installed or [])


def pull_models(models: list[str]) -> None:
    _, command = find_ollama()
    for model in models:
        if has_model(model, ollama_models()):
            continue
        if command is None:
            say("Ollama's own command was not found, so the AI models could not be downloaded.")
            return
        say()
        say(f"Downloading {model}. You can stop with Control+C.")
        say("Start again within an hour and it continues. After that, Ollama may begin this model again.")
        for attempt in range(3):
            if run([command, "pull", model], env=ollama_environment()) == 0:
                break
            if attempt < 2:
                say("The download stopped. Trying again...")
                pause(float(os.getenv("AATA_SETUP_RETRY_WAIT") or 5))


# ---- Starting and stopping AATA ----------------------------------------------------------------

def port_busy(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as connection:
        connection.settimeout(1)
        return connection.connect_ex(("127.0.0.1", port)) == 0


def read_url(url: str, timeout: float = 8) -> str:
    try:
        with LOCAL.open(url, timeout=timeout) as response:
            return response.read(200_000).decode("utf-8", "replace")
    except Exception:
        return ""


def aata_running() -> bool:
    return "AATA V-8 Backend" in read_url(HEALTH_URL) and "AATA" in read_url(PAGE_URL)


def open_page() -> None:
    # A new address each time, because browsers may still hold the page from an older AATA.
    address = f"{PAGE_URL}?v={int(time.time())}"
    if WINDOWS:
        os.startfile(address)  # type: ignore[attr-defined]
    else:
        subprocess.run(["open", address], capture_output=True)


def check_ports() -> bool:
    """True when AATA is already running (its page is opened). Raises when another program is in the way."""
    busy = [port for port in (BACKEND_PORT, FRONTEND_PORT) if port_busy(port)]
    if not busy:
        return False
    if len(busy) == 2 and aata_running():
        say("AATA is already running, so its page was opened again.")
        say("To stop it, go to the other AATA window and press Control+C, or close that window.")
        open_page()
        return True
    names = " and ".join(str(port) for port in busy)
    raise SetupError(
        f"AATA cannot start because another program is using port {names} (a number AATA needs on this computer).\n"
        "AATA does not close other programs. What to do:\n"
        "  1. Close any other AATA window.\n"
        "  2. If that does not help, restart the computer.\n"
        "Then double-click the Start AATA file again.")


def ai_note(models: list[str], cannot_add: str = "") -> str:
    installed = ollama_models()
    fix = "To add the AI later, close AATA, double-click the Start AATA file and answer Y."
    if installed is None:
        app, command = find_ollama()
        if app or command:
            reason = "Ollama is not running"
            fix = "To start it, open the Ollama app." if app else "To try again, close AATA and start it again."
        else:
            reason = "Ollama is not installed"
            fix = cannot_add or fix
    else:
        missing = [name for name in models if not has_model(name, installed)]
        if not missing:
            return ""
        reason = "not downloaded yet: " + " and ".join(missing)
    whole = installed is None or not any(has_model(name, installed) for name in models)
    return (f"NOTE: {'the AI' if whole else 'part of the AI'} will not answer yet ({reason}).\n"
            "      Tasks, calendar, timers and memory work without it.\n"
            f"      {fix}")


def code_version() -> dict:
    return {path.name: path.stat().st_mtime_ns for path in APP_DIR.glob("*.py")}


def start_aata(options: argparse.Namespace) -> None:
    global aata_started
    if check_ports():
        return
    # --reload (App/start_aata) is for people changing the code: it shows the logs and restarts the
    # backend after an edit. Uvicorn's own reloader is not used: on Windows it cannot be stopped
    # cleanly from here.
    reload = options.reload
    backend = [str(VENV_PYTHON), "-m", "uvicorn", "AATA_Backend:app", "--host", "127.0.0.1", "--port", str(BACKEND_PORT)]
    backend += [] if reload else ["--log-level", "warning"]
    frontend = [str(VENV_PYTHON), str(SETUP_DIR / "serve_page.py"), str(FRONTEND_PORT)]
    quiet = {} if reload else {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}

    def start_backend() -> subprocess.Popen:
        return subprocess.Popen(backend, cwd=APP_DIR, stdin=subprocess.DEVNULL, **OWN_GROUP)

    say()
    say("Starting AATA...")
    processes: list[subprocess.Popen] = []
    try:
        version = code_version()
        processes.append(start_backend())
        processes.append(subprocess.Popen(frontend, cwd=APP_DIR, stdin=subprocess.DEVNULL, **quiet, **OWN_GROUP))
        deadline = time.monotonic() + 90
        while not aata_running():
            if any(process.poll() is not None for process in processes):
                raise SetupError("AATA could not start. Any reason it gave is shown above.")
            if time.monotonic() > deadline:
                raise SetupError("AATA did not become ready in 90 seconds. Close this window and try again.")
            pause(0.3)
        aata_started = True
        note = ai_note(options.models, options.cannot_add_ai)
        open_page()
        say()
        say(f"AATA is running: {PAGE_URL}")
        if note:
            say(note)
        say("Keep this window open while you use AATA.")
        say("To stop AATA, press Control+C in this window, or close it.")
        if WINDOWS:
            say('If Windows then asks "Terminate batch job (Y/N)?", type Y and press Enter.')
        while all(process.poll() is None for process in processes[0 if not reload else 1:]):
            pause(0.5)
            if reload and code_version() != version:
                version = code_version()
                say("A file changed, so the backend is starting again...")
                stop_process(processes[0])
                processes[0] = start_backend()
        raise SetupError("AATA stopped unexpectedly. Any reason it gave is shown above.")
    finally:
        for process in reversed(processes):
            stop_process(process)


def install_and_start(options: argparse.Namespace) -> int:
    ollama_process = None
    try:
        # Before the big downloads: the check in the start files needs a Python, so a new one skipped it.
        if not options.desktop and check_ports():
            return 0
        if options.install_packages:
            install_packages(options.desktop)
        if options.install_ollama:
            try:
                install_ollama(options.install_ollama)
            except (SetupError, OSError) as problem:
                say(f"Ollama was not installed. {problem}")
        ollama_process = start_ollama()
        if options.pull and ollama_models() is not None:
            pull_models(options.pull)
        if options.desktop:
            note = ai_note(options.models, options.cannot_add_ai)
            if note:
                say(note)
            say("Opening the AATA window...")
            return run([VENV_PYTHON, APP_DIR / "AATA_Desktop.py"])
        start_aata(options)
        return 0
    finally:
        stop_ollama(ollama_process)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("step", choices=["packages-ready", "check-ports", "go"])
    parser.add_argument("--install-packages", action="store_true")
    parser.add_argument("--install-ollama", metavar="URL")
    parser.add_argument("--pull", nargs="*", default=[])
    parser.add_argument("--models", nargs="*", default=[])
    parser.add_argument("--cannot-add-ai", default="", metavar="REASON")
    parser.add_argument("--reload", action="store_true")
    parser.add_argument("--desktop", action="store_true")
    options = parser.parse_args()

    for name in ("SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), request_stop)
    try:
        if options.step == "packages-ready":
            return 0 if packages_ready(options.desktop) else 1
        if options.step == "check-ports":
            return 10 if check_ports() else 0
        return install_and_start(options)
    except SetupError as problem:
        say()
        say(str(problem))
        return 1
    except OSError as problem:
        say()
        say(f"Setup stopped because of a problem with a file or program: {problem}")
        return 1
    except Stopped:
        say()
        say("AATA is stopped." if aata_started else "Stopped. Anything already downloaded is kept.")
        return 0


if __name__ == "__main__":
    sys.exit(main())
