# Desktop app

The Nexow desktop app is the Nexow web app (`x.nexow.ai`) in its own Windows window, built with
[Tauri 2](https://tauri.app) on WebView2, the Chromium that ships with Windows 10 and 11. The
source is in `desktop/`.

It keeps you signed in between launches, runs as one window (opening it again brings that window
to the front), remembers its size and position, opens outside links in your browser, and
continues provider sign-in (Google, GitHub...) in your browser, because Google refuses sign-in
inside embedded browsers (`desktop/src/auth.rs`, with the web app's `/api/auth/desktop` route).
Downloads, permission prompts (microphone, camera...) and printing are WebView2's own. The page
sees `window.__NEXOW_DESKTOP__` and gets no access to Tauri's IPC.

Settings → This device offers it to desktop visitors and hides the offer inside the app itself.

## Why Tauri, Windows only

Until 0.1.0 the app was Qt 6 (Qt WebEngine inside Qt Quick) for macOS, Windows and Linux. On
Windows the page flickered: with Direct3D 11 it blanked out entirely (9-20 times in 30-40 s of
switching screens), and with OpenGL parts of it (the header, single widgets) still blinked out
(448 times in 40 s). WebView2 composites the page the way Edge does, with none of that, and
renders text with ClearType like the browser. Qt was removed in 0.2.0.

macOS and Linux keep the last Qt builds (0.1.0) as downloads; see below.

## Where the downloads live

Visitors download from the public repo
[`nexow-ai/nexow-desktop`](https://github.com/nexow-ai/nexow-desktop/releases). It holds release
files only; the source stays in this private repo. These links always serve the newest release,
so they never change:

| Platform | File | Link |
|---|---|---|
| Windows 10/11 (64-bit) | `Nexow-windows-x64.zip` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-windows-x64.zip` |
| macOS (Apple Silicon), 0.1.0 | `Nexow-macos-arm64.dmg` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-macos-arm64.dmg` |
| Linux (x86_64), 0.1.0 | `Nexow-x86_64.AppImage` | `https://github.com/nexow-ai/nexow-desktop/releases/latest/download/Nexow-x86_64.AppImage` |

The file names must stay exactly these: the links and the Settings buttons depend on them.
`desktop/scripts/publish-public-release.sh` copies the macOS and Linux files of `desktop-v0.1.0`
into every new release, so their `latest` links keep working.

The Windows zip holds a single, portable `Nexow.exe`: unzip it anywhere and run it. The build
isn't signed, so SmartScreen may warn the first time: choose **More info**, then **Run anyway**.

## Building

Normally CI builds it (`.github/workflows/desktop.yml`, on pull requests that touch `desktop/`
and on `desktop-v*` tags). To build by hand on a Windows PC:

1. Install **Visual Studio 2022 Build Tools** with the **Desktop development with C++** workload,
   and Rust from [rustup.rs](https://rustup.rs) (the default `x86_64-pc-windows-msvc` toolchain).
2. In `desktop\`:

   ```
   cargo build --release
   ```

3. The result is `desktop\target\release\Nexow.exe`, ready to run.

`cargo test` runs the sign-in and marker tests; `cargo clippy --all-targets -- -D warnings` is
what CI checks. To point the app at another deploy: `Nexow.exe --url https://…` or
`NEXOW_DESKTOP_URL`. Logs go to `%LOCALAPPDATA%\ai.nexow.desktop\logs\Nexow.log`.

## Publishing a build

1. Bump `version` in `desktop/Cargo.toml` and merge.
2. Tag the merged commit `desktop-v<version>` and push the tag. CI checks the tag matches the
   version, builds the zip and creates an internal prerelease in this repo.
3. From a machine where the [GitHub CLI](https://cli.github.com) can read this repo and write
   `nexow-ai/nexow-desktop`:

   ```
   desktop/scripts/publish-public-release.sh desktop-v<version>
   ```

   It copies the Windows zip (and the macOS and Linux 0.1.0 files) to a public release marked
   latest, with `SHA256SUMS.txt`.
