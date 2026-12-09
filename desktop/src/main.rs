//! Nexow desktop: the Nexow web app in its own Windows window (Tauri 2 on WebView2).
//!
//!   Nexow.exe                  opens https://x.nexow.ai
//!   Nexow.exe --url URL        ...another deploy (or set NEXOW_DESKTOP_URL)
//!
//! What a browser tab gives the web app, this window gives it natively:
//! - one window: launching Nexow again brings it to the front (single-instance plugin);
//! - it remembers its size, position and maximized state (window-state plugin);
//! - sign-in and local data persist (WebView2 profile under %LOCALAPPDATA%\ai.nexow.desktop);
//! - links that ask for a new window open in the system browser;
//! - signing in with a provider (Google, GitHub...) continues in the system browser
//!   (src/auth.rs);
//! - downloads, permission prompts (mic, camera...) and printing are WebView2's own;
//! - it updates itself: a newer signed Nexow.exe from the public downloads repo takes
//!   over the next time Nexow opens (src/update.rs).
//!
//! The page sees window.__NEXOW_DESKTOP__, so it knows it runs inside the app (Settings
//! stops offering the desktop download). The page gets no access to Tauri's IPC: it is a
//! remote origin and no capability grants it any.
//!
//! Logs: %LOCALAPPDATA%\ai.nexow.desktop\logs\Nexow.log.

// A windowed app: release builds get no console window next to Nexow.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod auth;
mod update;

use std::sync::Arc;

use tauri::{
    webview::NewWindowResponse, window::Color, AppHandle, Manager, Url, WebviewUrl,
    WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

const DEFAULT_URL: &str = "https://x.nexow.ai";
const MAIN: &str = "main";
/// The page's background while it loads (the web app's own), instead of a white flash.
const BACKGROUND: Color = Color(11, 11, 12, 255);

fn main() {
    let url = start_url();
    let origin = url.origin().ascii_serialization();

    tauri::Builder::default()
        // First, so a second launch hands over before anything else starts.
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            // Only our file: the default targets (stdout and the log dir) would write
            // every line to Nexow.log twice.
            tauri_plugin_log::Builder::new()
                .clear_targets()
                .level(log::LevelFilter::Info)
                .target(tauri_plugin_log::Target::new(
                    tauri_plugin_log::TargetKind::LogDir {
                        file_name: Some("Nexow".into()),
                    },
                ))
                .build(),
        )
        .setup(move |app| {
            log::info!("opening {url}");
            open_main_window(app.handle(), url.clone(), origin.clone())?;
            update::start(app.handle());
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Nexow could not start");
}

/// `--url URL`, else NEXOW_DESKTOP_URL, else x.nexow.ai. Only http(s).
fn start_url() -> Url {
    let mut args = std::env::args().skip(1);
    let mut chosen = std::env::var("NEXOW_DESKTOP_URL")
        .ok()
        .filter(|u| !u.trim().is_empty());
    while let Some(arg) = args.next() {
        if arg == "--url" {
            chosen = args.next();
        }
    }
    chosen
        .and_then(|u| Url::parse(u.trim()).ok())
        .filter(|u| matches!(u.scheme(), "https" | "http"))
        .unwrap_or_else(|| Url::parse(DEFAULT_URL).expect("DEFAULT_URL is a URL"))
}

fn open_main_window(app: &AppHandle, url: Url, origin: String) -> tauri::Result<()> {
    let sign_in = Arc::new(auth::SignIn::default());
    let for_new_windows = app.clone();
    let for_navigation = app.clone();

    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(url))
        .title("Nexow")
        .inner_size(1440.0, 900.0)
        .min_inner_size(800.0, 560.0)
        .center()
        .background_color(BACKGROUND)
        .zoom_hotkeys_enabled(true)
        .initialization_script(marker_script())
        // window.open / target=_blank: the system browser, as a link out of an app does.
        .on_new_window(move |url, _features| {
            open_in_browser(&for_new_windows, url.as_str());
            NewWindowResponse::Deny
        })
        .on_navigation(move |url| {
            let app = for_navigation.clone();
            let finished = move |outcome| match outcome {
                auth::Outcome::Finished(target) => {
                    if let (Some(window), Ok(target)) =
                        (app.get_webview_window(MAIN), Url::parse(&target))
                    {
                        let _ = window.navigate(target);
                    }
                    show_main(&app);
                }
                auth::Outcome::Failed(message) => {
                    log::warn!("sign-in didn't finish: {message}");
                    show_main(&app);
                }
            };
            match sign_in.begin(url.as_str(), &origin, finished) {
                Some(external) => {
                    open_in_browser(&for_navigation, &external);
                    false
                }
                None => true,
            }
        })
        .build()?;
    Ok(())
}

/// Restores, shows and focuses the main window.
fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn open_in_browser(app: &AppHandle, url: &str) {
    if let Err(e) = app.opener().open_url(url, None::<&str>) {
        log::warn!("could not open {url} in the browser: {e}");
    }
}

/// The script the web app sees as `window.__NEXOW_DESKTOP__`.
fn marker_script() -> String {
    format!(
        "Object.defineProperty(window, '__NEXOW_DESKTOP__', {{ value: Object.freeze({{ version: '{}', platform: 'windows', shell: 'tauri' }}), enumerable: false }});",
        env!("CARGO_PKG_VERSION")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_marker_is_a_frozen_read_only_global() {
        let script = marker_script();
        assert!(script.contains("__NEXOW_DESKTOP__"));
        assert!(script.contains("Object.freeze"));
        assert!(script.contains(env!("CARGO_PKG_VERSION")));
    }
}
