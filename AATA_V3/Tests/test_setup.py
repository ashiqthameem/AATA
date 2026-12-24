"""Runs the real Mac start file in a pretend computer: its own home folder, programs and Ollama.

Nothing here downloads, installs or touches the real computer: every tool the setup calls (curl, df,
open, ollama, ...) is a small stand-in placed first in PATH, and all ports are spare ones.
Windows cannot be run here, so its files get text checks only.
"""
import hashlib
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tarfile
import tempfile
import textwrap
import threading
import time
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

REPO = Path(__file__).resolve().parents[2]
SETUP = REPO / "AATA_V3" / "Setup"
SAGE, VERA = "gemma2:2b", "llama3.1:8b"

# A Python that is real for the setup script but pretends for everything slow or online.
FAKE_PYTHON = r"""#!/bin/sh
here=$(dirname "$0")
case "$1 $2" in
  "-m venv") mkdir -p "$4/bin"; rm -f "$4/bin/python"; cp "$0" "$4/bin/python"; touch "$4/pyvenv.cfg"; echo "venv" >> "$STATE/log"; exit 0 ;;
  "-m pip")
    [ "$3" = install ] || exit 0
    echo "pip install" >> "$STATE/log"
    [ -e "$STATE/pip-waits" ] && sleep 5
    [ -e "$STATE/pip-fails" ] && { echo "pip: no connection"; exit 1; }
    touch "$here/../packages"; exit 0 ;;
  "-m uvicorn") echo uvicorn >> "$STATE/log"; exec "$REAL_PYTHON" "$STATE/server.py" "$7" '{"name": "AATA V-8 Backend"}' ;;
esac
case "$1" in */serve_page.py) exec "$REAL_PYTHON" "$STATE/server.py" "$2" AATA ;; esac
case "$2" in */python_ok.py) [ -e "$here/too-old" ] && { echo 3.11.4; exit 1; } ;; esac
[ "$1" = "-c" ] && { [ -e "$here/../packages" ]; exit $?; }
export PYTHONEXECUTABLE="$0" PYTHONDONTWRITEBYTECODE=1
exec "$REAL_PYTHON" "$@"
"""

SERVER = r"""
import http.server, json, os, sys
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = sys.argv[2]
        if body == "ollama":
            path = os.environ["STATE"] + "/models"
            names = open(path).read().split() if os.path.exists(path) else []
            body = json.dumps({"models": [{"name": name} for name in names]})
        self.send_response(200); self.end_headers(); self.wfile.write(body.encode())
    def log_message(self, *args): pass
http.server.ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), Handler).serve_forever()
"""

TOOLS = {
    "curl": r"""#!/bin/sh
for url; do :; done
case "$url" in http://127.0.0.1*) exec /usr/bin/curl "$@" ;; esac
echo "curl $*" >> "$STATE/log"
[ -e "$STATE/offline" ] && exit 6
case " $* " in *" --head "*)
  case " $* " in *" /dev/null "*) exit 0 ;; esac
  printf 'HTTP/2 302\r\nlocation: https://github.com/ollama/ollama/releases/download/v9.9.9/Ollama-darwin.zip\r\ncontent-length: 0\r\n\r\nHTTP/2 200\r\ncontent-length: 300000000\r\n'
  exit 0 ;;
esac
while [ $# -gt 1 ]; do [ "$1" = --output ] && out=$2; shift; done
case "$url" in *python*) ;; *) echo app > "$out"; exit 0 ;; esac
if [ -e "$STATE/drop-once" ]; then rm "$STATE/drop-once"; head -c 100 "$STATE/python.tar.gz" > "$out"; exit 18; fi
have=0; [ -e "$out" ] && have=$(wc -c < "$out")
tail -c +$((have + 1)) "$STATE/python.tar.gz" >> "$out"
""",
    "df": r"""#!/bin/sh
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
case "$2" in */App) [ -e "$STATE/free-kb-app" ] && { echo "/dev/disk2 999999999 1 $(cat "$STATE/free-kb-app") 1% /usb"; exit 0; } ;; esac
echo "/dev/disk1 999999999 1 $(cat "$STATE/free-kb") 1% /"
""",
    "sysctl": """#!/bin/sh
case "$2" in hw.memsize) cat "$STATE/memory" ;; *) echo 1 ;; esac
""",
    "sw_vers": "#!/bin/sh\ncat \"$STATE/macos\" 2>/dev/null || echo 15.1\n",
    "codesign": "#!/bin/sh\necho \"codesign $*\" >> \"$STATE/log\"\n[ ! -e \"$STATE/bad-signature\" ]\n",
    "spctl": "#!/bin/sh\necho \"spctl $*\" >> \"$STATE/log\"\n",
    "ditto": r"""#!/bin/sh
mkdir -p "$4/Ollama.app/Contents/Resources"; cp "$STATE/ollama" "$4/Ollama.app/Contents/Resources/ollama"
""",
    "open": r"""#!/bin/sh
echo "open $*" >> "$STATE/log"
if [ "$2" = -a ]; then "$STATE/ollama" serve > /dev/null 2>&1 & echo $! >> "$STATE/pids"; fi
""",
    "xattr": "#!/bin/sh\necho \"xattr $*\" >> \"$STATE/log\"\n",
}

