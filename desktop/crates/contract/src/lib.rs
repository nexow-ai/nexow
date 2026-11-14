//! The host <-> widget sandbox wire protocol (window.postMessage), as Rust types.
//!
//! Generated at build time from `shared/widget-contract/widget-contract.schema.json`, the
//! language-neutral spec the web host is held to as well
//! (`test/widgets/widgetContract.test.ts`). Every message carries the envelope
//! `{ "__nexow": true, "type": "..." }`; the parse functions here check it, strip the
//! marker, and match the rest against one direction's union.

#[allow(
    clippy::all,
    clippy::pedantic,
    dead_code,
    missing_docs,
    unused_imports,
    irrefutable_let_patterns
)]
mod generated {
    include!(concat!(env!("OUT_DIR"), "/contract.rs"));
}

pub use generated::*;

use serde::{Serialize, de::DeserializeOwned};
use serde_json::{Map, Value};

/// The marker every bridge message carries. A frame drops anything without it.
pub const MARKER: &str = "__nexow";

/// Why a raw message was rejected.
#[derive(Debug)]
pub enum ParseError {
    /// Not a JSON object.
    NotAnObject,
    /// `__nexow` is missing or not literally `true`.
    NoMarker,
    /// `type` is missing or not a string.
    NoType,
    /// The envelope is fine but the message does not match this direction's union:
    /// an unknown type, a missing field, or a field of the wrong shape.
    Mismatch {
        /// The message's `type`.
        kind: String,
        /// serde's account of the mismatch.
        detail: String,
    },
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::NotAnObject => f.write_str("not a JSON object"),
            Self::NoMarker => f.write_str("missing the __nexow marker"),
            Self::NoType => f.write_str("missing a string `type`"),
            Self::Mismatch { kind, detail } => {
                write!(f, "'{kind}' does not match the contract: {detail}")
            }
        }
    }
}

impl std::error::Error for ParseError {}

/// Check the envelope and return the message with `__nexow` removed, plus its type.
pub fn open_envelope(value: Value) -> Result<(String, Map<String, Value>), ParseError> {
    let Value::Object(mut map) = value else {
        return Err(ParseError::NotAnObject);
    };
    if map.remove(MARKER) != Some(Value::Bool(true)) {
        return Err(ParseError::NoMarker);
    }
    let kind = match map.get("type") {
        Some(Value::String(s)) => s.clone(),
        _ => return Err(ParseError::NoType),
    };
    Ok((kind, map))
}

fn parse<T: DeserializeOwned>(value: Value) -> Result<T, ParseError> {
    let (kind, map) = open_envelope(value)?;
    serde_json::from_value(Value::Object(map)).map_err(|e| ParseError::Mismatch {
        kind,
        detail: e.to_string(),
    })
}

/// A message a widget frame posted up to the host.
pub fn parse_inbound(value: Value) -> Result<InboundMessage, ParseError> {
    parse(value)
}

/// A message a host posts down to a widget frame.
pub fn parse_outbound(value: Value) -> Result<OutboundMessage, ParseError> {
    parse(value)
}

/// A message a Wire ('link' mode) frame posted up to the host.
pub fn parse_link_inbound(value: Value) -> Result<LinkInboundMessage, ParseError> {
    parse(value)
}

/// A message a host posts down to a Wire frame.
pub fn parse_link_outbound(value: Value) -> Result<LinkOutboundMessage, ParseError> {
    parse(value)
}

/// Serialize a message for the wire: its own fields plus the `__nexow` marker.
pub fn to_wire<T: Serialize>(message: &T) -> Value {
    let mut value = serde_json::to_value(message).expect("contract types always serialize");
    if let Value::Object(map) = &mut value {
        map.insert(MARKER.to_string(), Value::Bool(true));
    }
    value
}
