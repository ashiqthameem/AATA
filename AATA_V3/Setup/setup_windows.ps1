# AATA's setup and start on Windows. Run by "Start AATA (Windows).bat" and App\start_aata.bat.
#
# It looks first, shows one summary, asks once, and only then downloads. It never changes this
# computer's own Python, PATH, PowerShell policy or security settings, and needs no administrator
# rights. The steps shared with the Mac are in aata_setup.py. setup_mac.sh follows the same steps
# in the same order: change both together.
#
# Written for Windows PowerShell 5.1, which every Windows 10 and 11 has. Keep this file plain ASCII.
# An exit code other than 0 makes the .bat file keep its window open so the text can be read.

$SetupDir = $PSScriptRoot
$ProjectDir = Split-Path -Parent $SetupDir
$RootDir = Split-Path -Parent $ProjectDir
$AppDir = Join-Path $ProjectDir 'App'
$RuntimeDir = Join-Path $ProjectDir 'Runtime'
$Shared = Join-Path $SetupDir 'aata_setup.py'
$StartOptions = @($args)
$Curl = Join-Path $env:SystemRoot 'System32\curl.exe'
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
Remove-Item Env:PYTHONHOME, Env:PYTHONPATH -ErrorAction SilentlyContinue
$env:PIP_USER = '0'

function Stop-Setup([string]$Text) { Write-Host ''; Write-Host $Text; exit 1 }
function Format-Size([double]$Bytes) {
    if ($Bytes -lt 1e9) { return ('{0:0} MB' -f ($Bytes / 1e6)) }
    return ('{0:0.0} GB' -f ($Bytes / 1e9))
}
function Write-Row([string]$Name, [string]$State, [string]$Note) { Write-Host ('  {0,-24} {1,-9} {2}' -f $Name, $State, $Note) }

$Info = @{}
foreach ($line in Get-Content -LiteralPath (Join-Path $SetupDir 'downloads.txt')) {
    if ($line -match '^([A-Z0-9_]+)=(.*)$') { $Info[$Matches[1]] = $Matches[2].Trim() }
}

# ---- Look: nothing in this part downloads or installs anything --------------------------------

Write-Host 'AATA V-8'
Write-Host 'Checking this computer. Nothing is downloaded yet.'
Write-Host ''

foreach ($folder in @($ProjectDir, $AppDir)) {
    $test = Join-Path $folder '.aata-write-test'
    try {
        [System.IO.File]::WriteAllText($test, '')
        [System.IO.File]::Delete($test)
    } catch {
        Stop-Setup "AATA cannot save files in its own folder:`n  $RootDir`nMove the whole AATA folder to your Documents folder, then double-click the Start AATA file there."
    }
}
if ($RootDir.Length -gt 120) {
    Stop-Setup "AATA's folder is inside too many folders for Windows:`n  $RootDir`nMove the whole AATA folder to your Documents folder, then double-click the Start AATA file there."
}
if ($RootDir.Contains(';')) {
    Stop-Setup "A folder name in AATA's path has a ; in it, and Python cannot work there:`n  $RootDir`nRename that folder without the ; and double-click the Start AATA file again."
}
if (-not (Test-Path -LiteralPath $Curl) -or -not (Test-Path -LiteralPath $Tar)) {
    Stop-Setup 'This Windows is too old for AATA. It needs Windows 10 (version 1803) or newer.'
}

