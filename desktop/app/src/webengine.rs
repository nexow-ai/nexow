//! Qt WebEngine's one-time setup, and the `nexow://` scheme the relay page is served from.

#[cxx_qt::bridge]
mod ffi {
    unsafe extern "C++" {
        include!("webengine_init.h");
        include!("relay_scheme.h");

        fn initialize_web_engine();
        fn set_desktop_file_name(name: &str);
        fn register_relay_scheme();
        fn install_relay_handler(html: &str);
    }
}

/// The app's .desktop entry id (packaging/linux/ai.nexow.Nexow.desktop), set before the
/// `QGuiApplication` exists so the window is matched to the launcher's name and icon.
pub const DESKTOP_FILE_NAME: &str = "ai.nexow.Nexow";

pub fn set_desktop_file_name(name: &str) {
    ffi::set_desktop_file_name(name);
}

/// The relay page's URL: one real, secure origin for every widget view.
pub const RELAY_URL: &str = "nexow://desktop/relay.html";

/// Before the `QGuiApplication` exists: register the `nexow://` scheme, then initialize
/// WebEngine (which shares the OpenGL context it composites into the QML scene graph).
pub fn initialize() {
    ffi::register_relay_scheme();
    ffi::initialize_web_engine();
}

/// After the `QGuiApplication` exists, before any view loads: serve the relay page.
pub fn serve_relay_page(html: &str) {
    ffi::install_relay_handler(html);
}
