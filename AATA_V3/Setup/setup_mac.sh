#!/bin/zsh -f
# AATA's setup and start on a Mac. Run by "Start AATA (Mac).command" and App/start_aata*.command.
#
# It looks first, shows one summary, asks once, and only then downloads. It never changes the
# Mac's own Python, PATH or security settings. The steps shared with Windows are in aata_setup.py.
# setup_windows.ps1 follows the same steps in the same order: change both together.
#
# For the tests: AATA_SETUP_FAKE_ROOT stands in for "/" when looking for installed programs.

setopt no_nomatch no_unset
SETUP_DIR="${0:A:h}"
APP_DIR="${SETUP_DIR:h}/App"
RUNTIME_DIR="${SETUP_DIR:h}/Runtime"
FAKE_ROOT="${AATA_SETUP_FAKE_ROOT:-}"
START_OPTIONS=("$@")
PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"
unset PYTHONHOME PYTHONPATH
export PIP_USER=0

finish() {  # keep the window readable when something went wrong
  if [[ $1 -ne 0 && -t 1 ]]; then
    print "\nPress Return to close this."
    read -r
  fi
  exit $1
}
fail() { print -r -- $'\n'"$1"; finish 1; }
stopped() { print "\nStopped. Anything already downloaded is kept."; exit 130; }
gb() { awk -v b="$1" 'BEGIN { if (b < 1e9) printf "%d MB", b / 1e6 + 0.5; else printf "%.1f GB", b / 1e9 }'; }
row() { printf '  %-24s %-9s %s\n' "$1" "$2" "${3:-}"; }
trap stopped INT TERM HUP

