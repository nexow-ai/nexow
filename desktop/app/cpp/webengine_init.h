#pragma once

#include "rust/cxx.h"

// QtWebEngineQuick::initialize(), which must run before the QGuiApplication exists. On
// Windows it first selects OpenGL for Qt Quick and Chromium compositing in software
// (see webengine_init.cpp).
void initialize_web_engine();

// QGuiApplication::setDesktopFileName: the .desktop entry (Linux) the window belongs to,
// so Wayland compositors and taskbars show the app's own name and icon.
void set_desktop_file_name(rust::Str name);
