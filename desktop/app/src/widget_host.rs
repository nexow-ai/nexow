//! `WidgetHost`: the QObject a relay page talks to over Qt WebChannel, one per widget.
//! `LaunchConfig`: what the window hosts, for the QML to lay out.
//!
//! The relay forwards each message the widget frame posts to [`receive`], as JSON text.
//! Everything else is decided by `nexow_core::WidgetHost`; this type only logs what
//! happened and emits `post` with each reply for the relay to deliver to the frame.
//!
//! [`receive`]: qobject::WidgetHost::receive

use base64::{Engine as _, engine::general_purpose::STANDARD};
use core::pin::Pin;
use cxx_qt::CxxQtType;
use cxx_qt_lib::QString;
use nexow_core::{HostEvent, theme::default_theme};
use std::{path::PathBuf, sync::OnceLock};

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        /// The host side of one widget frame. `index` picks the widget from the launch.
        #[qobject]
        #[qml_element]
        #[qproperty(i32, index)]
        #[qproperty(QString, srcdoc)]
        #[qproperty(QString, relay_url, cxx_name = "relayUrl")]
        #[qproperty(QString, relay_script, cxx_name = "relayScript")]
        type WidgetHost = super::WidgetHostRust;

        /// One message the frame posted, as JSON text.
        #[qinvokable]
        fn receive(self: Pin<&mut WidgetHost>, json: &QString);

        /// A message for the frame, as JSON text.
        #[qsignal]
        fn post(self: Pin<&mut WidgetHost>, json: QString);

        /// What the window hosts (read-only for QML).
        #[qobject]
        #[qml_element]
        #[qproperty(i32, count)]
        #[qproperty(i32, visible_count, cxx_name = "visibleCount")]
        #[qproperty(QString, offscreen)]
        #[qproperty(i32, park_after_ms, cxx_name = "parkAfterMs")]
        type LaunchConfig = super::LaunchConfigRust;
    }
}

/// The widget sandbox document, emitted from app/widgets/sandbox.ts by build.rs.
const SANDBOX_SRCDOC: &str = include_str!(concat!(env!("OUT_DIR"), "/sandbox.html"));
/// The relay page, served at [`crate::webengine::RELAY_URL`] (see main.rs).
pub const RELAY_HTML: &str = include_str!("../web/relay.html");
const RELAY_SCRIPT: &str = include_str!("../web/relay.js");

/// How widgets laid out off screen are parked (`--offscreen`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Offscreen {
    /// Left running outside the window: Chromium still thinks the page is visible.
    Keep,
    /// The view is hidden: Chromium throttles it like a background tab.
    Hide,
    /// Hidden, then frozen: no JS, timers or rendering until it is woken.
    Freeze,
    /// Hidden, then discarded: the renderer is released and the page reloads on wake.
    Discard,
}

impl Offscreen {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "keep" => Self::Keep,
            "hide" => Self::Hide,
            "freeze" => Self::Freeze,
            "discard" => Self::Discard,
            _ => return None,
        })
    }

    fn name(self) -> &'static str {
        match self {
            Self::Keep => "keep",
            Self::Hide => "hide",
            Self::Freeze => "freeze",
            Self::Discard => "discard",
        }
    }
}

/// What the window hosts, chosen on the command line before Qt starts.
pub struct Launch {
    /// One single-file widget module per view.
    pub sources: Vec<String>,
    pub dark: bool,
    /// Write the first widget's own rendering here (PNG) once it has booted.
    pub capture: Option<PathBuf>,
    /// How many widgets are laid out on screen; the rest sit off screen.
    pub visible: usize,
    pub offscreen: Offscreen,
    /// How long after launch the off-screen widgets are parked.
    pub park_after_ms: u32,
    /// All views share one renderer process (`--shared-renderer`).
    pub shared_renderer: bool,
}

static LAUNCH: OnceLock<Launch> = OnceLock::new();

