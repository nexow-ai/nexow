#pragma once

#include "rust/cxx.h"

// One Nexow window per user. Call after the QGuiApplication exists, before any WebEngine
// profile is created or QML is loaded.
//
// Returns true when no other Nexow is running for this user: this process then listens
// for later launches and brings its window to the front when one arrives.
// Returns false when another Nexow already answers: it has been asked to come to the
// front, and this process should exit. (A second copy cannot open the profile the first
// one holds: it would hang on the web app's loading screen.)
bool claim_single_instance(rust::Str key);
