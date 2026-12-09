//! Builds the Qt side (cxx-qt) and embeds the widget sandbox document.
//!
//! Needs Qt 6 with Qt WebEngine and Qt WebChannel (see `select_qt6_qmake` for how it is found),
//! and bun with the repo's node_modules (the sandbox document is emitted from
//! app/widgets/sandbox.ts, so the desktop host boots widgets in the web app's runtime).

use cxx_qt_build::{CxxQtBuilder, QmlModule};
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    select_qt6_qmake();
    emit_sandbox_document();

    CxxQtBuilder::new_qml_module(
        QmlModule::new("ai.nexow.desktop").qml_files(["qml/Shell.qml", "qml/Widgets.qml"]),
    )
    .qt_module("Network")
    .qt_module("Quick")
    .qt_module("WebEngineCore")
    .qt_module("WebEngineQuick")
    .qt_module("WebChannel")
    .files([
        "src/auth.rs",
        "src/shell.rs",
        "src/single_instance.rs",
        "src/widget_host.rs",
        "src/webengine.rs",
    ])
    .include_dir("cpp")
    .cpp_files([
        "cpp/webengine_init.cpp",
        "cpp/relay_scheme.cpp",
        "cpp/single_instance.cpp",
    ])
    .build();
    println!("cargo:rerun-if-changed=cpp");
}

/// Points cxx-qt-build at a Qt 6 qmake, chosen by evidence rather than by name:
///
/// 1. `QMAKE`, when set, wins.
/// 2. `$QT_ROOT_DIR/bin/qmake`: where CI's install-qt-action (and aqt) put Qt. The
///    GitHub runner ALSO has a `qmake6` on PATH that cannot find a Qt, so PATH alone is
///    not to be trusted there.
/// 3. The first of `qmake` / `qmake6` on PATH that answers `-query QT_VERSION` with 6.x.
///    Ubuntu's apt Qt is `qmake6`; a bare `qmake` there may be Qt 5's.
fn select_qt6_qmake() {
    println!("cargo:rerun-if-env-changed=QMAKE");
    println!("cargo:rerun-if-env-changed=QT_ROOT_DIR");
    if env::var_os("QMAKE").is_some() {
        return;
    }
    let from_root = env::var_os("QT_ROOT_DIR").map(|root| PathBuf::from(root).join("bin/qmake"));
    let chosen = from_root
        .filter(|qmake| is_qt6_qmake(qmake.as_os_str()))
        .map(PathBuf::into_os_string)
        .or_else(|| {
            ["qmake", "qmake6"]
                .into_iter()
                .map(std::ffi::OsString::from)
                .find(|name| is_qt6_qmake(name))
        });
    if let Some(qmake) = chosen {
        println!("cargo:warning=using Qt from {}", qmake.to_string_lossy());
        // SAFETY: the build script is single-threaded here; nothing else reads the
        // environment concurrently. cxx-qt-build reads QMAKE from it just below.
        unsafe { env::set_var("QMAKE", &qmake) };
    }
}

/// Whether `qmake` runs and reports a Qt 6 version.
fn is_qt6_qmake(qmake: &std::ffi::OsStr) -> bool {
    Command::new(qmake)
        .args(["-query", "QT_VERSION"])
        .output()
        .map(|out| {
            out.status.success()
                && String::from_utf8_lossy(&out.stdout)
                    .trim()
                    .starts_with("6.")
        })
        .unwrap_or(false)
}

/// Writes SANDBOX_SRCDOC to $OUT_DIR/sandbox.html via desktop/scripts/emit-sandbox.ts.
fn emit_sandbox_document() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    // Two levels up, without canonicalize(): on Windows that yields a \\?\ verbatim path,
    // which bun and jiti do not accept.
    let repo = manifest
        .parent()
        .and_then(Path::parent)
        .expect("the desktop app lives two levels below the repo root")
        .to_path_buf();
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR")).join("sandbox.html");

    // Everything SANDBOX_SRCDOC is assembled from.
    for input in [
        "app/widgets/sandbox.ts",
        "app/widgets/sandbox",
        "app/widgets/replRuntime.ts",
        "desktop/scripts/emit-sandbox.ts",
    ] {
        println!("cargo:rerun-if-changed={}", repo.join(input).display());
    }

    let jiti = repo.join("node_modules/jiti/lib/jiti-cli.mjs");
    assert!(
        jiti.is_file(),
        "{} is missing: run `bun install` at the repo root. The desktop build emits the widget \
         sandbox document from app/widgets/sandbox.ts.",
        jiti.display()
    );
    let status = Command::new(find_bun())
        .arg(&jiti)
        .arg(repo.join("desktop/scripts/emit-sandbox.ts"))
        // A JSON object: a Windows path's backslashes would be invalid escapes in it.
        .env(
            "JITI_ALIAS",
            format!(
                r#"{{"~":"{}"}}"#,
                repo.join("app").display().to_string().replace('\\', "/")
            ),
        )
        .env("NEXOW_SANDBOX_OUT", &out)
        .current_dir(&repo)
        .status()
        .unwrap_or_else(|e| {
            panic!(
                "running bun: {e}. The desktop build needs bun: install it from https://bun.sh \
                 (or set BUN to its executable) and open a new terminal."
            )
        });
    assert!(status.success(), "emit-sandbox.ts failed ({status})");
    assert!(
        non_empty(&out),
        "emit-sandbox.ts wrote nothing to {}",
        out.display()
    );
}

/// The bun to run, the first of these that answers `--version`:
///
/// 1. `BUN`, when set.
/// 2. `bun` on PATH. On Windows that finds only a real `bun.exe` (from bun.sh or winget).
/// 3. Windows only: `bun.cmd`, the shim `npm install -g bun` puts on PATH, and
///    `%USERPROFILE%\.bun\bin\bun.exe`, where bun.sh installs it before a new terminal has
///    picked up the PATH change.
///
/// Falls back to plain `bun`, so the error below names what was looked for.
fn find_bun() -> std::ffi::OsString {
    println!("cargo:rerun-if-env-changed=BUN");
    if let Some(bun) = env::var_os("BUN") {
        return bun;
    }
    let mut candidates: Vec<std::ffi::OsString> = vec!["bun".into()];
    if cfg!(windows) {
        candidates.push("bun.cmd".into());
        if let Some(home) = env::var_os("USERPROFILE") {
            candidates.push(
                PathBuf::from(home)
                    .join(r".bun\bin\bun.exe")
                    .into_os_string(),
            );
        }
    }
    candidates
        .into_iter()
        .find(|bun| {
            Command::new(bun)
                .arg("--version")
                .output()
                .map(|out| out.status.success())
                .unwrap_or(false)
        })
        .unwrap_or_else(|| "bun".into())
}

fn non_empty(path: &Path) -> bool {
    path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}