typeset -A INFO
while IFS='=' read -r key value; do
  [[ -n "$key" && "$key" != \#* ]] && INFO[$key]="$value"
done < "$SETUP_DIR/downloads.txt"

# ---- Look: nothing in this part downloads or installs anything --------------------------------

print "AATA V-8\nChecking this Mac. Nothing is downloaded yet.\n"

for folder in "${SETUP_DIR:h}" "$APP_DIR"; do
  if ! ( : > "$folder/.aata-write-test" ) 2>/dev/null; then
    fail "AATA cannot save files in its own folder:
  ${SETUP_DIR:h:h}
Move the whole AATA folder to your Documents folder, then double-click the Start AATA file there."
  fi
  rm -f "${folder:?}/.aata-write-test"
done
slash=/
[[ "$SETUP_DIR" == *:* ]] && fail "A folder name in AATA's path has a \"/\" or \":\" in it, and Python cannot work there:
  ${${SETUP_DIR:h:h}//:/$slash}
Rename that folder without the \"/\" or \":\", then double-click the Start AATA file again."

# Apple's own /usr/bin/python3 can be a stand-in that pops up a developer-tools installer, and is
# too old when it is real. Anything that leads there is skipped without being run.
find_python() {
  local -a found
  local folder file version
  local -a homes
  found=("$RUNTIME_DIR/python/bin/python3")
  for version in 3.12 3.13 3.14 3.15; do
    found+=("$FAKE_ROOT/Library/Frameworks/Python.framework/Versions/$version/bin/python$version")
    for folder in "$FAKE_ROOT/opt/homebrew/bin" "$FAKE_ROOT/usr/local/bin" "$HOME/.local/bin" $path; do
      found+=("$folder/python$version")
    done
  done
  for folder in $path; do found+=("$folder/python3"); done
  # Tools that keep their Pythons in their own folder, often not in PATH: conda, uv, pyenv, asdf, mise.
  homes=("$HOME"/{mini,ana}conda3 "$HOME"/{mini,mamba}forge{,3} "$HOME"/opt/{mini,ana}conda3
         "$FAKE_ROOT"/opt/{mini,ana}conda3 "$FAKE_ROOT"/opt/miniforge3 "$FAKE_ROOT"/opt/homebrew/{mini,ana}conda3
         "$FAKE_ROOT"/opt/homebrew/Caskroom/mini{conda,forge}/base "$FAKE_ROOT"/opt/homebrew/opt/python@3.1<2-5>
         "$HOME"/.local/share/uv/python/cpython-3.*  "$HOME"/.pyenv/versions/* "$HOME"/.asdf/installs/python/*
         "$HOME"/.local/share/mise/installs/python/*)
  for folder in $homes; do found+=("$folder/bin/python3" "$folder"/bin/python3.1<2-5>); done
  for file in $found; do
    [[ -x "$file" ]] || continue
    case "${file:A}" in
      /usr/bin/*|/bin/*|/Library/Developer/*|/Applications/Xcode*) continue ;;
    esac
    if version=$("$file" -I "$SETUP_DIR/python_ok.py" 2>/dev/null); then
      PYTHON="$file" PYTHON_VERSION="$version"
      return 0
    fi
    [[ -n "$version" && "$file" != "$RUNTIME_DIR"/* ]] && : ${UNSUITABLE:=$version}
  done
  return 1
}

PYTHON="" PYTHON_VERSION="" UNSUITABLE=""
NEED_PYTHON=0 NEED_PACKAGES=0
find_python || NEED_PYTHON=1

if (( ! NEED_PYTHON )); then
  "$PYTHON" "$SETUP_DIR/aata_setup.py" packages-ready "${(@)START_OPTIONS}" || NEED_PACKAGES=1
  if (( ! ${START_OPTIONS[(Ie)--desktop]} )); then
    "$PYTHON" "$SETUP_DIR/aata_setup.py" check-ports
    case $? in
      0) ;;
      10) exit 0 ;;
      *) finish 1 ;;
    esac
  fi
else
  NEED_PACKAGES=1
  busy=()
  for port in "${AATA_SETUP_BACKEND_PORT:-8000}" "${AATA_SETUP_FRONTEND_PORT:-5500}"; do
    nc -z -w 2 127.0.0.1 "$port" >/dev/null 2>&1 && busy+=($port)
  done
  (( ${#busy} )) && fail "AATA cannot start because another program is using port ${(j: and :)busy} (a number AATA needs on this computer).
AATA does not close other programs, and nothing was downloaded. What to do:
  1. Close any other AATA window.
  2. If that does not help, restart the computer.
Then double-click the Start AATA file again."
fi

OLLAMA_API="${OLLAMA_URL:-http://127.0.0.1:11434}"
MODEL_LIST=$(curl --silent --fail --noproxy '*' --max-time 5 "${OLLAMA_API%/}/api/tags" 2>/dev/null | tr -d ' \n')
OLLAMA_FOUND=0
[[ -n "$MODEL_LIST" ]] && OLLAMA_FOUND=1
for file in "$FAKE_ROOT/Applications/Ollama.app" "$HOME/Applications/Ollama.app" \
            "$FAKE_ROOT/usr/local/bin/ollama" "$FAKE_ROOT/opt/homebrew/bin/ollama" ${^path}/ollama; do
  [[ -e "$file" ]] && OLLAMA_FOUND=1
done

has_model() {
  if [[ -n "$MODEL_LIST" ]]; then
    [[ "$MODEL_LIST" == *"\"name\":\"$1\""* ]]
  else  # Ollama writes this file only when the whole model has arrived
    [[ -f "${OLLAMA_MODELS:-$HOME/.ollama/models}/manifests/registry.ollama.ai/library/${1%%:*}/${1##*:}" ]]
  fi
}

# A model the person chose themselves is theirs to download.
SAGE="${AATA_SAGE_MODEL:-${INFO[SAGE_MODEL]}}" VERA="${AATA_VERA_MODEL:-${INFO[VERA_MODEL]}}"
MISSING_MODELS=()
[[ "$SAGE" == "${INFO[SAGE_MODEL]}" ]] && ! has_model "$SAGE" && MISSING_MODELS+=("$SAGE")
[[ "$VERA" == "${INFO[VERA_MODEL]}" ]] && ! has_model "$VERA" && MISSING_MODELS+=("$VERA")

NEED_OLLAMA=0 AI_PROBLEM="" CANNOT_ADD_AI=""
(( OLLAMA_FOUND )) || NEED_OLLAMA=1
MACOS=$(sw_vers -productVersion 2>/dev/null)
if (( NEED_OLLAMA )) && [[ "${MACOS%%.*}" == <-> ]] && (( ${MACOS%%.*} < 14 )); then
  AI_PROBLEM="Ollama needs macOS 14 or newer, and this Mac has $MACOS. AATA itself still works."
  CANNOT_ADD_AI="The AI needs macOS 14 or newer, and this Mac has $MACOS."
fi

NEED_BASICS=$(( NEED_PYTHON || NEED_PACKAGES ))
NEED_AI=$(( NEED_OLLAMA || ${#MISSING_MODELS} ))
ANSWER=""

start_aata() {
  local -a args
  args=("${(@)START_OPTIONS}" --models "$SAGE" "$VERA" --cannot-add-ai "$CANNOT_ADD_AI")
  (( NEED_PACKAGES )) && args+=(--install-packages)
  if [[ "$ANSWER" == y ]]; then
    (( NEED_OLLAMA )) && args+=(--install-ollama "${INFO[OLLAMA_MAC_URL]}")
    (( ${#MISSING_MODELS} )) && args+=(--pull $MISSING_MODELS)
  fi
  # The Python part stops itself and AATA on Control+C or when the window closes; wait for it.
  trap : INT TERM HUP
  "$PYTHON" "$SETUP_DIR/aata_setup.py" go "${(@)args}"
  finish $?
}

if (( ! NEED_BASICS && ! NEED_AI )); then
  print "Everything AATA needs is already here."
  start_aata
fi

# One setup at a time. The lock is on a file that is always there, and goes away with this window.
if zmodload zsh/system 2>/dev/null; then
  zsystem flock -t 1 -f SETUP_LOCK "$SETUP_DIR/aata_setup.py" 2>/dev/null
  (( $? == 2 )) && fail "AATA is already being set up in another window. Use that window; you can close this one."
fi

# ---- Can the missing things be downloaded? ----------------------------------------------------

reachable() { curl --silent --output /dev/null --head --location --proto '=https' --max-time 15 "$1"; }
BASICS_PROBLEM=""
blocked=()
(( NEED_PYTHON )) && ! reachable https://github.com && blocked+=(github.com)
(( NEED_PACKAGES )) && ! reachable https://pypi.org/simple/pip/ && blocked+=(pypi.org)
(( ${#blocked} )) && BASICS_PROBLEM="${(j: and :)blocked}"

OLLAMA_SIZE=${INFO[OLLAMA_MAC_SIZE]}
if (( NEED_AI )) && [[ -z "$AI_PROBLEM" ]]; then
  blocked=()
  if (( NEED_OLLAMA )); then
    if headers=$(curl --silent --head --location --proto '=https' --max-time 20 "${INFO[OLLAMA_MAC_URL]}"); then
      length=$(print -r -- "$headers" | tr -d '\r' | awk 'tolower($1) == "content-length:" { n = $2 } END { print n }')
      [[ "$length" == <1000000-> ]] && OLLAMA_SIZE=$length
    else
      blocked+=(ollama.com)
    fi
  fi
  (( ${#MISSING_MODELS} )) && ! reachable https://registry.ollama.ai/v2/ && blocked+=(registry.ollama.ai)
  (( ${#blocked} )) && AI_PROBLEM="The AI cannot be downloaded now: no answer from ${(j: and :)blocked}.
There is no internet, or this network blocks it (some school networks do)."
fi

# ---- Sizes, disk space and memory --------------------------------------------------------------

[[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" == 1 ]] && CHIP=ARM || CHIP=INTEL
PYTHON_FILE="${INFO[PYTHON_MAC_${CHIP}_FILE]}"
PYTHON_SHA256="${INFO[PYTHON_MAC_${CHIP}_SHA256]}"
PYTHON_SIZE="${INFO[PYTHON_MAC_${CHIP}_SIZE]}"
BASICS_SIZE=0 BASICS_DISK=0 AI_SIZE=0 AI_DISK=0 AI_HERE=0
(( NEED_PYTHON )) && (( BASICS_SIZE += PYTHON_SIZE, BASICS_DISK += PYTHON_SIZE + ${INFO[PYTHON_DISK]} ))
(( NEED_PACKAGES )) && (( BASICS_SIZE += ${INFO[PACKAGES_SIZE]}, BASICS_DISK += ${INFO[PACKAGES_DISK]} ))
(( NEED_OLLAMA )) && (( AI_SIZE += OLLAMA_SIZE, AI_DISK += ${INFO[OLLAMA_MAC_DISK]}, AI_HERE += OLLAMA_SIZE ))
for model in $MISSING_MODELS; do
  [[ "$model" == "$SAGE" ]] && size=${INFO[SAGE_SIZE]} || size=${INFO[VERA_SIZE]}
  (( AI_SIZE += size, AI_DISK += size ))
done
# What a stopped model download already saved takes no new space. Ollama notes it in these files.
PARTS=("${OLLAMA_MODELS:-$HOME/.ollama/models}"/blobs/*-partial-<->(N))
SAVED=0
(( ${#MISSING_MODELS} && ${#PARTS} )) &&
  SAVED=$(cat $PARTS 2>/dev/null | grep -oE '"Completed": *[0-9]+' | awk -F: '{ n += $2 } END { printf "%.0f", n }')
(( SAVED > AI_DISK )) && SAVED=$AI_DISK

# AATA's folder can be on another disk than the home folder, where Ollama keeps the models.
disk_of() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { print $1 }'; }
free_on() { df -Pk "$1" 2>/dev/null | awk 'NR == 2 { printf "%.0f", $4 * 1024 }'; }
FREE_HERE=$(free_on "$APP_DIR") FREE_HOME=$(free_on "$HOME")
SPARE=${INFO[SPARE_DISK]}
SAME_DISK=1
[[ "$(disk_of "$APP_DIR")" == "$(disk_of "$HOME")" ]] || SAME_DISK=0
# Ollama is downloaded and unpacked in AATA's folder first, then moved to Applications.
if (( SAME_DISK )); then
  NEED_HOME=$((AI_DISK - SAVED + AI_HERE + BASICS_DISK + SPARE)) NEED_HERE=0
else
  NEED_HOME=$((AI_DISK - SAVED + SPARE)) NEED_HERE=$((BASICS_DISK + SPARE))
  (( NEED_OLLAMA )) && (( NEED_HERE += AI_HERE + ${INFO[OLLAMA_MAC_DISK]} ))
fi
if [[ -z "$AI_PROBLEM" ]] && (( NEED_AI )); then
  if (( FREE_HOME < NEED_HOME )); then
    AI_PROBLEM="Too little free space for the AI: it needs about $(gb $NEED_HOME) free, and this Mac has $(gb $FREE_HOME)."
  elif (( NEED_OLLAMA && FREE_HERE < NEED_HERE )); then
    AI_PROBLEM="Too little free space for the AI: the disk with the AATA folder needs about $(gb $NEED_HERE) free, and it has $(gb $FREE_HERE)."
  fi
fi

print "Already on this Mac, and will be used:"
(( NEED_PYTHON )) || row "Python" "ready" "version $PYTHON_VERSION"
(( NEED_PACKAGES )) || row "AATA's packages" "ready"
(( NEED_OLLAMA )) || row "Ollama" "ready" "runs the AI on this Mac"
for model in "$SAGE" "$VERA"; do
  (( ${MISSING_MODELS[(Ie)$model]} )) && continue
  if has_model "$model"; then row "AI model $model" "ready"
  else row "AI model $model" "your own" "you chose it, so AATA does not download it"; fi
done
(( NEED_PYTHON && NEED_PACKAGES && NEED_OLLAMA && ${#MISSING_MODELS} == 2 )) && print "  (nothing yet)"
[[ -n "$UNSUITABLE" ]] && (( NEED_PYTHON )) &&
  print "\nPython $UNSUITABLE was found, but AATA cannot use it: it needs a normal 3.12 to 3.15. Yours is not changed."
ai_rows() {
  (( NEED_OLLAMA )) && row "Ollama" "$(gb $OLLAMA_SIZE)" "from ollama.com, goes in Applications"
  for model in $MISSING_MODELS; do
    if [[ "$model" == "$SAGE" ]]; then row "AI model $model" "$(gb ${INFO[SAGE_SIZE]})" "quick answers"
    else row "AI model $model" "$(gb ${INFO[VERA_SIZE]})" "deeper answers"; fi
  done
}
if (( NEED_BASICS )) || [[ -z "$AI_PROBLEM" ]]; then
  print "\nMissing:"
  (( NEED_PYTHON )) && row "Python ${INFO[PYTHON_VERSION]}" "$(gb $PYTHON_SIZE)" "from github.com, kept inside AATA's folder"
  (( NEED_PACKAGES )) && row "AATA's packages" "$(gb ${INFO[PACKAGES_SIZE]})" "from pypi.org, kept inside AATA's folder"
  if [[ -z "$AI_PROBLEM" ]]; then
    ai_rows
    (( SIZE_ALL = BASICS_SIZE + AI_SIZE, DISK_ALL = BASICS_DISK + AI_DISK + AI_HERE ))
  else
    (( SIZE_ALL = BASICS_SIZE, DISK_ALL = BASICS_DISK ))
  fi
  print "\nTotal: about $(gb $SIZE_ALL) to download, using about $(gb $DISK_ALL) of disk space."
  [[ -z "$AI_PROBLEM" ]] && (( SAVED > 1000000 )) &&
    print "  An earlier model download stopped at $(gb $SAVED). If Ollama still has it, only the rest is downloaded."
fi
if [[ -n "$AI_PROBLEM" ]]; then
  print "\nAlso missing, but cannot be added now (the reason is below):"
  ai_rows
  print ""
fi
print "Free disk space: $(gb $FREE_HOME)"
(( SAME_DISK )) || print "Free space on the disk with the AATA folder: $(gb $FREE_HERE)"
MEMORY=$(sysctl -n hw.memsize 2>/dev/null)
MEMORY_GB=$(( ${MEMORY:-0} / 1073741824 ))
print "Memory: $MEMORY_GB GB"
if (( MEMORY_GB < 16 )); then
  print "  WARNING: $VERA needs about 8 GB of free memory. With less than 16 GB in total,"
  print "  its answers can be very slow or fail. Closing other programs helps."
fi
print ""

# ---- Ask once -----------------------------------------------------------------------------------

if (( NEED_BASICS )); then
  [[ -n "$BASICS_PROBLEM" ]] && fail "AATA cannot be set up now: no answer from $BASICS_PROBLEM.
There is no internet, or this network blocks it (some school networks do).
Nothing was installed. Connect to another network, then double-click the Start AATA file again."
  (( FREE_HERE < BASICS_DISK + SPARE )) && fail "There is too little free space. Even without the AI, AATA needs about $(gb $((BASICS_DISK + SPARE))) free,
and this disk has $(gb $FREE_HERE). Nothing was installed.
Free up some space, then double-click the Start AATA file again."
fi

ask() {  # sets ANSWER to one of the letters in $1. No answer at all counts as no.
  local reply
  while true; do
    printf '%s ' "Type a letter and press Return:"
    read -r reply || { print ""; ANSWER=n; return; }
    reply="${${reply// /}:l}"
    [[ "$reply" == yes ]] && reply=y
    [[ "$reply" == no ]] && reply=n
    [[ ${#reply} -eq 1 && "$1" == *"$reply"* ]] && { ANSWER="$reply"; return; }
  done
}

if [[ -n "$AI_PROBLEM" ]]; then
  print -r -- "$AI_PROBLEM"$'\n'
  if (( NEED_BASICS )); then
    print "Nothing has been installed. AATA can still be set up without its AI ($(gb $BASICS_SIZE) to download)."
    print "  B = set up AATA without the AI and start it\n  N = install nothing"
    ask bn
  else
    ANSWER=n
  fi
elif (( NEED_BASICS && NEED_AI )); then
  print "Nothing has been installed. What should AATA do?"
  print "  Y = download everything that is missing, then start AATA"
  print "  B = only the basics, without the AI ($(gb $BASICS_SIZE)), then start AATA\n  N = install nothing"
  ask ybn
elif (( NEED_BASICS )); then
  print "Nothing has been installed. Download what is missing?\n  Y = yes, then start AATA\n  N = install nothing"
  ask yn
else
  print "Nothing has been installed. Download what is missing?\n  Y = yes, then start AATA\n  N = no, start AATA without it"
  ask yn
fi

if [[ "$ANSWER" == n ]] && (( NEED_BASICS )); then
  print "\nNothing was installed, so AATA cannot start yet. Double-click the Start AATA file when you are ready."
  finish 0
fi
[[ "$ANSWER" == n && -n "${SETUP_LOCK:-}" ]] && zsystem flock -u $SETUP_LOCK  # nothing to install

# ---- Private Python -------------------------------------------------------------------------------

if (( NEED_PYTHON )); then
  mkdir -p "$RUNTIME_DIR/downloads" && cd "$RUNTIME_DIR" || fail "AATA could not make a folder for its downloads."
  part="downloads/$PYTHON_FILE.part"
  matches() { [[ -f "$part" && "$(shasum -a 256 "$part" | cut -d' ' -f1)" == "$PYTHON_SHA256" ]]; }
  print "\nDownloading Python ${INFO[PYTHON_VERSION]}..."
  if ! matches; then
    curl --fail --location --proto '=https' --retry 3 --connect-timeout 20 --continue-at - --progress-bar \
         --output "$part" "${INFO[PYTHON_BASE_URL]}/${PYTHON_FILE//+/%2B}" ||
      fail "The Python download did not finish. The part already downloaded is kept.
Check the internet connection, then double-click the Start AATA file again."
  fi
  if ! matches; then
    rm -f "${RUNTIME_DIR:?}/${part:?}"
    fail "The Python download was damaged or is not the expected file, so it was not used.
Double-click the Start AATA file again to download it again."
  fi
  rm -rf "${RUNTIME_DIR:?}/python-new" "${RUNTIME_DIR:?}/python"
  mkdir python-new && tar -xzf "$part" -C python-new && mv python-new/python python || fail "Python could not be unpacked."
  rm -rf "${RUNTIME_DIR:?}/python-new" "${RUNTIME_DIR:?}/${part:?}"
  PYTHON="$RUNTIME_DIR/python/bin/python3"
  "$PYTHON" -I "$SETUP_DIR/python_ok.py" >/dev/null 2>&1 || fail "The downloaded Python does not run on this Mac."
fi

start_aata
