# Packages the release build of the desktop app as an UNSIGNED zip: Nexow.exe plus Qt 6
# (incl. Qt WebEngine's QtWebEngineProcess.exe and resources) and the MSVC runtime,
# deployed by windeployqt.
#
#   cargo build --release -p nexow-desktop      # from desktop\
#   pwsh desktop\packaging\windows\build-zip.ps1 [-Out <dir>]
#
# Writes <Out>\Nexow-windows-x64.zip (default: desktop\target\windows). Unsigned: Windows
# SmartScreen warns on first run until the build is signed with a code-signing cert.
param([string]$Out = "")

$ErrorActionPreference = "Stop"
$Desktop = (Resolve-Path (Join-Path $PSScriptRoot "..\..")).Path
if (-not $Out) { $Out = Join-Path $Desktop "target\windows" }
$Bin = Join-Path $Desktop "target\release\nexow-desktop.exe"
if (-not (Test-Path $Bin)) { throw "no release build at ${Bin}: run cargo build --release -p nexow-desktop" }

$QMake = if ($env:QMAKE) { $env:QMAKE } elseif ($env:QT_ROOT_DIR) { Join-Path $env:QT_ROOT_DIR "bin\qmake.exe" } else { (Get-Command qmake).Source }
$QtBin = Split-Path $QMake
$Deploy = Join-Path $QtBin "windeployqt.exe"
if (-not (Test-Path $Deploy)) { throw "windeployqt not found next to qmake ($QtBin)" }

$Dist = Join-Path $Out "Nexow"
if (Test-Path $Dist) { Remove-Item $Dist -Recurse -Force }
New-Item -ItemType Directory -Force -Path $Dist | Out-Null
Copy-Item $Bin (Join-Path $Dist "Nexow.exe")
Copy-Item (Join-Path $Desktop "packaging\icons\nexow.ico") (Join-Path $Dist "nexow.ico")

# Bundles the Qt DLLs, the QML modules the app imports, QtWebEngineProcess.exe and its
# resources, and the Visual C++ runtime.
& $Deploy --release --qmldir (Join-Path $Desktop "app\qml") --compiler-runtime (Join-Path $Dist "Nexow.exe")
if ($LASTEXITCODE -ne 0) { throw "windeployqt failed ($LASTEXITCODE)" }

$Zip = Join-Path $Out "Nexow-windows-x64.zip"
if (Test-Path $Zip) { Remove-Item $Zip -Force }
Compress-Archive -Path (Join-Path $Dist "*") -DestinationPath $Zip
Write-Host ("built {0} ({1:N0} MB)" -f $Zip, ((Get-Item $Zip).Length / 1MB))
