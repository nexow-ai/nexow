# Finds a Qt 6 MSVC qmake.exe, for build.ps1 and build-zip.ps1 (dot-source this file).
# The same order as desktop\app\build.rs, plus the Qt Online Installer's default folder:
#
#   1. $env:QMAKE
#   2. $env:QT_ROOT_DIR\bin\qmake.exe   (CI's install-qt-action, aqt)
#   3. qmake.exe on PATH
#   4. C:\Qt\6.*\msvc*_64\bin\qmake.exe, newest first   (Qt Online Installer)
#
# Each candidate must answer `-query QT_VERSION` with 6.x. A MinGW Qt is skipped: Rust's MSVC
# toolchain cannot link it.

function Test-Qt6QMake([string]$QMake) {
  if (-not $QMake -or -not (Test-Path $QMake)) { return $false }
  # ...\6.10.3\<kit>\bin\qmake.exe: the kit folder (msvc2022_64, mingw_64, ...) names the compiler.
  $Kit = Split-Path (Split-Path (Split-Path $QMake) -Parent) -Leaf
  if ($Kit -like "mingw*" -or $Kit -like "llvm-mingw*") { return $false }
  try { $Version = & $QMake -query QT_VERSION 2>$null } catch { return $false }
  return ($LASTEXITCODE -eq 0 -and "$Version".Trim().StartsWith("6."))
}

function Find-Qt6QMake {
  $Candidates = @()
  if ($env:QMAKE) { $Candidates += $env:QMAKE }
  if ($env:QT_ROOT_DIR) { $Candidates += (Join-Path $env:QT_ROOT_DIR "bin\qmake.exe") }
  $OnPath = Get-Command qmake.exe -ErrorAction SilentlyContinue
  if ($OnPath) { $Candidates += $OnPath.Source }
  if (Test-Path "C:\Qt") {
    $Candidates += Get-ChildItem "C:\Qt" -Directory -Filter "6.*" -ErrorAction SilentlyContinue |
      Sort-Object { try { [version]$_.Name } catch { [version]"0.0" } } -Descending |
      ForEach-Object { Get-ChildItem $_.FullName -Directory -Filter "msvc*_64" -ErrorAction SilentlyContinue } |
      ForEach-Object { Join-Path $_.FullName "bin\qmake.exe" }
  }
  foreach ($QMake in $Candidates) {
    if (Test-Qt6QMake $QMake) { return (Resolve-Path $QMake).Path }
  }
  throw ("no Qt 6 (MSVC 64-bit) found. Install Qt 6.10 with the Qt Online Installer " +
    "(MSVC 2022 64-bit, plus Qt WebEngine, Qt WebChannel and Qt Positioning), or set " +
    "QMAKE to its bin\qmake.exe.")
}
