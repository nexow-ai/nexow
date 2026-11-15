//! `ShellConfig`: what the web-app window (qml/Shell.qml) loads, read by QML.
//!
//! The default mode of the desktop app: the real Nexow web app in a native window, with
//! a persistent profile (so sign-in survives restarts) and native handling of what a
//! browser tab would otherwise do (permissions, new windows, downloads, notifications).
//! Native parts replace web parts over time; the widget-host mode (qml/Widgets.qml)
//! is where that native hosting is developed.

use cxx_qt_lib::QString;
use std::sync::OnceLock;

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        /// The web-app window's configuration (read-only for QML).
        #[qobject]
        #[qml_element]
        #[qproperty(QString, url)]
        #[qproperty(QString, origin)]
        #[qproperty(QString, marker_script, cxx_name = "markerScript")]
        type ShellConfig = super::ShellConfigRust;
    }
}

/// The production web app.
pub const DEFAULT_URL: &str = "https://x.nexow.ai";

static SHELL_URL: OnceLock<String> = OnceLock::new();

/// Set once, before the QML engine instantiates the `ShellConfig`.
pub fn set_url(url: String) {
    if SHELL_URL.set(url).is_err() {
        panic!("shell::set_url called twice");
    }
}

/// `scheme://host[:port]` of an http(s) URL, the unit permissions are granted to.
pub fn origin_of(url: &str) -> Option<String> {
    let (scheme, rest) = url.split_once("://")?;
    if scheme != "https" && scheme != "http" {
        return None;
    }
    let host = rest.split(['/', '?', '#']).next()?;
    (!host.is_empty()).then(|| format!("{scheme}://{host}"))
}

/// The script the web app sees as `window.__NEXOW_DESKTOP__`, so it can tell it runs
/// inside the desktop app (e.g. Settings stops offering the desktop download).
fn marker_script() -> String {
    format!(
        "Object.defineProperty(window, '__NEXOW_DESKTOP__', {{ value: Object.freeze({{ version: '{}', platform: '{}' }}), enumerable: false }});",
        env!("CARGO_PKG_VERSION"),
        std::env::consts::OS
    )
}

pub struct ShellConfigRust {
    url: QString,
    origin: QString,
    marker_script: QString,
}

impl Default for ShellConfigRust {
    fn default() -> Self {
        let url = SHELL_URL.get().map(String::as_str).unwrap_or(DEFAULT_URL);
        Self {
            url: QString::from(url),
            origin: QString::from(origin_of(url).unwrap_or_default().as_str()),
            marker_script: QString::from(marker_script().as_str()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origins() {
        assert_eq!(
            origin_of("https://x.nexow.ai").as_deref(),
            Some("https://x.nexow.ai")
        );
        assert_eq!(
            origin_of("https://x.nexow.ai/?settings=device").as_deref(),
            Some("https://x.nexow.ai")
        );
        assert_eq!(
            origin_of("http://localhost:3000/app").as_deref(),
            Some("http://localhost:3000")
        );
        assert_eq!(origin_of("file:///tmp/x.html"), None);
        assert_eq!(origin_of("https://"), None);
    }

    #[test]
    fn the_marker_is_a_frozen_read_only_global() {
        let script = marker_script();
        assert!(script.contains("__NEXOW_DESKTOP__"));
        assert!(script.contains("Object.freeze"));
        assert!(script.contains(env!("CARGO_PKG_VERSION")));
    }
}
