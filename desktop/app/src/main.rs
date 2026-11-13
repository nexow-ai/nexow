//! Nexow desktop, walking skeleton: one window hosting one widget.
//!
//!   nexow-desktop                  the bundled hello widget
//!   nexow-desktop path/to/w.js     any single-file widget
//!   nexow-desktop --probe          a widget that reports the sandbox's isolation
//!   nexow-desktop --dark ...       boot it in the dark theme
//!
//! RUST_LOG controls logging (default: info). The widget's own console arrives under
//! the `widget` target.

mod webengine;
mod widget_host;

use cxx_qt_lib::{QGuiApplication, QQmlApplicationEngine, QUrl};
use tracing_subscriber::EnvFilter;

const HELLO_WIDGET: &str = include_str!("../widgets/hello.js");
const PROBE_WIDGET: &str = include_str!("../widgets/probe.js");

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let args: Vec<String> = std::env::args().skip(1).collect();
    let dark = args.iter().any(|a| a == "--dark");
    let source = if args.iter().any(|a| a == "--probe") {
        PROBE_WIDGET.to_string()
    } else if let Some(path) = args.iter().find(|a| !a.starts_with("--")) {
        std::fs::read_to_string(path).unwrap_or_else(|e| {
            eprintln!("nexow-desktop: cannot read {path}: {e}");
            std::process::exit(2);
        })
    } else {
        HELLO_WIDGET.to_string()
    };
    widget_host::set_launch(widget_host::Launch { source, dark });

    webengine::initialize();
    let mut app = QGuiApplication::new();
    let mut engine = QQmlApplicationEngine::new();
    if let Some(engine) = engine.as_mut() {
        engine.load(&QUrl::from("qrc:/qt/qml/ai/nexow/desktop/qml/Main.qml"));
    }
    if let Some(app) = app.as_mut() {
        app.exec();
    }
}
