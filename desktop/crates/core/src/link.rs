//! Linking widget code into what the sandbox frame boots from.
//!
//! The frame never receives source: it receives an entry URL (a `data:` URL of the
//! module) and, for a multi-file widget, an import map. This mirrors the web host's
//! `linkWidgetFiles` (app/widgets/moduleGraph.ts) for the single-file case; multi-file
//! widgets come later.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;

/// The web host's cap on linked module bytes (`MAX_LINKED_BYTES`).
pub const MAX_LINKED_BYTES: usize = 1_000_000;

/// A module's source as a `data:` URL, byte-for-byte what `moduleDataUrl` produces.
pub fn module_data_url(source: &str) -> String {
    format!(
        "data:text/javascript;charset=utf-8;base64,{}",
        STANDARD.encode(source.as_bytes())
    )
}

/// Link a single-file widget: its entry URL, or the error the frame should show.
pub fn link_single_file(source: &str) -> Result<String, String> {
    if source.trim().is_empty() {
        return Err("this widget has no code yet.".to_string());
    }
    if imports_a_relative_module(source) {
        return Err("this widget imports its own files; multi-file widgets don't run in the desktop app yet.".to_string());
    }
    let url = module_data_url(source);
    if url.len() > MAX_LINKED_BYTES {
        return Err(format!(
            "this widget is too large to run ({}KB of modules).",
            url.len().div_ceil(1024)
        ));
    }
    Ok(url)
}

/// Whether the module imports another file of the same widget (`./x.js`, `../y.js`).
fn imports_a_relative_module(source: &str) -> bool {
    [
        "from '.",
        "from \".",
        "import('.",
        "import(\".",
        "import '.",
        "import \".",
    ]
    .iter()
    .any(|needle| source.contains(needle))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_the_web_hosts_data_url() {
        // The entry URL in shared/widget-contract/fixtures/messages.jsonl, produced by the
        // web host's moduleDataUrl("export default {}").
        assert_eq!(
            module_data_url("export default {}"),
            "data:text/javascript;charset=utf-8;base64,ZXhwb3J0IGRlZmF1bHQge30="
        );
    }

    #[test]
    fn encodes_utf8_not_latin1() {
        let url = module_data_url("const s = 'ü→😀'");
        let b64 = url.rsplit(',').next().unwrap();
        let bytes = STANDARD.decode(b64).unwrap();
        assert_eq!(String::from_utf8(bytes).unwrap(), "const s = 'ü→😀'");
    }

    #[test]
    fn refuses_what_it_cannot_link() {
        assert!(link_single_file("  \n").is_err());
        assert!(link_single_file("import { f } from './lib/f.js'").is_err());
        assert!(link_single_file(&"x".repeat(MAX_LINKED_BYTES)).is_err());
        assert!(link_single_file("import * as d3 from 'https://esm.sh/d3'").is_ok());
    }
}