/// Set once, before the QML engine instantiates anything.
pub fn set_launch(launch: Launch) {
    assert!(
        !launch.sources.is_empty(),
        "a launch needs at least one widget"
    );
    if LAUNCH.set(launch).is_err() {
        panic!("set_launch called twice");
    }
}

fn launch() -> &'static Launch {
    LAUNCH
        .get()
        .expect("set_launch must run before the QML engine loads")
}

pub struct LaunchConfigRust {
    count: i32,
    visible_count: i32,
    offscreen: QString,
    park_after_ms: i32,
}

impl Default for LaunchConfigRust {
    fn default() -> Self {
        let l = launch();
        let count = l.sources.len();
        Self {
            count: count as i32,
            visible_count: l.visible.clamp(1, count) as i32,
            offscreen: QString::from(l.offscreen.name()),
            park_after_ms: l.park_after_ms as i32,
        }
    }
}

pub struct WidgetHostRust {
    index: i32,
    srcdoc: QString,
    relay_url: QString,
    relay_script: QString,
    /// Built on the first message, once QML has set `index`.
    host: Option<nexow_core::WidgetHost>,
}

impl Default for WidgetHostRust {
    fn default() -> Self {
        Self {
            index: 0,
            srcdoc: QString::from(SANDBOX_SRCDOC),
            relay_url: QString::from(crate::webengine::RELAY_URL),
            relay_script: QString::from(RELAY_SCRIPT),
            host: None,
        }
    }
}

impl qobject::WidgetHost {
    pub fn receive(mut self: Pin<&mut Self>, json: &QString) {
        let l = launch();
        let index = (*self.index()).clamp(0, l.sources.len() as i32 - 1) as usize;
        let handled = {
            let mut rust = self.as_mut().rust_mut();
            let host = rust.host.get_or_insert_with(|| {
                nexow_core::WidgetHost::new(&l.sources[index], default_theme(l.dark))
            });
            host.receive_json(&json.to_string())
        };
        match &handled.event {
            HostEvent::Ready => tracing::info!(widget = index, "frame ready; init sent"),
            HostEvent::Booted => tracing::info!(widget = index, "widget booted"),
            HostEvent::Log { level, message } => {
                tracing::info!(target: "widget", widget = index, "[{level}] {message}")
            }
            HostEvent::Error(message) => {
                tracing::warn!(target: "widget", widget = index, "error: {message}")
            }
            HostEvent::StateSaved => tracing::debug!(widget = index, "state saved"),
            HostEvent::Unserved { kind } => {
                tracing::debug!(widget = index, "answered unserved {kind}")
            }
            HostEvent::Ignored { kind } => tracing::debug!(widget = index, "ignored {kind}"),
            HostEvent::Rejected(why) => tracing::warn!(widget = index, "rejected a message: {why}"),
            HostEvent::Captured { data_url, error } => save_capture(data_url, error),
        }
        let mut replies = handled.replies;
        if handled.event == HostEvent::Booted
            && index == 0
            && l.capture.is_some()
            && let Some(host) = self.as_mut().rust_mut().host.as_mut()
        {
            replies.push(host.capture_request());
        }
        for reply in replies {
            self.as_mut()
                .post(QString::from(reply.to_string().as_str()));
        }
    }
}

/// Write a `capture:result` to the `--capture` path.
fn save_capture(data_url: &Option<String>, error: &Option<String>) {
    let Some(path) = &launch().capture else {
        return;
    };
    let png = data_url
        .as_deref()
        .and_then(|url| url.strip_prefix("data:image/png;base64,"))
        .ok_or_else(|| {
            error
                .clone()
                .unwrap_or_else(|| "no PNG in capture:result".into())
        })
        .and_then(|b64| STANDARD.decode(b64).map_err(|e| e.to_string()));
    match png.and_then(|bytes| std::fs::write(path, bytes).map_err(|e| e.to_string())) {
        Ok(()) => tracing::info!("captured the widget to {}", path.display()),
        Err(why) => tracing::warn!("capture failed: {why}"),
    }
}
