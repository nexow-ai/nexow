//! Builds the Qt side (cxx-qt) and embeds the widget sandbox document.
//!
//! Needs Qt 6 with Qt WebEngine and Qt WebChannel (found through `qmake`, or `QMAKE`),
//! and bun with the repo's node_modules (the sandbox document is emitted from
//! app/widgets/sandbox.ts, so the desktop host boots widgets in the web app's runtime).

use cxx_qt_build::{CxxQtBuilder, QmlModule};
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    prefer_qt6_qmake();
    emit_sandbox_document();

    CxxQtBuilder::new_qml_module(QmlModule::new("ai.nexow.desktop").qml_file("qml/Main.qml"))
        .qt_module("Network")
        .qt_module("Quick")
        .qt_module("WebEngineQuick")
        .qt_module("WebChannel")
        .files(["src/widget_host.rs", "src/webengine.rs"])
        .cc_builder(|cc| {
            cc.include("cpp");
            cc.file("cpp/webengine_init.cpp");
        })
        .build();
    println!("cargo:rerun-if-changed=cpp");
}

/// Ubuntu ships Qt 6's qmake as `qmake6` (a bare `qmake` there may be Qt 5's). When
/// QMAKE is not set and `qmake6` is on PATH, use it. CI's Qt install puts Qt 6's own
/// `qmake` on PATH and has no `qmake6`, so this changes nothing there.
fn prefer_qt6_qmake() {
    println!("cargo:rerun-if-env-changed=QMAKE");
    if env::var_os("QMAKE").is_some() {
        return;
    }
    let on_path = |name: &str| {
        env::var_os("PATH")
            .map(|p| env::split_paths(&p).any(|dir| dir.join(name).is_file()))
            .unwrap_or(false)
    };
    if on_path("qmake6") {
        // SAFETY: the build script is single-threaded here; nothing else reads the
        // environment concurrently. cxx-qt-build reads QMAKE from it just below.
        unsafe { env::set_var("QMAKE", "qmake6") };
    }
}

/// Writes SANDBOX_SRCDOC to $OUT_DIR/sandbox.html via desktop/scripts/emit-sandbox.ts.
fn emit_sandbox_document() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let repo = manifest
        .join("../..")
        .canonicalize()
        .expect("the desktop app lives two levels below the repo root");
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
    let status = Command::new("bun")
        .arg(&jiti)
        .arg(repo.join("desktop/scripts/emit-sandbox.ts"))
        .env(
            "JITI_ALIAS",
            format!(r#"{{"~":"{}"}}"#, repo.join("app").display()),
        )
        .env("NEXOW_SANDBOX_OUT", &out)
        .current_dir(&repo)
        .status()
        .unwrap_or_else(|e| panic!("running bun: {e}. The desktop build needs bun on PATH."));
    assert!(status.success(), "emit-sandbox.ts failed ({status})");
    assert!(
        non_empty(&out),
        "emit-sandbox.ts wrote nothing to {}",
        out.display()
    );
}

fn non_empty(path: &Path) -> bool {
    path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}
