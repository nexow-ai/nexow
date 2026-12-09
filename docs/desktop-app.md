# Desktop app

The Nexow desktop app is the Nexow web app (`x.nexow.ai`) in its own native window, built with
Qt 6 and Rust. It keeps you signed in between launches, grants the microphone, camera, screen
capture and notifications to Nexow only, opens outside links in your browser, and saves downloads
to your Downloads folder. It runs as one window per user: opening it again brings that window to
the front. The source is in `desktop/`.

Settings → This device offers it to desktop visitors (Download for macOS / Windows / Linux) and
hides the offer inside the app itself.

## Where the downloads live

Visitors download from the public repo
[`nexow-ai/nexow-desktop`](https://github.com/nexow-ai/nexow-desktop/releases). It holds release
files only; the source stays in this private repo. These links always serve the newest release,
so they never change:

| Platform | File | Link |
|---|---|---|
| macOS (Apple Silicon) | `Nexow-macos-arm64.dmg` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-macos-arm64.dmg` |
| Windows (64-bit) | `Nexow-windows-x64.zip` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-windows-x64.zip` |
| Linux (x86_64) | `Nexow-x86_64.AppImage` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-x86_64.AppImage` |

The file names must stay exactly these: the links and the Settings buttons depend on them.

## Building

Normally CI builds all three (`.github/workflows/desktop.yml`, on a `desktop-v*` tag). When CI
can't run, build each one on its own operating system: a macOS build needs a Mac, a Windows build
a Windows PC. Cross-compiling isn't an option, because Qt WebEngine on Windows needs Microsoft's
compiler and macOS needs Apple's SDK.

### What every platform needs

- **The source:** a clone of this repo, on a branch that has `desktop/`.
- **Rust:** from [rustup.rs](https://rustup.rs). The build uses the version pinned in
  `desktop/rust-toolchain.toml`; if cargo says it isn't installed, run `rustup toolchain install`
  in `desktop/`.
- **Bun:** from [bun.sh](https://bun.sh). The build uses it to embed the widget sandbox from
  `app/widgets/sandbox.ts`, so run `bun install` in the repo root first.
- **Qt 6.10:** from the [Qt Online Installer](https://www.qt.io/download-qt-installer) (a free Qt
  account). Under **Qt 6.10.x**, pick your platform's build, and under **Additional Libraries**
  tick **Qt WebEngine**, **Qt WebChannel** and **Qt Positioning**.

If `.env` isn't unlocked on that machine (it's encrypted with git-crypt), `bun install` still
works with two placeholder values set first:

```
NUXT_PUBLIC_SUPABASE_URL=http://localhost:54321
NUXT_PUBLIC_SUPABASE_KEY=placeholder
```

The build finds Qt through the `QMAKE` environment variable. Point it at the `qmake` inside the Qt
you installed (paths below assume the default `~/Qt` / `C:\Qt` and Qt 6.10.2; adjust to yours).

### macOS

1. Install Apple's command-line tools: `xcode-select --install`.
2. Install Rust, Bun and Qt 6.10 (choose **macOS** under Qt 6.10.x).
3. In the repo:

   ```
   bun install
   cd desktop
   export QMAKE=~/Qt/6.10.2/macos/bin/qmake
   cargo build --release -p nexow-desktop
   packaging/macos/build-dmg.sh
   ```

4. The result is `desktop/target/macos/Nexow-macos-arm64.dmg` on an Apple Silicon Mac. (On an Intel
   Mac it's named `Nexow-macos-x86_64.dmg`; the Settings link points at the arm64 file.)

To try it, open the dmg and drag Nexow to Applications. The build isn't signed, so the first time
macOS refuses to open it: right-click Nexow and choose **Open**, then **Open** again.

### Windows

1. Install **Visual Studio 2022 Build Tools** with the **Desktop development with C++** workload
   (Microsoft's compiler and the Windows SDK).
2. Install Rust (the default `x86_64-pc-windows-msvc` toolchain), Bun
   (`powershell -c "irm bun.sh/install.ps1 | iex"`) and Qt 6.10 (choose **MSVC 2022 64-bit** under
   Qt 6.10.x, in the default `C:\Qt`).
3. In the repo, in PowerShell (Windows PowerShell 5.1 or PowerShell 7):

   ```
   powershell -ExecutionPolicy Bypass -File desktop\packaging\windows\build.ps1
   ```

   It checks the compiler, Rust, Bun and Qt (with WebEngine) first and says what is missing, finds
   Qt in `C:\Qt` and Bun even when they aren't on the PATH, runs `bun install` if needed, then
   builds and packages. To pick another Qt, set `QMAKE` to its `bin\qmake.exe` first.

4. The result is `desktop\target\windows\Nexow-windows-x64.zip`: `Nexow.exe` with Qt, Qt WebEngine
   and the Visual C++ runtime next to it, also unzipped in `desktop\target\windows\Nexow\`.

To try it, run `desktop\target\windows\Nexow\Nexow.exe` (not `target\release\nexow-desktop.exe`,
which has no Qt next to it), or unzip the zip anywhere. The build isn't signed, so SmartScreen may
warn: choose **More info**, then **Run anyway**.

Building by hand works too: put Qt's `bin` on the PATH (Rust's Qt bindings find Qt only through
`QMAKE` or `qmake` on the PATH), then `cargo build --release -p nexow-desktop` in `desktop\` and
`packaging\windows\build-zip.ps1`.

### Linux

```
bun install
cd desktop
cargo build --release -p nexow-desktop
packaging/linux/build-appimage.sh
```

The result is `desktop/target/appimage/Nexow-x86_64.AppImage`. The script downloads `linuxdeploy`
to bundle Qt into the AppImage, so it runs without Qt installed.

An AppImage only runs on Linux systems at least as new as the one that built it (its glibc). Built
on Ubuntu 26.04 it needs glibc 2.43 and won't start on Ubuntu 24.04. For wide compatibility, build
on the oldest system you want to support; CI uses Ubuntu 24.04.

## Publishing a build

Anyone with write access to `nexow-ai/nexow-desktop` can publish, using the
[GitHub CLI](https://cli.github.com). Otherwise, send the file to someone who has it.

The version is `desktop/Cargo.toml`'s `[workspace.package] version`; the release is tagged
`desktop-v<version>`. Add a file to an existing release, refreshing the checksums:

```
gh release download desktop-v0.1.0 --repo nexow-ai/nexow-desktop --pattern 'Nexow-*' --dir release
cp desktop/target/macos/Nexow-macos-arm64.dmg release/
cd release && shasum -a 256 Nexow-* > SHA256SUMS.txt && cd ..
gh release upload desktop-v0.1.0 release/Nexow-macos-arm64.dmg release/SHA256SUMS.txt \
  --repo nexow-ai/nexow-desktop --clobber
```

(On Windows, use the zip's path, and `Get-FileHash` instead of `shasum` if you're in PowerShell.)
Then update the release notes so they no longer say that platform is coming soon:
`gh release edit desktop-v0.1.0 --repo nexow-ai/nexow-desktop --notes-file notes.md`.

For a new version, bump the version in `desktop/Cargo.toml` and create a new release with
`gh release create desktop-v<version> <files> --repo nexow-ai/nexow-desktop --latest`. Only a
release marked latest (not a prerelease) is what the links above serve.

When CI builds a tagged release, `desktop/scripts/publish-public-release.sh desktop-v<version>`
copies it from this repo's internal release to the public repo in one step.

## Turning on a download button

A platform's button appears in Settings once its link is set. Set it in `.env` for local
development and as a GitHub Actions variable for deploys, for example for macOS:

```
gh variable set NUXT_PUBLIC_DESKTOP_DOWNLOAD_URL_MAC \
  --body https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-macos-arm64.dmg
```

The variables are `NUXT_PUBLIC_DESKTOP_DOWNLOAD_URL_MAC`, `_WINDOWS` and `_LINUX`. The links are
built into the app, so the button appears after the next deploy. Only link a platform once its
file is published: the link would otherwise lead to a 404.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Could not find Qt installation` / `no Qt 6 qmake found` | Set `QMAKE` to the `qmake` of Qt 6.10 (see above). On Windows, `build.ps1` finds Qt in `C:\Qt` by itself. |
| `running bun: … The desktop build needs bun` | Install Bun and open a new terminal, or set `BUN` to its `bun.exe`. |
| Windows: `Nexow.exe` won't start (missing DLL, `0xc0000135`) | Run the one in `target\windows\Nexow\`, built by `build.ps1`; `target\release\` has no Qt next to it. |
| `node_modules/jiti/... is missing` | Run `bun install` in the repo root. |
| macOS: "Nexow can't be opened" / "is damaged" | Right-click → **Open**. If macOS still refuses: `xattr -dr com.apple.quarantine /Applications/Nexow.app`. |
| Windows: SmartScreen warning | **More info** → **Run anyway** (the build is unsigned). |
| Linux: `GLIBC_2.xx not found` | The AppImage was built on a newer system; build it on an older one. |
| Linux: blurry on a HiDPI Wayland desktop | The AppImage runs through XWayland; Qt's Wayland plugin isn't bundled yet. |

## Running it from a build

`cargo run --release -p nexow-desktop` (from `desktop/`) opens `x.nexow.ai`. `--url <url>` (or
`NEXOW_DESKTOP_URL`) opens another deploy, for example `http://localhost:3000`, and `--verbose`
prints the page's console to the terminal. The native widget host used for development is behind
`--widgets`, `--probe` and widget files; see the comment at the top of `desktop/app/src/main.rs`.
