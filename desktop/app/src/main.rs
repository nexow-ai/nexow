//! Nexow desktop, walking skeleton: one window hosting one or more widgets.
//!
//!   nexow-desktop                    the bundled hello widget
//!   nexow-desktop a.js [b.js ...]    single-file widgets, one view each, in a grid
//!   nexow-desktop --probe            a widget that reports the sandbox's isolation
//!   nexow-desktop --dark ...         boot them in the dark theme
//!   nexow-desktop --capture f.png    write the first widget's own rendering once it boots
//!
//! Parking off-screen widgets (the desktop's main lever over a browser tab):
//!
//!   --visible K          lay out the first K widgets on screen, the rest off screen
//!   --offscreen MODE     keep | hide | freeze | discard   (default: keep)
//!   --park-after MS      park the off-screen ones this long after launch (default 8000)
//!   --shared-renderer    all widget views share one renderer process (Chromium's
//!                        --process-per-site; they all load nexow://desktop/relay.html),
//!                        as a browser hosts the iframes of one page. Without it, each
//!                        view gets its own renderer: more memory, but a runaway widget
//!                        cannot stall the others.
//!
//! RUST_LOG controls logging (default: info). The widgets' own console arrives under
//! the `widget` target.

mod webengine;
mod widget_host;

use cxx_qt_lib::{QGuiApplication, QQmlApplicationEngine, QUrl};
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;
use widget_host::{Launch, Offscreen};

const HELLO_WIDGET: &str = include_str!("../widgets/hello.js");
const PROBE_WIDGET: &str = include_str!("../widgets/probe.js");

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let launch = parse_args();
    if launch.shared_renderer {
        let flags = std::env::var("QTWEBENGINE_CHROMIUM_FLAGS").unwrap_or_default();
        // SAFETY: no other thread exists yet (Qt has not started), so nothing reads the
        // environment concurrently. Qt WebEngine reads this variable at initialization.
        unsafe {
            std::env::set_var(
                "QTWEBENGINE_CHROMIUM_FLAGS",
                format!("{flags} --process-per-site").trim(),
            )
        };
    }
    widget_host::set_launch(launch);

    webengine::initialize();
    let mut app = QGuiApplication::new();
    webengine::serve_relay_page(widget_host::RELAY_HTML);
    let mut engine = QQmlApplicationEngine::new();
    if let Some(engine) = engine.as_mut() {
        engine.load(&QUrl::from("qrc:/qt/qml/ai/nexow/desktop/qml/Main.qml"));
    }
    if let Some(app) = app.as_mut() {
        app.exec();
    }
}

fn parse_args() -> Launch {
    let mut args = std::env::args().skip(1);
    let mut launch = Launch {
        sources: Vec::new(),
        dark: false,
        capture: None,
        visible: usize::MAX,
        offscreen: Offscreen::Keep,
        park_after_ms: 8000,
        shared_renderer: false,
    };
    let mut probe = false;
    let value = |args: &mut dyn Iterator<Item = String>| args.next().unwrap_or_else(|| usage());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--dark" => launch.dark = true,
            "--probe" => probe = true,
            "--shared-renderer" => launch.shared_renderer = true,
            "--capture" => launch.capture = Some(PathBuf::from(value(&mut args))),
            "--visible" => launch.visible = value(&mut args).parse().unwrap_or_else(|_| usage()),
            "--offscreen" => {
                launch.offscreen = Offscreen::parse(&value(&mut args)).unwrap_or_else(|| usage())
            }
            "--park-after" => {
                launch.park_after_ms = value(&mut args).parse().unwrap_or_else(|_| usage())
            }
            flag if flag.starts_with("--") => usage(),
            path => launch
                .sources
                .push(std::fs::read_to_string(path).unwrap_or_else(|e| {
                    eprintln!("nexow-desktop: cannot read {path}: {e}");
                    std::process::exit(2);
                })),
        }
    }
    if probe {
        launch.sources = vec![PROBE_WIDGET.to_string()];
    } else if launch.sources.is_empty() {
        launch.sources = vec![HELLO_WIDGET.to_string()];
    }
    launch
}

fn usage() -> ! {
    eprintln!(
        "usage: nexow-desktop [--dark] [--capture out.png] [--visible K] \
         [--offscreen keep|hide|freeze|discard] [--park-after MS] [--shared-renderer] \
         [--probe | widget.js ...]"
    );
    std::process::exit(2);
}