# The "python" and "py" commands are never run by name: without a real Python they can open the
# Microsoft Store or install one. Only python.exe files that really exist are tried.
function Get-PythonCandidates {
    Join-Path $RuntimeDir 'python\python.exe'
    foreach ($hive in 'HKCU:\Software\Python', 'HKLM:\Software\Python') {
        foreach ($key in Get-Item -Path "$hive\*\*\InstallPath" -ErrorAction SilentlyContinue) {
            $exe = $key.GetValue('ExecutablePath')
            if ($exe) { $exe } elseif ($key.GetValue('')) { Join-Path $key.GetValue('') 'python.exe' }
        }
    }
    $patterns = @(
        "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe",
        "$env:LOCALAPPDATA\Python\pythoncore-3*\python.exe",
        "$env:ProgramFiles\Python3*\python.exe",
        # A Python really installed from the Microsoft Store has its own folder here.
        "$env:LOCALAPPDATA\Microsoft\WindowsApps\PythonSoftwareFoundation.Python.3*\python.exe",
        # Tools that keep their Pythons in their own folder, often not in PATH: conda, uv, pyenv.
        "$env:USERPROFILE\*conda3\python.exe",
        "$env:USERPROFILE\*forge3\python.exe",
        "$env:LOCALAPPDATA\*conda3\python.exe",
        "$env:ProgramData\*conda3\python.exe",
        "$env:ProgramData\*forge3\python.exe",
        "$env:APPDATA\uv\python\cpython-3*\python.exe",
        "$env:USERPROFILE\.pyenv\pyenv-win\versions\3*\python.exe"
    )
    foreach ($pattern in $patterns) { Get-ChildItem -Path $pattern -ErrorAction SilentlyContinue | ForEach-Object { $_.FullName } }
    foreach ($folder in ($env:PATH -split ';')) { if ($folder) { $folder.Trim('"').TrimEnd('\') + '\python.exe' } }
}

$Python = $null
$PythonVersion = ''
$Unsuitable = ''
foreach ($exe in Get-PythonCandidates) {
    if ($exe -match '\\WindowsApps\\python[^\\]*\.exe$') { continue }  # the Microsoft Store stand-in
    if (-not (Test-Path -LiteralPath $exe -ErrorAction SilentlyContinue)) { continue }
    # A program that cannot be started leaves the last exit code as it was, so set a failing one first.
    $global:LASTEXITCODE = 1
    $found = ''
    try { $found = & $exe -I (Join-Path $SetupDir 'python_ok.py') 2>$null } catch { continue }
    if ($LASTEXITCODE -eq 0 -and $found) { $Python = $exe; $PythonVersion = "$found"; break }
    if ($found -and -not $Unsuitable -and -not $exe.StartsWith($RuntimeDir)) { $Unsuitable = "$found" }
}

$NeedPython = -not $Python
$NeedPackages = $true
if ($Python) {
    & $Python $Shared packages-ready @StartOptions
    $NeedPackages = $LASTEXITCODE -ne 0
    & $Python $Shared check-ports
    if ($LASTEXITCODE -ne 0) { exit 1 }
} else {
    $busy = @()
    foreach ($port in 8000, 5500) {
        $client = New-Object System.Net.Sockets.TcpClient
        try { $client.Connect('127.0.0.1', $port); $busy += $port } catch { } finally { $client.Close() }
    }
    if ($busy.Count) {
        Stop-Setup "AATA cannot start because another program is using port $($busy -join ' and ') (a number AATA needs on this computer).`nAATA does not close other programs, and nothing was downloaded. What to do:`n  1. Close any other AATA window.`n  2. If that does not help, restart the computer.`nThen double-click the Start AATA file again."
    }
}

$OllamaApi = 'http://127.0.0.1:11434'
if ($env:OLLAMA_URL) { $OllamaApi = $env:OLLAMA_URL.TrimEnd('/') }
$ModelList = ((& $Curl --silent --fail --noproxy '*' --max-time 5 "$OllamaApi/api/tags" 2>$null) -join '') -replace '\s', ''
$OllamaFound = [bool]$ModelList
$OllamaPlaces = @("$env:LOCALAPPDATA\Programs\Ollama\ollama.exe")
foreach ($folder in ($env:PATH -split ';')) { if ($folder) { $OllamaPlaces += $folder.Trim('"').TrimEnd('\') + '\ollama.exe' } }
foreach ($exe in $OllamaPlaces) { if (Test-Path -LiteralPath $exe -ErrorAction SilentlyContinue) { $OllamaFound = $true } }

$ModelStore = "$env:USERPROFILE\.ollama\models"
if ($env:OLLAMA_MODELS) { $ModelStore = $env:OLLAMA_MODELS }
function Test-Model([string]$Name) {
    if ($ModelList) { return $ModelList.Contains('"name":"' + $Name + '"') }
    # Ollama writes this file only when the whole model has arrived.
    $parts = $Name.Split(':')
    return Test-Path -LiteralPath "$ModelStore\manifests\registry.ollama.ai\library\$($parts[0])\$($parts[-1])"
}

# A model the person chose themselves is theirs to download.
$Sage = $Info.SAGE_MODEL; if ($env:AATA_SAGE_MODEL) { $Sage = $env:AATA_SAGE_MODEL }
$Vera = $Info.VERA_MODEL; if ($env:AATA_VERA_MODEL) { $Vera = $env:AATA_VERA_MODEL }
$Missing = @()
if ($Sage -eq $Info.SAGE_MODEL -and -not (Test-Model $Sage)) { $Missing += $Sage }
if ($Vera -eq $Info.VERA_MODEL -and -not (Test-Model $Vera)) { $Missing += $Vera }

$NeedOllama = -not $OllamaFound
$AiProblem = ''
$CannotAddAi = ''
if ($NeedOllama -and [Environment]::OSVersion.Version.Build -lt 19045) {
    $AiProblem = 'Ollama needs Windows 10 version 22H2 or newer, and this Windows is older. AATA itself still works.'
    $CannotAddAi = 'The AI needs Windows 10 version 22H2 or newer.'
}
$NeedBasics = $NeedPython -or $NeedPackages
$NeedAi = $NeedOllama -or $Missing.Count -gt 0
$Answer = ''

function Start-Aata {
    $list = @($StartOptions) + @('--models', $Sage, $Vera)
    if ($NeedPackages) { $list += '--install-packages' }
    if ($Answer -eq 'y') {
        if ($NeedOllama) { $list += @('--install-ollama', $Info.OLLAMA_WIN_URL) }
        if ($Missing.Count) { $list += '--pull'; $list += $Missing }
    }
    # Windows PowerShell drops an empty argument, so this is only added when there is a reason.
    if ($CannotAddAi) { $list += @('--cannot-add-ai', $CannotAddAi) }
    $global:LASTEXITCODE = 1
    try { & $Python $Shared go @list }
    catch { Stop-Setup "Windows did not let AATA's Python start. The reason it gave:`n  $_" }
    exit $LASTEXITCODE
}

if (-not $NeedBasics -and -not $NeedAi) {
    Write-Host 'Everything AATA needs is already here.'
    Start-Aata
}

# One setup at a time for this folder. Windows lets go of the name when this window closes.
$SetupLock = New-Object System.Threading.Mutex($false, ('Local\AATA-setup-' + $RootDir.ToLowerInvariant().Replace('\', '/')))
try { $Alone = $SetupLock.WaitOne(0) } catch [System.Threading.AbandonedMutexException] { $Alone = $true }
if (-not $Alone) { Stop-Setup 'AATA is already being set up in another window. Use that window; you can close this one.' }

# ---- Can the missing things be downloaded? ----------------------------------------------------

function Test-Site([string]$Url) {
    & $Curl --silent --output NUL --head --location --proto '=https' --max-time 15 $Url
    return $LASTEXITCODE -eq 0
}
$NoAnswer = @()
if ($NeedPython -and -not (Test-Site 'https://github.com')) { $NoAnswer += 'github.com' }
if ($NeedPackages -and -not (Test-Site 'https://pypi.org/simple/pip/')) { $NoAnswer += 'pypi.org' }
$BasicsProblem = $NoAnswer -join ' and '

$OllamaSize = [double]$Info.OLLAMA_WIN_SIZE
if ($NeedAi -and -not $AiProblem) {
    $NoAnswer = @()
    if ($NeedOllama) {
        $headers = & $Curl --silent --head --location --proto '=https' --max-time 20 $Info.OLLAMA_WIN_URL
        if ($LASTEXITCODE -ne 0) { $NoAnswer += 'ollama.com' }
        else {
            foreach ($line in $headers) {
                if ($line -match '^content-length:\s*(\d{7,})\s*$') { $OllamaSize = [double]$Matches[1] }
            }
        }
    }
    if ($Missing.Count -and -not (Test-Site 'https://registry.ollama.ai/v2/')) { $NoAnswer += 'registry.ollama.ai' }
    if ($NoAnswer.Count) {
        $AiProblem = "The AI cannot be downloaded now: no answer from $($NoAnswer -join ' and ').`nThere is no internet, or this network blocks it (some school networks do)."
    }
}

# ---- Sizes, disk space and memory --------------------------------------------------------------

$Chip = 'X64'
if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64' -or $env:PROCESSOR_ARCHITEW6432 -eq 'ARM64') { $Chip = 'ARM' }
$PythonFile = $Info["PYTHON_WIN_${Chip}_FILE"]
$PythonSha256 = $Info["PYTHON_WIN_${Chip}_SHA256"]
$PythonSize = [double]$Info["PYTHON_WIN_${Chip}_SIZE"]
$ModelSize = @{}
$ModelSize[$Info.SAGE_MODEL] = [double]$Info.SAGE_SIZE
$ModelSize[$Info.VERA_MODEL] = [double]$Info.VERA_SIZE
[double]$BasicsSize = 0; [double]$BasicsDisk = 0; [double]$AiSize = 0; [double]$AiDisk = 0; [double]$AiHere = 0
if ($NeedPython) { $BasicsSize += $PythonSize; $BasicsDisk += $PythonSize + [double]$Info.PYTHON_DISK }
if ($NeedPackages) { $BasicsSize += [double]$Info.PACKAGES_SIZE; $BasicsDisk += [double]$Info.PACKAGES_DISK }
if ($NeedOllama) { $AiSize += $OllamaSize; $AiDisk += [double]$Info.OLLAMA_WIN_DISK; $AiHere += $OllamaSize }
foreach ($model in $Missing) { $AiSize += $ModelSize[$model]; $AiDisk += $ModelSize[$model] }
# What a stopped model download already saved takes no new space. Ollama notes it in these files.
[double]$Saved = 0
if ($Missing.Count) {
    foreach ($file in Get-ChildItem -LiteralPath "$ModelStore\blobs" -Filter '*-partial-*' -ErrorAction SilentlyContinue) {
        if ((Get-Content -LiteralPath $file.FullName -Raw -ErrorAction SilentlyContinue) -match '"Completed":\s*(\d+)') { $Saved += [double]$Matches[1] }
    }
    $Saved = [math]::Min($Saved, $AiDisk)
}

# AATA's folder can be on another disk than the user folder, where Ollama keeps the models.
function Get-Free([string]$Path) {
    try { return [double](New-Object System.IO.DriveInfo ([System.IO.Path]::GetPathRoot($Path))).AvailableFreeSpace }
    catch { return [double]::PositiveInfinity }  # a network folder: Windows does not say
}
$FreeHere = Get-Free $AppDir
$FreeHome = Get-Free $env:USERPROFILE
$Spare = [double]$Info.SPARE_DISK
$SameDisk = [System.IO.Path]::GetPathRoot($AppDir) -eq [System.IO.Path]::GetPathRoot($env:USERPROFILE)
# The Ollama installer is downloaded to AATA's folder first.
$NeedHome = $AiDisk - $Saved + $Spare
$NeedHere = $BasicsDisk + $AiHere + $Spare
if ($SameDisk) { $NeedHome += $BasicsDisk + $AiHere }
if ($NeedAi -and -not $AiProblem) {
    if ($FreeHome -lt $NeedHome) {
        $AiProblem = "Too little free space for the AI: it needs about $(Format-Size $NeedHome) free, and this computer has $(Format-Size $FreeHome)."
    } elseif ($NeedOllama -and $FreeHere -lt $NeedHere) {
        $AiProblem = "Too little free space for the AI: the disk with the AATA folder needs about $(Format-Size $NeedHere) free, and it has $(Format-Size $FreeHere)."
    }
}

Write-Host 'Already on this computer, and will be used:'
if (-not $NeedPython) { Write-Row 'Python' 'ready' "version $PythonVersion" }
if (-not $NeedPackages) { Write-Row "AATA's packages" 'ready' '' }
if (-not $NeedOllama) { Write-Row 'Ollama' 'ready' 'runs the AI on this computer' }
foreach ($model in @($Sage, $Vera)) {
    if ($Missing -contains $model) { continue }
    if (Test-Model $model) { Write-Row "AI model $model" 'ready' '' }
    else { Write-Row "AI model $model" 'your own' 'you chose it, so AATA does not download it' }
}
if ($NeedPython -and $NeedPackages -and $NeedOllama -and $Missing.Count -eq 2) { Write-Host '  (nothing yet)' }
Write-Host ''
if ($NeedPython -and $Unsuitable) {
    Write-Host "Python $Unsuitable was found, but AATA cannot use it: it needs a normal 64-bit 3.12 to 3.15. Yours is not changed."
    Write-Host ''
}
function Write-AiRows {
    if ($NeedOllama) { Write-Row 'Ollama' (Format-Size $OllamaSize) 'from ollama.com, installed for your user only' }
    foreach ($model in $Missing) {
        $use = 'deeper answers'; if ($model -eq $Sage) { $use = 'quick answers' }
        Write-Row "AI model $model" (Format-Size $ModelSize[$model]) $use
    }
}
if ($NeedBasics -or -not $AiProblem) {
    Write-Host 'Missing:'
    if ($NeedPython) { Write-Row "Python $($Info.PYTHON_VERSION)" (Format-Size $PythonSize) "from github.com, kept inside AATA's folder" }
    if ($NeedPackages) { Write-Row "AATA's packages" (Format-Size $Info.PACKAGES_SIZE) "from pypi.org, kept inside AATA's folder" }
    $SizeAll = $BasicsSize; $DiskAll = $BasicsDisk
    if (-not $AiProblem) { Write-AiRows; $SizeAll += $AiSize; $DiskAll += $AiDisk + $AiHere }
    Write-Host ''
    Write-Host "Total: about $(Format-Size $SizeAll) to download, using about $(Format-Size $DiskAll) of disk space."
    if (-not $AiProblem -and $Saved -gt 1e6) {
        Write-Host "  An earlier model download stopped at $(Format-Size $Saved). If Ollama still has it, only the rest is downloaded."
    }
}
if ($AiProblem) {
    Write-Host ''
    Write-Host 'Also missing, but cannot be added now (the reason is below):'
    Write-AiRows
    Write-Host ''
}
Write-Host "Free disk space: $(Format-Size $FreeHome)"
if (-not $SameDisk) { Write-Host "Free space on the disk with the AATA folder: $(Format-Size $FreeHere)" }
# Windows reports a little less than what is built in, so 16 GB shows as 15.7: round it.
$MemoryGb = [math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
Write-Host "Memory: $MemoryGb GB"
if ($MemoryGb -lt 16) {
    Write-Host "  WARNING: $Vera needs about 8 GB of free memory. With less than 16 GB in total,"
    Write-Host '  its answers can be very slow or fail. Closing other programs helps.'
}
Write-Host ''

# ---- Ask once -----------------------------------------------------------------------------------

if ($NeedBasics) {
    if ($BasicsProblem) {
        Stop-Setup "AATA cannot be set up now: no answer from $BasicsProblem.`nThere is no internet, or this network blocks it (some school networks do).`nNothing was installed. Connect to another network, then double-click the Start AATA file again."
    }
    if ($FreeHere -lt $BasicsDisk + $Spare) {
        Stop-Setup "There is too little free space. Even without the AI, AATA needs about $(Format-Size ($BasicsDisk + $Spare)) free,`nand this disk has $(Format-Size $FreeHere). Nothing was installed.`nFree up some space, then double-click the Start AATA file again."
    }
}

function Read-Answer([string]$Letters) {  # no answer at all counts as no
    for ($try = 0; $try -lt 20; $try++) {
        $reply = "$(Read-Host 'Type a letter and press Enter')".Trim().ToLowerInvariant()
        if ($reply -eq 'yes') { $reply = 'y' }
        if ($reply -eq 'no') { $reply = 'n' }
        if ($reply.Length -eq 1 -and $Letters.Contains($reply)) { return $reply }
    }
    return 'n'
}

$Basics = Format-Size $BasicsSize
if ($AiProblem) {
    Write-Host $AiProblem
    Write-Host ''
    $Answer = 'n'
    if ($NeedBasics) {
        Write-Host "Nothing has been installed. AATA can still be set up without its AI ($Basics to download)."
        Write-Host '  B = set up AATA without the AI and start it'
        Write-Host '  N = install nothing'
        $Answer = Read-Answer 'bn'
    }
} elseif ($NeedBasics -and $NeedAi) {
    Write-Host 'Nothing has been installed. What should AATA do?'
    Write-Host '  Y = download everything that is missing, then start AATA'
    Write-Host "  B = only the basics, without the AI ($Basics), then start AATA"
    Write-Host '  N = install nothing'
    $Answer = Read-Answer 'ybn'
} else {
    Write-Host 'Nothing has been installed. Download what is missing?'
    Write-Host '  Y = yes, then start AATA'
    if ($NeedBasics) { Write-Host '  N = install nothing' } else { Write-Host '  N = no, start AATA without it' }
    $Answer = Read-Answer 'yn'
}

if ($Answer -eq 'n' -and $NeedBasics) {
    Stop-Setup 'Nothing was installed, so AATA cannot start yet. Double-click the Start AATA file when you are ready.'
}

if ($Answer -eq 'n') { $SetupLock.ReleaseMutex() }  # nothing to install

# ---- Private Python -------------------------------------------------------------------------------

if ($NeedPython) {
    $null = New-Item -ItemType Directory -Force -Path (Join-Path $RuntimeDir 'downloads')
    # Short names from inside this folder: curl and tar cannot open every non-English path.
    Set-Location -LiteralPath $RuntimeDir
    $part = "downloads\$PythonFile.part"
    function Test-Download {
        (Test-Path -LiteralPath $part) -and ((Get-FileHash -LiteralPath $part -Algorithm SHA256).Hash -eq $PythonSha256)
    }
    Write-Host ''
    Write-Host "Downloading Python $($Info.PYTHON_VERSION)..."
    if (-not (Test-Download)) {
        & $Curl --fail --location --proto '=https' --retry 3 --connect-timeout 20 --continue-at - --progress-bar --output $part "$($Info.PYTHON_BASE_URL)/$($PythonFile.Replace('+', '%2B'))"
        if ($LASTEXITCODE -ne 0) {
            Stop-Setup "The Python download did not finish. The part already downloaded is kept.`nCheck the internet connection, then double-click the Start AATA file again."
        }
    }
    if (-not (Test-Download)) {
        Remove-Item -LiteralPath $part -ErrorAction SilentlyContinue
        Stop-Setup "The Python download was damaged or is not the expected file, so it was not used.`nDouble-click the Start AATA file again to download it again."
    }
    # Antivirus or a school's app rules can stop any of these steps, so each one is checked.
    try {
        foreach ($old in 'python-new', 'python') {
            $path = Join-Path $RuntimeDir $old
            if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force -ErrorAction Stop }
        }
        $null = New-Item -ItemType Directory -Path 'python-new' -ErrorAction Stop
        $global:LASTEXITCODE = 1
        & $Tar -xzf $part -C python-new
        if ($LASTEXITCODE -ne 0) { throw 'The file could not be unpacked.' }
        Move-Item -LiteralPath 'python-new\python' -Destination 'python' -ErrorAction Stop
    } catch {
        Stop-Setup "Python could not be put in AATA's folder. The reason Windows gave:`n  $_`nAntivirus may still be checking the new files. Wait a minute, then double-click the Start AATA file again."
    }
    Remove-Item -LiteralPath 'python-new', $part -Recurse -ErrorAction SilentlyContinue
    $Python = Join-Path $RuntimeDir 'python\python.exe'
    $reason = ''
    $global:LASTEXITCODE = 1
    try { $null = & $Python -I (Join-Path $SetupDir 'python_ok.py') } catch { $reason = "`n  $_" }
    if ($LASTEXITCODE -ne 0) {
        Stop-Setup "The downloaded Python does not run on this computer.$reason`nWindows security or a school's app rules may be blocking it."
    }
}

Start-Aata
