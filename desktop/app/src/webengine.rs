//! Qt WebEngine's one-time setup, and the `nexow://` scheme the relay page is served from.

#[cxx_qt::bridge]
mod ffi {
    unsafe extern "C++" {
        include!("webengine_init.h");
        include!("relay_scheme.h");

        fn initialize_web_engine();
        fn register_relay_scheme();
        fn install_relay_handler(html: &str);
    }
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