OLLAMA = r"""#!/bin/sh
echo "ollama $* OLLAMA_HOST=$OLLAMA_HOST" >> "$STATE/log"
case "$1" in
  serve) echo "noprune=$OLLAMA_NOPRUNE" >> "$STATE/log"; [ -e "$STATE/serve-fails" ] && exit 1; exec "$REAL_PYTHON" "$STATE/server.py" "${OLLAMA_URL##*:}" ollama ;;
  pull)
    echo "ollama's own progress for $2"
    [ -e "$STATE/pull-hangs" ] && exec sleep 60
    [ -e "$STATE/pull-fails" ] && exit 1
    echo "$2" >> "$STATE/models" ;;
esac
"""


def free_ports(count):
    sockets = [socket.create_server(("127.0.0.1", 0)) for _ in range(count)]
    ports = [item.getsockname()[1] for item in sockets]
    for item in sockets:
        item.close()
    return ports


def port_open(port):
    with socket.socket() as connection:
        return connection.connect_ex(("127.0.0.1", port)) == 0


@unittest.skipUnless(sys.platform == "darwin", "the Mac start file needs a Mac")
class MacSetupTest(unittest.TestCase):
    def setUp(self):
        self.box = Path(tempfile.mkdtemp(prefix="aata-setup-")).resolve()
        self.addCleanup(shutil.rmtree, self.box, True)
        # Spaces, brackets and non-English letters, as a real download folder can have.
        self.project = self.box / "Téléchargements 学校" / "AATA main (1) [v8]"
        self.app = self.project / "AATA_V3" / "App"
        self.app.mkdir(parents=True)
        shutil.copy(REPO / "Start AATA (Mac).command", self.project)
        shutil.copytree(SETUP, self.project / "AATA_V3" / "Setup", ignore=shutil.ignore_patterns("__pycache__"))
        for name in ("requirements.txt", "start_aata.command"):
            shutil.copy(REPO / "AATA_V3" / "App" / name, self.app)
        self.state, self.home, self.root, self.tools = (self.box / n for n in ("state", "home folder", "root", "tools"))
        for folder in (self.state, self.home, self.root / "Applications", self.tools):
            folder.mkdir(parents=True)
        (self.state / "server.py").write_text(SERVER)
        self.script(self.state / "ollama", OLLAMA)
        for name, text in TOOLS.items():
            self.script(self.tools / name, text)
        self.set("free-kb", str(100_000_000))
        self.set("memory", str(16 * 2 ** 30))
        self.backend, self.frontend, self.ollama = free_ports(3)
        self.environment = {
            "PATH": f"{self.tools}:/usr/bin:/bin", "HOME": str(self.home), "LANG": "en_US.UTF-8",
            "STATE": str(self.state), "REAL_PYTHON": sys.executable,
            "AATA_SETUP_FAKE_ROOT": str(self.root), "OLLAMA_URL": f"http://127.0.0.1:{self.ollama}",
            "AATA_SETUP_BACKEND_PORT": str(self.backend), "AATA_SETUP_FRONTEND_PORT": str(self.frontend),
            "AATA_SETUP_OLLAMA_WAIT": "10", "AATA_SETUP_RETRY_WAIT": "0",
        }
        self.addCleanup(self.stop_stand_ins)

    def stop_stand_ins(self):
        pids = self.state / "pids"
        for pid in pids.read_text().split() if pids.exists() else []:
            try:
                os.kill(int(pid), signal.SIGTERM)
            except ProcessLookupError:
                pass

    @staticmethod
    def script(path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text)
        path.chmod(0o755)

    def set(self, name, value=""):
        (self.state / name).write_text(value)

    def unset(self, name):
        (self.state / name).unlink()

    def log(self):
        path = self.state / "log"
        return path.read_text() if path.exists() else ""

    def add_python(self):
        self.script(self.root / "Library/Frameworks/Python.framework/Versions/3.12/bin/python3.12", FAKE_PYTHON)

    def add_packages(self):
        self.script(self.app / ".venv/bin/python", FAKE_PYTHON)
        (self.app / ".venv/packages").touch()

    def add_ollama(self, *models):
        self.script(self.root / "usr/local/bin/ollama", OLLAMA)
        self.set("models", "\n".join(models) + "\n")
        for model in models:
            name, tag = model.split(":")
            manifest = self.home / ".ollama/models/manifests/registry.ollama.ai/library" / name / tag
            manifest.parent.mkdir(parents=True, exist_ok=True)
            manifest.write_text("{}")

    def add_python_download(self):
        """The file curl will "download", with its hash written in the copied downloads.txt."""
        source = self.box / "python"
        self.script(source / "bin/python3", FAKE_PYTHON)
        archive = self.state / "python.tar.gz"
        with tarfile.open(archive, "w:gz") as tar:
            tar.add(source, "python")
        digest = hashlib.sha256(archive.read_bytes()).hexdigest()
        info = self.project / "AATA_V3/Setup/downloads.txt"
        info.write_text(re.sub(r"(PYTHON_MAC_\w+_SHA256)=.*", rf"\1={digest}", info.read_text()))

    def run_setup(self, answer="", stop_at="To stop AATA", name="Start AATA (Mac).command",
                  stop_with=signal.SIGINT, when_running=None):
        """Double-click the file, type the answer, and press Control+C (or close the window) once stop_at appears."""
        process = subprocess.Popen([str(self.project / name)], cwd="/", env=self.environment, text=True, encoding="utf-8",
                                   stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                   start_new_session=True)
        timer = threading.Timer(60, self.give_up, (process,))
        timer.start()
        try:
            process.stdin.write(answer)
            process.stdin.close()
            lines = []
            for line in process.stdout:
                lines.append(line)
                if when_running and "To stop AATA" in line:
                    when_running()
                if stop_at in line:
                    time.sleep(0.5 if when_running else 0.1)
                    os.killpg(process.pid, stop_with)
            self.code = process.wait()
        finally:
            timer.cancel()
            process.stdout.close()
        text = "".join(lines)
        if "AATA is running:" in text:
            self.assertFalse(port_open(self.backend) or port_open(self.frontend), "AATA must stop with its window")
        return text

    def give_up(self, process):
        """Never leave anything running, even when a test goes wrong."""
        os.killpg(process.pid, signal.SIGKILL)
        subprocess.run(["pkill", "-f", str(self.state / "server.py")])

    def assertStarted(self, text, ai=True):
        self.assertIn("AATA is running", text)
        self.assertIn("AATA is stopped", text)
        self.assertEqual(self.code, 0)
        self.assertIn(f"open http://127.0.0.1:{self.frontend}/AATA.html", self.log())
        (self.assertNotIn if ai else self.assertIn)("will not answer yet", text)

    def assertNothingInstalled(self):
        log = self.log()
        for word in ("pip install", "venv", "ollama pull", "ditto", "--output downloads"):
            self.assertNotIn(word, log)
        self.assertFalse((self.project / "AATA_V3/Runtime/python").exists())

    # ---- the ten situations -----------------------------------------------------------------

    def test_everything_present_starts_without_a_question_or_download(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA)
        text = self.run_setup()
        self.assertIn("Everything AATA needs is already here", text)
        self.assertNotIn("Type a letter", text)
        self.assertStarted(text)
        self.assertNotIn("https://", self.log())
        self.assertNothingInstalled()
        self.assertFalse(port_open(self.ollama), "an Ollama that AATA started must stop with it")
        self.assertIn("noprune=1", self.log())

    def test_no_python_gets_a_private_checked_one(self):
        self.add_python_download(); self.add_ollama(SAGE, VERA)
        text = self.run_setup("y\n")
        self.assertRegex(text, r"Python 3\.12\.16\s+23 MB\s+from github\.com")
        self.assertStarted(text)
        self.assertTrue((self.project / "AATA_V3/Runtime/python/bin/python3").exists())
        again = self.run_setup()
        self.assertIn("Everything AATA needs is already here", again)

    def test_a_changed_python_download_is_refused(self):
        self.add_python_download(); self.add_ollama(SAGE, VERA)
        with open(self.state / "python.tar.gz", "ab") as file:
            file.write(b"changed")
        text = self.run_setup("y\n")
        self.assertIn("not the expected file", text)
        self.assertEqual(self.code, 1)
        self.assertNothingInstalledExceptDownload()

    def assertNothingInstalledExceptDownload(self):
        self.assertNotIn("venv", self.log())
        self.assertEqual(list((self.project / "AATA_V3/Runtime/downloads").iterdir()), [])

    def test_no_ollama_installs_the_signed_app_and_both_models(self):
        self.add_python(); self.add_packages()
        text = self.run_setup("y\n")
        self.assertRegex(text, r"Ollama\s+300 MB\s+from ollama\.com")
        self.assertStarted(text)
        log = self.log()
        self.assertIn('certificate leaf[subject.OU] = "3MU9H2V9Y9"', log)
        self.assertIn("spctl --assess", log)
        self.assertIn(f"ollama pull {SAGE} OLLAMA_HOST=127.0.0.1:{self.ollama}", log)
        self.assertIn(f"ollama pull {VERA}", log)
        self.assertNotIn("xattr", log)
        self.assertTrue((self.root / "Applications/Ollama.app").exists())

    def test_ollama_with_a_wrong_signature_is_not_installed(self):
        self.add_python(); self.add_packages(); self.set("bad-signature")
        text = self.run_setup("y\n")
        self.assertIn("did not pass its signature check", text)
        self.assertStarted(text, ai=False)
        self.assertFalse((self.root / "Applications/Ollama.app").exists())
        self.assertNotIn("ollama serve", self.log())

    def test_one_missing_model_is_the_only_download(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE)
        text = self.run_setup("y\n")
        self.assertRegex(text, r"AI model gemma2:2b\s+ready")
        self.assertRegex(text, r"AI model llama3\.1:8b\s+4\.9 GB")
        self.assertIn("ollama's own progress for llama3.1:8b", text)
        self.assertStarted(text)
        self.assertNotIn(f"pull {SAGE}", self.log())

    def test_too_little_space(self):
        self.add_python(); self.set("free-kb", str(3_000_000))
        text = self.run_setup("b\n")
        self.assertIn("Too little free space for the AI", text)
        self.assertNotIn("Y = ", text)
        self.assertStarted(text, ai=False)
        self.assertNotIn("ollama pull", self.log())

    def test_too_little_space_even_for_the_basics(self):
        self.add_python(); self.set("free-kb", str(500_000))
        text = self.run_setup("y\n")
        self.assertIn("There is too little free space", text)
        self.assertEqual(self.code, 1)
        self.assertNothingInstalled()

    def test_no_internet(self):
        self.set("offline")
        text = self.run_setup("y\n")
        self.assertIn("There is no internet", text)
        self.assertIn("Nothing was installed", text)
        self.assertEqual(self.code, 1)
        self.assertNothingInstalled()

    def test_no_internet_still_starts_a_ready_aata(self):
        self.add_python(); self.add_packages(); self.set("offline")
        text = self.run_setup("y\n")
        self.assertIn("The AI cannot be downloaded now", text)
        self.assertStarted(text, ai=False)

    def test_declined_installs_nothing(self):
        for answer in ("n\n", "", "\n\nmaybe\nno\n"):
            text = self.run_setup(answer)
            self.assertIn("Nothing was installed", text)
            self.assertEqual(self.code, 0)
            self.assertNothingInstalled()

    def test_declined_models_still_starts(self):
        self.add_python(); self.add_packages(); self.add_ollama()
        text = self.run_setup("n\n")
        self.assertStarted(text, ai=False)
        self.assertNothingInstalled()

    def test_interrupted_python_download_continues(self):
        self.add_python_download(); self.add_ollama(SAGE, VERA); self.set("drop-once")
        text = self.run_setup("y\n")
        self.assertIn("did not finish", text)
        self.assertEqual(self.code, 1)
        part = next((self.project / "AATA_V3/Runtime/downloads").iterdir())
        self.assertEqual(part.stat().st_size, 100)
        self.assertStarted(self.run_setup("y\n"))

    def test_interrupted_model_continues(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE); self.set("pull-hangs")
        text = self.run_setup("y\n", stop_at="own progress")
        self.assertIn("Stopped. Anything already downloaded is kept.", text)
        self.assertNotIn("AATA is running", text)
        self.assertFalse(port_open(self.ollama))
        self.unset("pull-hangs")
        self.assertStarted(self.run_setup("y\n"))

    def test_failed_model_still_starts(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE); self.set("pull-fails")
        text = self.run_setup("y\n")
        self.assertStarted(text, ai=False)
        self.assertIn("not downloaded yet: llama3.1:8b", text)
        self.assertEqual(self.log().count("ollama pull"), 3)

    def test_failed_packages_can_be_tried_again(self):
        self.add_python(); self.add_ollama(SAGE, VERA); self.set("pip-fails")
        text = self.run_setup("y\n")
        self.assertIn("could not be installed", text)
        self.assertEqual(self.code, 1)
        self.unset("pip-fails")
        self.assertStarted(self.run_setup("y\n"))

    def test_busy_port_is_reported_and_left_alone(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA)
        with socket.create_server(("127.0.0.1", self.backend)) as other:
            text = self.run_setup()
            self.assertIn(f"another program is using port {self.backend}", text)
            self.assertEqual(self.code, 1)
            self.assertTrue(port_open(self.backend))
            self.assertEqual(other.getsockname()[1], self.backend)
        self.assertNotIn("open http", self.log())

    def test_second_double_click_opens_the_running_aata(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA)
        environment = {**os.environ, "STATE": str(self.state)}
        servers = [subprocess.Popen([sys.executable, str(self.state / "server.py"), str(port), body], env=environment)
                   for port, body in ((self.backend, '{"name": "AATA V-8 Backend"}'), (self.frontend, "AATA"))]
        try:
            while not all(port_open(port) for port in (self.backend, self.frontend)):
                time.sleep(0.1)
            text = self.run_setup()
            self.assertIn("AATA is already running", text)
            self.assertEqual(self.code, 0)
            self.assertTrue(all(server.poll() is None for server in servers))
        finally:
            for server in servers:
                server.kill()
                server.wait()

    def test_resuming_a_model_needs_only_the_space_that_is_left(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE); self.set("free-kb", str(2_300_000))
        self.assertIn("Too little free space for the AI", self.run_setup("y\n"))
        blobs = self.home / ".ollama/models/blobs"
        blobs.mkdir(parents=True)
        for number, size in enumerate((4_000_000_000, 500_000_000)):
            (blobs / f"sha256-abc-partial-{number}").write_text(json.dumps({"N": number, "Offset": 0, "Size": size, "Completed": size}))
        text = self.run_setup("y\n")
        self.assertIn("An earlier model download stopped at 4.5 GB", text)
        self.assertStarted(text)
        self.assertIn(f"ollama pull {VERA}", self.log())

    def test_busy_port_is_reported_before_any_download_without_python(self):
        self.add_python_download()
        with socket.create_server(("127.0.0.1", self.frontend)):
            text = self.run_setup("y\n")
        self.assertIn(f"another program is using port {self.frontend}", text)
        self.assertNotIn("Type a letter", text)
        self.assertEqual(self.code, 1)
        self.assertNothingInstalled()

    # ---- other promises -----------------------------------------------------------------------

    def test_only_apples_python_counts_as_no_python_and_is_never_run(self):
        # A link to Apple's stand-in, which could pop up its installer if it were run.
        (self.root / "usr/local/bin").mkdir(parents=True)
        (self.root / "usr/local/bin/python3.12").symlink_to("/usr/bin/python3")
        text = self.run_setup("n\n")
        self.assertRegex(text, r"Python 3\.12\.16\s+23 MB")

    def test_python_from_conda_or_uv_is_used_when_not_in_path(self):
        for place in ("miniconda3/bin/python3", ".local/share/uv/python/cpython-3.12.10-macos-aarch64-none/bin/python3.12"):
            self.script(self.home / place, FAKE_PYTHON)
            text = self.run_setup("n\n")
            self.assertRegex(text, r"Python\s+ready", place)
            self.assertNotIn("Python 3.12.16", text)
            shutil.rmtree(self.home / place.split("/")[0])

    def test_an_unsuitable_python_is_explained(self):
        self.add_python()
        (self.root / "Library/Frameworks/Python.framework/Versions/3.12/bin/too-old").touch()
        text = self.run_setup("n\n")
        self.assertIn("Python 3.11.4 was found, but AATA cannot use it", text)
        self.assertRegex(text, r"Python 3\.12\.16\s+23 MB")

    def test_space_is_checked_on_the_disk_that_is_used(self):
        self.add_python(); self.add_packages(); self.set("free-kb-app", str(200_000))
        text = self.run_setup("y\n")
        self.assertIn("the disk with the AATA folder needs about", text)
        self.assertIn("Free space on the disk with the AATA folder: 205 MB", text)
        self.assertStarted(text, ai=False)
        self.assertNothingInstalled()

    def test_a_folder_name_python_cannot_use(self):
        moved = self.project.with_name("AATA 12:20")
        self.project.rename(moved)
        self.project = moved
        text = self.run_setup("y\n")
        self.assertIn("Rename that folder", text)
        self.assertIn("AATA 12/20", text)
        self.assertEqual(self.code, 1)
        self.assertNothingInstalled()

    def test_a_second_setup_window_steps_aside(self):
        self.add_python(); self.add_ollama(SAGE, VERA); self.set("pip-waits")
        texts = []
        first = threading.Thread(target=lambda: texts.append(self.run_setup("y\n")))
        first.start()
        while "pip install" not in self.log():
            time.sleep(0.05)
        second = subprocess.run([str(self.project / "Start AATA (Mac).command")], env=self.environment, input="y\n",
                                capture_output=True, encoding="utf-8", timeout=60)
        first.join()
        self.assertIn("already being set up in another window", second.stdout)
        self.assertEqual(second.returncode, 1)
        self.assertStarted(texts[0])
        self.assertEqual(self.log().count("pip install"), 1)

    def test_an_old_mac_is_not_offered_the_ai(self):
        self.add_python(); self.add_packages(); self.set("macos", "13.6")
        text = self.run_setup("y\n")
        self.assertIn("cannot be added now", text)
        self.assertNotIn("Total:", text)
        self.assertNotIn("Type a letter", text)
        self.assertStarted(text, ai=False)
        self.assertIn("The AI needs macOS 14 or newer", text)
        self.assertNotIn("answer Y", text)

    def test_ollama_that_does_not_start_gets_the_right_advice(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA); self.set("serve-fails")
        self.environment["AATA_SETUP_OLLAMA_WAIT"] = "1"
        text = self.run_setup()
        self.assertStarted(text, ai=False)
        self.assertIn("Ollama is not running", text)
        self.assertNotIn("answer Y", text)

    def test_unwritable_folder(self):
        self.app.chmod(0o555)
        self.addCleanup(self.app.chmod, 0o755)
        text = self.run_setup("y\n")
        self.assertIn("cannot save files in its own folder", text)
        self.assertEqual(self.code, 1)

    def test_little_memory_gets_a_warning(self):
        self.set("memory", str(8 * 2 ** 30))
        self.assertIn("WARNING: llama3.1:8b needs about 8 GB", self.run_setup("n\n"))

    def test_moved_folder_is_repaired(self):
        self.add_python(); self.add_ollama(SAGE, VERA)
        (self.app / ".venv/bin").mkdir(parents=True)
        (self.app / ".venv/bin/python").symlink_to("/nowhere/python3")
        self.assertStarted(self.run_setup("y\n"))

    def test_closing_the_window_stops_everything(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA)
        self.assertStarted(self.run_setup(stop_with=signal.SIGHUP))
        for port in (self.backend, self.frontend, self.ollama):
            self.assertFalse(port_open(port))

    def test_older_start_file_uses_the_same_setup(self):
        self.add_python(); self.add_packages(); self.add_ollama(SAGE, VERA)
        code = self.app / "AATA_Backend.py"
        code.write_text("# before")
        text = self.run_setup(name="AATA_V3/App/start_aata.command", stop_at="the backend is starting again",
                              when_running=lambda: code.write_text("# after"))
        self.assertStarted(text)
        self.assertEqual(self.log().count("uvicorn"), 2, "an edit restarts the backend")


