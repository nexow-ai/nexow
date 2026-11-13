//! `WidgetHost`: the QObject the relay page talks to over Qt WebChannel.
//!
//! The relay forwards each message the widget frame posts to [`receive`], as JSON text.
//! Everything else is decided by `nexow_core::WidgetHost`; this type only logs what
//! happened and emits `post` with each reply for the relay to deliver to the frame.
//!
//! [`receive`]: qobject::WidgetHost::receive

use core::pin::Pin;
use cxx_qt_lib::QString;
use nexow_core::{HostEvent, theme::default_theme};
use std::sync::OnceLock;

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        /// The host side of one widget frame.
        #[qobject]
        #[qml_element]
        #[qproperty(QString, srcdoc)]
        #[qproperty(QString, relay_html, cxx_name = "relayHtml")]
        #[qproperty(QString, relay_script, cxx_name = "relayScript")]
        type WidgetHost = super::WidgetHostRust;

        /// One message the frame posted, as JSON text.
        #[qinvokable]
        fn receive(self: Pin<&mut WidgetHost>, json: &QString);

        /// A message for the frame, as JSON text.
        #[qsignal]
        fn post(self: Pin<&mut WidgetHost>, json: QString);
    }
}

/// The widget sandbox document, emitted from app/widgets/sandbox.ts by build.rs.
const SANDBOX_SRCDOC: &str = include_str!(concat!(env!("OUT_DIR"), "/sandbox.html"));
const RELAY_HTML: &str = include_str!("../web/relay.html");
const RELAY_SCRIPT: &str = include_str!("../web/relay.js");

/// What the window hosts, chosen on the command line before Qt starts.
pub struct Launch {
    pub source: String,
    pub dark: bool,
}

static LAUNCH: OnceLock<Launch> = OnceLock::new();

/// Set once, before the QML engine instantiates the first `WidgetHost`.
pub fn set_launch(launch: Launch) {
    if LAUNCH.set(launch).is_err() {
        panic!("set_launch called twice");
    }
}

pub struct WidgetHostRust {
    srcdoc: QString,
    relay_html: QString,
    relay_script: QString,
    host: nexow_core::WidgetHost,
}

impl Default for WidgetHostRust {
    fn default() -> Self {
        let launch = LAUNCH
            .get()
            .expect("set_launch must run before the QML engine loads");
        Self {
            srcdoc: QString::from(SANDBOX_SRCDOC),
            relay_html: QString::from(RELAY_HTML),
            relay_script: QString::from(RELAY_SCRIPT),
            host: nexow_core::WidgetHost::new(&launch.source, default_theme(launch.dark)),
        }
    }
}

impl qobject::WidgetHost {
    pub fn receive(mut self: Pin<&mut Self>, json: &QString) {
        let handled = self
            .as_mut()
            .rust_mut()
            .host
            .receive_json(&json.to_string());
        match &handled.event {
            HostEvent::Ready => tracing::info!("frame ready; init sent"),
            HostEvent::Booted => tracing::info!("widget booted"),
            HostEvent::Log { level, message } => {
                tracing::info!(target: "widget", "[{level}] {message}")
            }
            HostEvent::Error(message) => tracing::warn!(target: "widget", "error: {message}"),
            HostEvent::StateSaved => tracing::debug!("state saved"),
            HostEvent::Unserved { kind } => tracing::info!("answered unserved {kind}"),
            HostEvent::Ignored { kind } => tracing::debug!("ignored {kind}"),
            HostEvent::Rejected(why) => tracing::warn!("rejected a message: {why}"),
        }
        for reply in handled.replies {
            self.as_mut()
                .post(QString::from(reply.to_string().as_str()));
        }
    }
}
