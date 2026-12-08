# Builds and packages the Windows desktop app in one step, from any folder:
#
#   powershell -ExecutionPolicy Bypass -File desktop\packaging\windows\build.ps1 [-Out <dir>]
#
# Checks what the build needs before starting (MSVC, Rust, bun, Qt 6 with WebEngine), finds Qt
# and bun even when they are not on PATH, then runs `bun install` (only when node_modules is
# missing), `cargo build --release -p nexow-desktop` and build-zip.ps1. Runs in Windows
# PowerShell 5.1 and PowerShell 7 alike.
#
# The result is desktop\target\windows\Nexow-windows-x64.zip, unzipped next to it in
# desktop\target\windows\Nexow\ (run Nexow.exe from there: target\release\nexow-desktop.exe
# has no Qt next to it).
param([string]$Out = "")

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "qt.ps1")

$Desktop = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
$Repo = Split-Path $Desktop

function Step([string]$Text) { Write-Host "==> $Text" -ForegroundColor Cyan }

# Runs a native command; only its exit code decides (Windows PowerShell 5.1 would otherwise
# stop at the first progress line a tool such as cargo writes to stderr).
function Invoke-Native([string]$What, [scriptblock]$Command) {
  $ErrorActionPreference = "Continue"
  & $Command 2>&1 | ForEach-Object { "$_" }
  $Exit = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  if ($Exit -ne 0) { throw "$What failed (exit code $Exit)" }
}

# --- Prerequisites -------------------------------------------------------------------------

Step "Checking prerequisites"

$VsWhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
$Vs = if (Test-Path $VsWhere) {
  & $VsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
}
if (-not $Vs) {
  throw ("Microsoft's C++ compiler is missing. Install Visual Studio 2022 Build Tools with the " +
    "'Desktop development with C++' workload: winget install Microsoft.VisualStudio.2022.BuildTools")
}
Write-Host "    MSVC   $Vs"

if (-not (Get-Command rustup -ErrorAction SilentlyContinue)) {
  $Cargo = Join-Path $env:USERPROFILE ".cargo\bin"
  if (Test-Path (Join-Path $Cargo "rustup.exe")) { $env:Path = "$Cargo;$env:Path" }
  else { throw "Rust is missing. Install it from https://rustup.rs (the default x86_64-pc-windows-msvc toolchain)." }
}

# The bun the build runs. desktop\app\build.rs looks for it too; BUN tells it which one we found.
$Bun = $null
if ($env:BUN -and (Test-Path $env:BUN)) { $Bun = $env:BUN }
if (-not $Bun) { $Bun = (Get-Command bun.exe -ErrorAction SilentlyContinue).Source }
if (-not $Bun) {
  $Bun = @(
    (Join-Path $env:USERPROFILE ".bun\bin\bun.exe"),
    (Join-Path $env:APPDATA "npm\node_modules\bun\bin\bun.exe")
  ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $Bun) { throw "bun is missing. Install it: powershell -c `"irm bun.sh/install.ps1 | iex`"" }
$env:BUN = $Bun
Write-Host ("    bun    {0} ({1})" -f $Bun, (& $Bun --version))

# Qt: cxx-qt's own build scripts find Qt only through QMAKE or qmake on PATH, and Nexow.exe
# needs Qt's DLLs on PATH for `cargo run`. Set both for this build.
$QMake = Find-Qt6QMake
$QtBin = Split-Path $QMake
$QtVersion = "$(& $QMake -query QT_VERSION)".Trim()
$env:QMAKE = $QMake
$env:QT_ROOT_DIR = Split-Path $QtBin
if (-not (($env:Path -split ";") -contains $QtBin)) { $env:Path = "$QtBin;$env:Path" }
$Missing = @("Qt6WebEngineCore.dll", "Qt6WebEngineQuick.dll", "Qt6WebChannel.dll", "Qt6Positioning.dll", "QtWebEngineProcess.exe") |
  Where-Object { -not (Test-Path (Join-Path $QtBin $_)) }
if ($Missing) {
  throw ("Qt $QtVersion at $($env:QT_ROOT_DIR) lacks $($Missing -join ', '). In the Qt Maintenance Tool, " +
    "under Qt $QtVersion > Additional Libraries, tick Qt WebEngine, Qt WebChannel and Qt Positioning.")
}
Write-Host "    Qt     $QtVersion ($($env:QT_ROOT_DIR))"

# --- Build ---------------------------------------------------------------------------------

if (-not (Test-Path (Join-Path $Repo "node_modules\jiti\lib\jiti-cli.mjs"))) {
  Step "Installing JS dependencies (bun install)"
  # `bun install` runs `nuxt prepare`, which needs these set; placeholders do (as in CI).
  if (-not $env:NUXT_PUBLIC_SUPABASE_URL) { $env:NUXT_PUBLIC_SUPABASE_URL = "http://localhost:54321" }
  if (-not $env:NUXT_PUBLIC_SUPABASE_KEY) { $env:NUXT_PUBLIC_SUPABASE_KEY = "placeholder" }
  Push-Location $Repo
  try { Invoke-Native "bun install" { & $Bun install --frozen-lockfile } } finally { Pop-Location }
}

Push-Location $Desktop
try {
  Step "Installing the pinned Rust toolchain (rust-toolchain.toml)"
  Invoke-Native "rustup toolchain install" { rustup toolchain install }

  Step "Building (cargo build --release -p nexow-desktop)"
  Invoke-Native "cargo build" { cargo build --release -p nexow-desktop }
} finally { Pop-Location }

Step "Packaging (windeployqt + zip)"
& (Join-Path $PSScriptRoot "build-zip.ps1") -Out $Out

$Dist = if ($Out) { Join-Path $Out "Nexow" } else { Join-Path $Desktop "target\windows\Nexow" }
Write-Host ""
Write-Host "Done. Run $(Join-Path $Dist 'Nexow.exe')" -ForegroundColor Green
