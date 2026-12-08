# Packages the release build of the desktop app as an UNSIGNED zip: Nexow.exe plus Qt 6
# (incl. Qt WebEngine's QtWebEngineProcess.exe and resources), deployed by windeployqt, and
# the Visual C++ runtime DLLs.
#
#   cargo build --release -p nexow-desktop      # from desktop\
#   powershell -ExecutionPolicy Bypass -File desktop\packaging\windows\build-zip.ps1 [-Out <dir>]
#
# (desktop\packaging\windows\build.ps1 does both steps, and finds Qt and bun for you.)
#
# Runs in Windows PowerShell 5.1 and PowerShell 7 alike. Writes <Out>\Nexow-windows-x64.zip
# (default: desktop\target\windows). Unsigned: Windows SmartScreen warns on first run until
# the build is signed with a code-signing cert.
param([string]$Out = "")

$ErrorActionPreference = "Stop"
. (Join-Path $PSScriptRoot "qt.ps1")

$Desktop = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $Out) { $Out = Join-Path $Desktop "target\windows" }
$Bin = Join-Path $Desktop "target\release\nexow-desktop.exe"
if (-not (Test-Path $Bin)) { throw "no release build at ${Bin}: run cargo build --release -p nexow-desktop" }

$QtBin = Split-Path (Find-Qt6QMake)
$Deploy = Join-Path $QtBin "windeployqt.exe"
if (-not (Test-Path $Deploy)) { throw "windeployqt not found next to qmake ($QtBin)" }

$Dist = Join-Path $Out "Nexow"
$Zip = Join-Path $Out "Nexow-windows-x64.zip"
# A Nexow running from the folder locks its DLLs, and clearing the folder would fail
# halfway with "access denied".
$Running = @(Get-Process -ErrorAction SilentlyContinue |
  Where-Object { $_.Path -and $_.Path.StartsWith("$Dist\", [System.StringComparison]::OrdinalIgnoreCase) })
if ($Running) {
  throw "Nexow is running from $Dist ($(($Running | Select-Object -ExpandProperty ProcessName -Unique) -join ', ')). Close it and package again."
}
# Clear both first: a failed run must not leave an older zip or a half-deployed folder
# that looks like a good build.
foreach ($Old in @($Dist, $Zip)) { if (Test-Path $Old) { Remove-Item $Old -Recurse -Force } }
New-Item -ItemType Directory -Force -Path $Dist | Out-Null
try {
  Copy-Item $Bin (Join-Path $Dist "Nexow.exe")
  Copy-Item (Join-Path $Desktop "packaging\icons\nexow.ico") (Join-Path $Dist "nexow.ico")

  # Bundles the Qt DLLs, the QML modules the app imports, and QtWebEngineProcess.exe and its
  # resources. DXC (dxcompiler.dll, dxil.dll) only serves Qt Quick's Direct3D 12 backend,
  # which the app does not use (Qt picks Direct3D 11). The Visual C++ runtime is copied
  # below instead: windeployqt's --compiler-runtime finds it only inside a Developer prompt
  # (VCINSTALLDIR), and even then ships the vc_redist installer rather than the DLLs.
  #
  # windeployqt reports progress and warnings on stderr. Windows PowerShell 5.1 turns any
  # stderr line of a native command into a terminating error under "Stop", so only its exit
  # code decides here.
  $ErrorActionPreference = "Continue"
  & $Deploy --release --qmldir (Join-Path $Desktop "app\qml") --no-compiler-runtime `
    --no-system-dxc-compiler (Join-Path $Dist "Nexow.exe") 2>&1 | ForEach-Object { "$_" }
  $DeployExit = $LASTEXITCODE
  $ErrorActionPreference = "Stop"
  if ($DeployExit -ne 0) { throw "windeployqt failed ($DeployExit)" }

  # The Visual C++ runtime, app-local (next to Nexow.exe and QtWebEngineProcess.exe), so the
  # zip runs on a PC that never installed it. Taken from the newest MSVC redist folder of the
  # Visual Studio (or Build Tools) that has the C++ tools, the one the build linked against.
  $VsWhere = Join-Path ${env:ProgramFiles(x86)} "Microsoft Visual Studio\Installer\vswhere.exe"
  $Vs = if (Test-Path $VsWhere) {
    & $VsWhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
  }
  $Crt = if ($Vs) {
    Get-ChildItem (Join-Path $Vs "VC\Redist\MSVC") -Directory -ErrorAction SilentlyContinue |
      Where-Object { $_.Name -match '^\d+(\.\d+)+$' } |
      Sort-Object { [version]$_.Name } -Descending |
      ForEach-Object { Get-ChildItem (Join-Path $_.FullName "x64") -Directory -Filter "Microsoft.VC*.CRT" -ErrorAction SilentlyContinue } |
      Select-Object -First 1
  }
  if (-not $Crt) { throw "no Visual C++ runtime (VC\Redist\MSVC\<version>\x64\Microsoft.VC*.CRT) in Visual Studio at '$Vs'" }
  Copy-Item (Join-Path $Crt.FullName "*.dll") $Dist
  Write-Host "Visual C++ runtime: $($Crt.FullName)"

  foreach ($Needed in @("Qt6Core.dll", "Qt6WebEngineCore.dll", "QtWebEngineProcess.exe", "vcruntime140.dll", "msvcp140.dll")) {
    if (-not (Test-Path (Join-Path $Dist $Needed))) { throw "windeployqt left out $Needed" }
  }
} catch {
  Remove-Item $Dist -Recurse -Force -ErrorAction SilentlyContinue
  throw
}

Compress-Archive -Path (Join-Path $Dist "*") -DestinationPath $Zip
Write-Host ("built {0} ({1:N0} MB)" -f $Zip, ((Get-Item $Zip).Length / 1MB))
