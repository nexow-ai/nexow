//! One Nexow window per user (see cpp/single_instance.h).
//!
//! A second copy of the app cannot open the WebEngine profile the first one holds, so it
//! hung on the web app's loading screen (with the cookie banner, as its storage was not
//! available). Launching Nexow again now brings the open window to the front instead.

#[cxx_qt::bridge]
mod ffi {
    unsafe extern "C++" {
        include!("single_instance.h");

        fn claim_single_instance(key: &str) -> bool;
    }
}

/// Names the local server the running app listens on (per user, see the C++ side).
const KEY: &str = "ai.nexow.desktop";

/// After the `QGuiApplication` exists, before any profile or QML: true when this is the
/// only Nexow for this user; false when another one is open (and was asked to come to the
/// front), so this one should exit.
pub fn claim() -> bool {
    ffi::claim_single_instance(KEY)
}