class SetupTextTest(unittest.TestCase):
    """Checks that need no Mac or Windows computer."""

    def setUp(self):
        self.info = dict(line.split("=", 1) for line in (SETUP / "downloads.txt").read_text().splitlines()
                         if line and not line.startswith("#"))
        self.windows = (SETUP / "setup_windows.ps1").read_bytes().decode("ascii")
        self.mac = (SETUP / "setup_mac.sh").read_text()

    def test_every_download_is_official_https(self):
        for key, value in self.info.items():
            if key.endswith("_URL"):
                self.assertRegex(value, r"^https://(ollama\.com/download/|github\.com/astral-sh/python-build-standalone/)")
            if key.endswith("_SHA256"):
                self.assertRegex(value, r"^[0-9a-f]{64}$")
        for key in [k for k in self.info if k.endswith("_FILE")]:
            self.assertIn("cpython-" + self.info["PYTHON_VERSION"] + "+", self.info[key])
            self.assertIn(self.info["PYTHON_BASE_URL"].rsplit("/", 1)[1], self.info[key])

    def test_models_match_the_backend(self):
        backend = (REPO / "AATA_V3/App/AATA_Backend.py").read_text()
        for key in ("SAGE_MODEL", "VERA_MODEL"):
            self.assertIn(f'"{self.info[key]}"', backend)

    def test_windows_names_used_exist(self):
        used = set(re.findall(r"\$Info\.([A-Z][A-Z0-9_]+)", self.windows))
        used |= {f"PYTHON_WIN_{chip}_{part}" for chip in ("X64", "ARM") for part in ("FILE", "SHA256", "SIZE")}
        self.assertLessEqual(used, set(self.info))
        for opening, closing in ("{}", "()"):
            self.assertEqual(self.windows.count(opening), self.windows.count(closing))

    def test_security_features_are_left_alone(self):
        files = [*SETUP.iterdir(), *REPO.glob("Start AATA*"), *(REPO / "AATA_V3/App").glob("start_aata*")]
        for path in [p for p in files if p.is_file()]:
            text = path.read_text(encoding="utf-8")
            for word in ("Set-ExecutionPolicy", "Unblock-File", "xattr", "spctl --master", "RunAs", "sudo", "taskkill", "killall",
                         "Set-MpPreference", "setx", "SetEnvironmentVariable", "shell=True", "--insecure"):
                self.assertNotIn(word, text, path.name)

    def test_line_endings_and_run_permission(self):
        for path in (REPO / "Start AATA (Windows).bat", SETUP / "setup_windows.ps1", REPO / "AATA_V3/App/start_aata.bat"):
            data = path.read_bytes()
            self.assertEqual(data.count(b"\n"), data.count(b"\r\n"), path.name)
        for path in (REPO / "Start AATA (Mac).command", REPO / "AATA_V3/App/start_aata.command"):
            self.assertNotIn(b"\r", path.read_bytes())
            self.assertTrue(os.access(path, os.X_OK), path.name)

    def test_windows_failures_keep_the_window_open(self):
        for path in (REPO / "Start AATA (Windows).bat", REPO / "AATA_V3/App/start_aata.bat"):
            self.assertIn('if not "%AATA_EXIT%"=="0"', path.read_text())
            self.assertNotIn("if errorlevel", path.read_text())
        # A program that cannot start leaves $LASTEXITCODE as it was: every start sets a failing one first.
        for call in ("& $exe -I", "& $Tar -xzf", "& $Python -I", "& $Python $Shared go"):
            before = self.windows[:self.windows.index(call)]
            self.assertIn("$global:LASTEXITCODE = 1", before[-160:], call)

    def test_msys2_python_is_refused(self):
        check = (SETUP / "python_ok.py").read_text()
        for version, code in (("3.12.7 (GCC 14.2.0 64 bit)", 1), ("3.12.7 (MSC v.1941 64 bit)", 0)):
            fake = f"import sys, sysconfig, ensurepip, sqlite3, ssl, venv; sys.platform = 'win32'; sys.version = {version!r}; sys.version_info = (3, 12, 7, 'final', 0)\n"
            result = subprocess.run([sys.executable, "-c", fake + check], capture_output=True, text=True)
            self.assertEqual((result.returncode, result.stdout.strip()), (code, "3.12.7"))

    def test_page_code_type_does_not_depend_on_the_computer(self):
        sys.path.insert(0, str(SETUP))
        self.addCleanup(sys.path.remove, str(SETUP))
        import mimetypes
        import serve_page
        mimetypes.add_type("text/plain", ".js")  # what a changed Windows registry does
        self.addCleanup(mimetypes.init)
        handler = serve_page.PageHandler.__new__(serve_page.PageHandler)
        self.assertEqual(handler.guess_type("/AATA_App.js"), "text/javascript")
        self.assertEqual(handler.guess_type("/AATA.html"), "text/html")

    def test_browser_is_told_to_check_for_a_newer_page(self):
        with socket.socket() as spare:
            spare.bind(("127.0.0.1", 0))
            port = spare.getsockname()[1]
        page = subprocess.Popen([sys.executable, str(SETUP / "serve_page.py"), str(port)], cwd=SETUP.parent / "App", stderr=subprocess.DEVNULL)
        self.addCleanup(page.wait)
        self.addCleanup(page.terminate)
        for _ in range(50):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/AATA.html", timeout=2) as answer:
                    self.assertEqual(answer.headers["Cache-Control"], "no-cache")
                    return
            except OSError:
                time.sleep(0.1)
        self.fail("the page server did not start")

    def test_ollama_half_copied_from_another_disk_is_removed(self):
        sys.path.insert(0, str(SETUP))
        self.addCleanup(sys.path.remove, str(SETUP))
        import aata_setup
        box = Path(tempfile.mkdtemp(prefix="aata-copy-"))
        self.addCleanup(shutil.rmtree, box, True)
        (box / "Applications").mkdir()
        downloads = box / "Runtime/downloads"
        downloads.mkdir(parents=True)
        (downloads / "Ollama-v1.zip").touch()

        def unpack(command, **options):
            (downloads / "ollama-unpacked/Ollama.app").mkdir(parents=True)
            return 0

        def full_disk(source, target):
            Path(target).mkdir()
            (Path(target) / "one-file").touch()
            raise OSError(28, "No space left on device")

        with mock.patch.multiple(aata_setup, RUNTIME_DIR=box / "Runtime", WINDOWS=False, run=unpack, say=lambda *_: None,
                                 ollama_release=lambda url: "v1", mac_signature_ok=lambda app: True,
                                 mac_app_folders=lambda: [box / "Applications"]), \
                mock.patch.object(aata_setup.shutil, "move", full_disk):
            with self.assertRaises(OSError):
                aata_setup.install_ollama("https://ollama.com/x")
        self.assertEqual(list((box / "Applications").iterdir()), [])

    def test_windows_signature_and_installer(self):
        sys.path.insert(0, str(SETUP))
        self.addCleanup(sys.path.remove, str(SETUP))
        import aata_setup
        rule = aata_setup.WINDOWS_OLLAMA_SIGNER
        self.assertTrue(rule.search("CN=Ollama Inc., O=Ollama Inc., L=Toronto, S=Ontario, C=CA"))
        self.assertFalse(rule.search("CN=Ollama Inc., O=Not Ollama Inc., C=CA"))


if __name__ == "__main__":
    unittest.main()
