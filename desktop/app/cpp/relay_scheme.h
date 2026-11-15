#pragma once

#include "rust/cxx.h"

// Registers `nexow://` as a secure scheme with a host. Must run before the
// QGuiApplication exists (and before Qt WebEngine is initialized).
void register_relay_scheme();

// Serves `nexow://desktop/relay.html` (the relay page around one widget frame) from the
// default profile. Must run after the QGuiApplication exists, before any view loads.
//
// Every view then loads the same real, secure origin rather than a loadHtml() page,
// whose opaque site Chromium cannot group: with --process-per-site, all widget views
// share one renderer process, as a browser does for the iframes of one page.
void install_relay_handler(rust::Str html);
