//! Nexow desktop.
//!
//!   nexow-desktop                    the Nexow web app in a native window (qml/Shell.qml)
//!   nexow-desktop --url URL          ...pointed at another deploy (or set NEXOW_DESKTOP_URL)
//!
//! Widget-host mode: hosting widgets natively, one view per widget (qml/Widgets.qml).
//! This is where native hosting is developed before it replaces parts of the web app.
//!
//!   nexow-desktop --widgets          the bundled hello widget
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

// A windowed app on Windows: release builds get no console window next to Nexow.
#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]

mod auth;
mod shell;
mod single_instance;
mod webengine;
mod widget_host;

use cxx_qt_lib::{QGuiApplication, QQmlApplicationEngine, QString, QUrl};
use std::path::PathBuf;
use tracing_subscriber::EnvFilter;
use widget_host::{Launch, Offscreen};

const HELLO_WIDGET: &str = include_str!("../widgets/hello.js");
const PROBE_WIDGET: &str = include_str!("../widgets/probe.js");

/// What this run of the app shows.
enum Mode {
    /// The web app at this URL.
    Shell(String),
    /// Widgets hosted natively.
    Widgets(Launch),
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let mode = parse_args();
    let shell_mode = matches!(mode, Mode::Shell(_));
    let qml = match mode {
        Mode::Shell(url) => {
            tracing::info!("opening {url}");
            shell::set_url(url);
            "Shell.qml"
        }
        Mode::Widgets(launch) => {
            if launch.shared_renderer {
                let flags = std::env::var("QTWEBENGINE_CHROMIUM_FLAGS").unwrap_or_default();
                // SAFETY: no other thread exists yet (Qt has not started), so nothing reads
                // the environment concurrently. Qt WebEngine reads it at initialization.
                unsafe {
                    std::env::set_var(
                        "QTWEBENGINE_CHROMIUM_FLAGS",
                        format!("{flags} --process-per-site").trim(),
                    )
                };
            }
            widget_host::set_launch(launch);
            "Widgets.qml"
        }
    };

    webengine::set_desktop_file_name(webengine::DESKTOP_FILE_NAME);
    webengine::initialize();
    let mut app = QGuiApplication::new();
    if let Some(mut app) = app.as_mut() {
        // Before any WebEngine profile exists: its on-disk storage lives under these names.
        app.as_mut().set_organization_name(&QString::from("Nexow"));
        app.as_mut()
            .set_organization_domain(&QString::from("nexow.ai"));
        app.as_mut().set_application_name(&QString::from("Nexow"));
        app.as_mut()
            .set_application_version(&QString::from(env!("CARGO_PKG_VERSION")));
    }
    // The app window is one per user: launched again, it comes to the front. (Widget-host
    // runs are development tools and may run side by side.)
    if shell_mode && !single_instance::claim() {
        tracing::info!("Nexow is already open; brought its window to the front");
        return;
    }
    webengine::serve_relay_page(widget_host::RELAY_HTML);
    let mut engine = QQmlApplicationEngine::new();
    if let Some(engine) = engine.as_mut() {
        engine.load(&QUrl::from(
            format!("qrc:/qt/qml/ai/nexow/desktop/qml/{qml}").as_str(),
        ));
    }
    if let Some(app) = app.as_mut() {
        app.exec();
    }
}

fn parse_args() -> Mode {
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
    let mut url = std::env::var("NEXOW_DESKTOP_URL")
        .ok()
        .filter(|u| !u.trim().is_empty());
    let (mut probe, mut widgets) = (false, false);
    let value = |args: &mut dyn Iterator<Item = String>| args.next().unwrap_or_else(|| usage());
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--url" => url = Some(value(&mut args)),
            "--widgets" => widgets = true,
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
            // Read by Shell.qml (Qt.application.arguments): echo the page's console.
            "--verbose" => {}
            "--help" | "-h" => usage(),
            flag if flag.starts_with('-') => usage(),
            path => launch
                .sources
                .push(std::fs::read_to_string(path).unwrap_or_else(|e| {
                    eprintln!("nexow-desktop: cannot read {path}: {e}");
                    std::process::exit(2);
                })),
        }
    }

    if !(widgets || probe || !launch.sources.is_empty()) {
        let url = url.unwrap_or_else(|| shell::DEFAULT_URL.to_string());
        if shell::origin_of(&url).is_none() {
            eprintln!("nexow-desktop: --url must be an http(s) URL, got {url}");
            std::process::exit(2);
        }
        return Mode::Shell(url);
    }
    if probe {
        launch.sources = vec![PROBE_WIDGET.to_string()];
    } else if launch.sources.is_empty() {
        launch.sources = vec![HELLO_WIDGET.to_string()];
    }
    Mode::Widgets(launch)
}

fn usage() -> ! {
    eprintln!(
        "usage: nexow-desktop [--url URL]\n       \
         nexow-desktop --widgets | --probe | widget.js ... [--dark] [--capture out.png] \
         [--visible K] [--offscreen keep|hide|freeze|discard] [--park-after MS] \
         [--shared-renderer]"
    );
    std::process::exit(2);
}
