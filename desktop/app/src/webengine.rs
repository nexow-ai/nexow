//! Qt WebEngine's one-time setup.

#[cxx_qt::bridge]
mod ffi {
    unsafe extern "C++" {
        include!("webengine_init.h");

        fn initialize_web_engine();
    }
}

/// Must run before the `QGuiApplication` is created (it shares the OpenGL context that
/// WebEngine composites into the QML scene graph).
pub fn initialize() {
    ffi::initialize_web_engine();
}
