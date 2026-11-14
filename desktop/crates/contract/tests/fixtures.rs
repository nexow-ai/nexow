//! The contract types against the shared fixtures (shared/widget-contract/fixtures), the
//! same files the web side's test/widgets/widgetContract.test.ts reads.

use nexow_contract::{
    ParseError, parse_inbound, parse_link_inbound, parse_link_outbound, parse_outbound, to_wire,
};
use serde_json::Value;
use std::path::PathBuf;

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../shared/widget-contract/fixtures")
}

/// Each line of a JSONL file, parsed.
fn jsonl(path: &PathBuf) -> Vec<Value> {
    std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("reading {}: {e}", path.display()))
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).unwrap_or_else(|e| panic!("bad JSONL line {l}: {e}")))
        .collect()
}

/// Parse `msg` as a message of direction `dir`, and serialize it back for the wire.
fn parse(dir: &str, msg: Value) -> Result<Value, ParseError> {
    match dir {
        "in" => parse_inbound(msg).map(|m| to_wire(&m)),
        "out" => parse_outbound(msg).map(|m| to_wire(&m)),
        "link-in" => parse_link_inbound(msg).map(|m| to_wire(&m)),
        "link-out" => parse_link_outbound(msg).map(|m| to_wire(&m)),
        other => panic!("unknown fixture direction {other}"),
    }
}

#[test]
fn every_valid_fixture_parses_as_its_own_message() {
    let lines = jsonl(&fixture_dir().join("messages.jsonl"));
    assert!(lines.len() > 60, "the fixture file looks truncated");
    for line in lines {
        let dir = line["dir"].as_str().expect("dir").to_string();
        let msg = line["msg"].clone();
        let wire = parse(&dir, msg.clone()).unwrap_or_else(|e| panic!("{dir} {msg}: {e}"));
        // The union is untagged: the type surviving the round trip proves the right
        // variant matched, not merely some variant.
        assert_eq!(wire["type"], msg["type"], "{dir} {msg} parsed as {wire}");
        assert_eq!(wire["__nexow"], Value::Bool(true));
    }
}

#[test]
fn every_invalid_fixture_is_rejected() {
    for line in jsonl(&fixture_dir().join("invalid.jsonl")) {
        let dir = line["dir"].as_str().expect("dir");
        let why = line["why"].as_str().unwrap_or("?");
        assert!(
            parse(dir, line["msg"].clone()).is_err(),
            "accepted an invalid {dir} message ({why}): {}",
            line["msg"]
        );
    }
}

#[test]
fn a_message_never_parses_as_a_different_one_with_the_same_fields() {
    // Ready, Focus, BootDone and friends share an identical shape ({type} only); with an
    // unenforced discriminator the first variant would swallow all of them.
    for kind in [
        "ready",
        "focus",
        "boot:done",
        "room:subscribe",
        "room:unsubscribe",
    ] {
        let msg = serde_json::json!({ "__nexow": true, "type": kind });
        assert_eq!(parse("in", msg).expect(kind)["type"], kind);
    }
}

/// Validates real bridge traffic recorded by `bun run starter:smoke --capture <file>`.
/// `in` lines are what the real sandbox runtime sent and must ALL parse. `out` lines
/// come from the smoke harness's stand-in host and are only reported.
#[test]
#[ignore = "needs NEXOW_CONTRACT_CAPTURE=<capture.jsonl>"]
fn captured_traffic_matches_the_contract() {
    let path = PathBuf::from(
        std::env::var("NEXOW_CONTRACT_CAPTURE")
            .expect("set NEXOW_CONTRACT_CAPTURE to a capture file"),
    );
    let mut inbound_failures = Vec::new();
    let (mut inbound, mut outbound, mut outbound_failures) = (0, 0, 0);
    for line in jsonl(&path) {
        let dir = line["dir"].as_str().unwrap_or_default();
        let slug = line["slug"].as_str().unwrap_or("?");
        let msg = line["msg"].clone();
        let result = parse(dir, msg.clone());
        match dir {
            "in" => {
                inbound += 1;
                if let Err(e) = result {
                    inbound_failures.push(format!("{slug}: {e} — {msg}"));
                }
            }
            "out" => {
                outbound += 1;
                if let Err(e) = result {
                    outbound_failures += 1;
                    eprintln!("(harness host) {slug}: {e}");
                }
            }
            _ => {}
        }
    }
    eprintln!(
        "{inbound} inbound messages, {} rejected; {outbound} harness messages, {outbound_failures} rejected",
        inbound_failures.len()
    );
    assert!(inbound > 0, "the capture has no inbound traffic");
    assert!(
        inbound_failures.is_empty(),
        "real sandbox traffic the contract rejects:\n{}",
        inbound_failures.join("\n")
    );
}
