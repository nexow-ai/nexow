//! One widget frame's host: the desktop counterpart of the web app's `useWidgetBridge`.
//!
//! The walking skeleton serves the boot handshake and the frame's own reporting (logs,
//! errors, boot:done, state). Every request it cannot serve yet is still ANSWERED, with
//! the error response the contract pairs it with, so the widget's promise rejects
//! (and the widget can render its "unavailable" state) instead of waiting forever.

use crate::link::link_single_file;
use nexow_contract::{
    FrameMode, InboundMessage, Init, InitType, WidgetTheme, open_envelope, parse_inbound, to_wire,
};
use serde_json::{Map, Value, json};

/// What the skeleton answers a request it cannot serve with.
pub const UNSERVED: &str = "Not available in the Nexow desktop app yet.";

/// Requests answered with `{reqId, error}` on `<kind>:response`.
const PLAIN_REQUESTS: &[&str] = &[
    "data:request",
    "embed:request",
    "store:request",
    "persistence:request",
    "files:request",
    "glance:request",
    "usage:request",
    "scores:request",
    "api:request",
    "room:request",
    "wallet:request",
];

/// App-surface requests and their `{ok:false, error}` responses: only `ok:false` rejects.
const OK_ENVELOPE_REQUESTS: &[(&str, &str)] = &[
    ("backend:call", "backend:response"),
    ("app:request", "app:response"),
    ("db:query", "db:response"),
    ("realtime:publish", "realtime:response"),
];

/// What one inbound message amounted to.
#[derive(Debug, Clone, PartialEq)]
pub enum HostEvent {
    /// The frame loaded; the reply carries `init`.
    Ready,
    /// The widget's render() settled.
    Booted,
    /// A console line from the widget.
    Log { level: String, message: String },
    /// An uncaught error in the widget.
    Error(String),
    /// The widget persisted its state.
    StateSaved,
    /// A request this host cannot serve; the reply carries its error response.
    Unserved { kind: String },
    /// A valid message this host has nothing to do with yet (focus, keydown, ...).
    Ignored { kind: String },
    /// The message does not match the contract. A request is still answered.
    Rejected(String),
    /// The widget answered a [`WidgetHost::capture_request`]: a PNG data URL, or why not.
    Captured {
        data_url: Option<String>,
        error: Option<String>,
    },
}

/// The outcome of [`WidgetHost::receive`]: what happened, and what to post back.
#[derive(Debug, Clone, PartialEq)]
pub struct Handled {
    pub event: HostEvent,
    /// Messages for the frame, already in wire form (with the `__nexow` marker).
    pub replies: Vec<Value>,
}

impl Handled {
    fn event(event: HostEvent) -> Self {
        Self {
            event,
            replies: Vec::new(),
        }
    }
}

/// The host side of one widget frame.
pub struct WidgetHost {
    entry: Result<String, String>,
    theme: WidgetTheme,
    state: Map<String, Value>,
    booted: bool,
    /// The host's own correlation ids, for requests IT sends (capture:request).
    next_req_id: i64,
}

impl WidgetHost {
    /// A host for a single-file widget, linked once up front.
    pub fn new(source: &str, theme: WidgetTheme) -> Self {
        Self {
            entry: link_single_file(source),
            theme,
            state: Map::new(),
            booted: false,
            next_req_id: 0,
        }
    }

    /// Ask the widget to rasterize its own root (the frame is opaque-origin, so only the
    /// widget can). Answered by a `capture:result`, reported as [`HostEvent::Captured`].
    pub fn capture_request(&mut self) -> Value {
        self.next_req_id += 1;
        json!({
            "__nexow": true,
            "type": "capture:request",
            "reqId": self.next_req_id,
            "opts": { "pixelRatio": 1 }
        })
    }

    /// Whether the widget's render() has settled in the current document.
    pub fn is_booted(&self) -> bool {
        self.booted
    }

    /// The `init` that boots the frame.
    pub fn init_message(&self) -> Value {
        let init = Init {
            type_: InitType::Init,
            mode: FrameMode::Widget,
            entry_url: self.entry.clone().ok(),
            link_error: self.entry.clone().err(),
            imports: Default::default(),
            theme: Some(self.theme.clone()),
            state: self.state.clone(),
            user: None,
            app_origin: Some(String::new()),
        };
        let mut wire = to_wire(&init);
        // The generated type skips an empty state and an absent user; the web host
        // always sends both, and the sandbox hands them straight to ctx.
        if let Value::Object(map) = &mut wire {
            map.entry("state")
                .or_insert_with(|| Value::Object(Map::new()));
            map.entry("user").or_insert(Value::Null);
        }
        wire
    }

    /// Handle one message the frame posted, given as JSON text (the relay's form).
    pub fn receive_json(&mut self, text: &str) -> Handled {
        match serde_json::from_str::<Value>(text) {
            Ok(value) => self.receive(value),
            Err(e) => Handled::event(HostEvent::Rejected(format!("not JSON: {e}"))),
        }
    }

    /// Handle one message the frame posted.
    pub fn receive(&mut self, value: Value) -> Handled {
        let unserved = unserved_reply(&value);
        match parse_inbound(value) {
            Ok(InboundMessage::Ready(_)) => {
                self.booted = false;
                Handled {
                    event: HostEvent::Ready,
                    replies: vec![self.init_message()],
                }
            }
            Ok(InboundMessage::BootDone(_)) => {
                self.booted = true;
                Handled::event(HostEvent::Booted)
            }
            Ok(InboundMessage::Log(log)) => Handled::event(HostEvent::Log {
                level: log.level.unwrap_or_else(|| "log".into()),
                message: log.message.unwrap_or_default(),
            }),
            Ok(InboundMessage::ErrorReport(e)) => {
                Handled::event(HostEvent::Error(e.message.unwrap_or_default()))
            }
            Ok(InboundMessage::StateSet(s)) => {
                self.state = s.state;
                Handled::event(HostEvent::StateSaved)
            }
            Ok(InboundMessage::CaptureResult(r)) => Handled::event(HostEvent::Captured {
                data_url: r.data_url,
                error: r.error,
            }),
            Ok(other) => match unserved {
                Some((kind, reply)) => Handled {
                    event: HostEvent::Unserved { kind },
                    replies: vec![reply],
                },
                None => Handled::event(HostEvent::Ignored {
                    kind: kind_of(&other),
                }),
            },
            Err(err) => Handled {
                event: HostEvent::Rejected(err.to_string()),
                replies: unserved.map(|(_, reply)| reply).into_iter().collect(),
            },
        }
    }
}

/// The `type` of a parsed message, read back off its wire form.
fn kind_of(message: &InboundMessage) -> String {
    to_wire(message)["type"]
        .as_str()
        .unwrap_or_default()
        .to_string()
}

/// The error response for a request this host cannot serve, if `raw` is one.
///
/// Works on the raw message so a MALFORMED request (a bad method, a missing field) is
/// answered too: the contract says a host must settle it rather than drop it. It only
/// needs a valid envelope and the id the frame correlates on.
fn unserved_reply(raw: &Value) -> Option<(String, Value)> {
    let (kind, map) = open_envelope(raw.clone()).ok()?;
    if kind == "data:subscribe" {
        let sub_id = map.get("subId")?.as_i64()?;
        return Some((
            kind,
            json!({ "__nexow": true, "type": "data:tick", "subId": sub_id, "error": UNSERVED }),
        ));
    }
    let req_id = map.get("reqId")?.as_i64()?;
    if PLAIN_REQUESTS.contains(&kind.as_str()) {
        let response = kind.replace(":request", ":response");
        return Some((
            kind,
            json!({ "__nexow": true, "type": response, "reqId": req_id, "error": UNSERVED }),
        ));
    }
    let (_, response) = OK_ENVELOPE_REQUESTS.iter().find(|(req, _)| *req == kind)?;
    Some((
        kind,
        json!({ "__nexow": true, "type": response, "reqId": req_id, "ok": false, "error": UNSERVED }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme::default_theme;
    use nexow_contract::parse_outbound;

    fn host() -> WidgetHost {
        WidgetHost::new(
            "export default { render(ctx) { ctx.mount.textContent = 'hi' } }",
            default_theme(false),
        )
    }

    fn msg(v: Value) -> Value {
        let mut v = v;
        v["__nexow"] = Value::Bool(true);
        v
    }

    #[test]
    fn ready_is_answered_with_a_contract_valid_init() {
        let mut h = host();
        let out = h.receive(msg(json!({ "type": "ready" })));
        assert_eq!(out.event, HostEvent::Ready);
        let init = &out.replies[0];
        parse_outbound(init.clone()).expect("init must match the contract");
        assert_eq!(init["mode"], "widget");
        assert!(
            init["entryUrl"]
                .as_str()
                .unwrap()
                .starts_with("data:text/javascript;charset=utf-8;base64,")
        );
        // Sent explicitly, like the web host, even though the generated type would skip them.
        assert_eq!(init["state"], json!({}));
        assert_eq!(init["user"], Value::Null);
    }

    #[test]
    fn a_link_failure_boots_into_the_error_path() {
        let mut h = WidgetHost::new("", default_theme(true));
        let init = h.receive(msg(json!({ "type": "ready" }))).replies.remove(0);
        assert!(init.get("entryUrl").is_none());
        assert_eq!(init["linkError"], "this widget has no code yet.");
        parse_outbound(init).unwrap();
    }

    #[test]
    fn state_survives_into_the_next_init() {
        let mut h = host();
        h.receive(msg(
            json!({ "type": "state:set", "state": { "tab": "news" } }),
        ));
        let init = h.receive(msg(json!({ "type": "ready" }))).replies.remove(0);
        assert_eq!(init["state"], json!({ "tab": "news" }));
    }

    #[test]
    fn boot_done_and_logs_are_reported() {
        let mut h = host();
        assert!(!h.is_booted());
        assert_eq!(
            h.receive(msg(json!({ "type": "boot:done" }))).event,
            HostEvent::Booted
        );
        assert!(h.is_booted());
        assert_eq!(
            h.receive(msg(
                json!({ "type": "log", "level": "warn", "message": "x" })
            ))
            .event,
            HostEvent::Log {
                level: "warn".into(),
                message: "x".into()
            }
        );
    }

    #[test]
    fn every_unserved_request_gets_its_contract_valid_error_response() {
        let mut h = host();
        let requests = [
            json!({ "type": "data:request", "reqId": 1, "method": "history", "params": {} }),
            json!({ "type": "embed:request", "reqId": 2, "method": "web" }),
            json!({ "type": "store:request", "reqId": 3, "method": "get", "key": "k" }),
            json!({ "type": "persistence:request", "reqId": 61, "method": "flush" }),
            json!({ "type": "files:request", "reqId": 4, "method": "list" }),
            json!({ "type": "glance:request", "reqId": 5, "method": "set" }),
            json!({ "type": "usage:request", "reqId": 6, "method": "list" }),
            json!({ "type": "scores:request", "reqId": 7, "method": "board" }),
            json!({ "type": "api:request", "reqId": 8, "method": "info" }),
            json!({ "type": "room:request", "reqId": 9, "method": "info" }),
            json!({ "type": "wallet:request", "reqId": 10, "method": "address" }),
            json!({ "type": "backend:call", "reqId": 11, "name": "quote" }),
            json!({ "type": "app:request", "reqId": 12, "method": "me" }),
            json!({ "type": "db:query", "reqId": 13, "collection": "orders" }),
            json!({ "type": "realtime:publish", "reqId": 14, "channel": "c", "event": "e" }),
            json!({ "type": "data:subscribe", "subId": 15, "params": {} }),
        ];
        for request in requests {
            let out = h.receive(msg(request.clone()));
            assert!(
                matches!(out.event, HostEvent::Unserved { .. }),
                "{request}: {:?}",
                out.event
            );
            let reply = out
                .replies
                .first()
                .unwrap_or_else(|| panic!("{request} got no reply"));
            parse_outbound(reply.clone()).unwrap_or_else(|e| panic!("{request} -> {reply}: {e}"));
            let id = request
                .get("reqId")
                .or_else(|| request.get("subId"))
                .unwrap();
            assert!(
                reply["reqId"] == *id || reply["subId"] == *id,
                "{reply} is not correlated"
            );
        }
    }

    #[test]
    fn a_malformed_request_is_still_answered() {
        let mut h = host();
        let out = h.receive(msg(
            json!({ "type": "data:request", "reqId": 7, "method": "dropTables" }),
        ));
        assert!(matches!(out.event, HostEvent::Rejected(_)));
        assert_eq!(out.replies[0]["type"], "data:response");
        assert_eq!(out.replies[0]["reqId"], 7);
    }

    #[test]
    fn foreign_and_unknown_messages_get_nothing() {
        let mut h = host();
        for raw in [
            json!({ "type": "data:request", "reqId": 1, "method": "history" }),
            json!({ "__nexow": true, "type": "admin:eval", "reqId": 1 }),
            json!("ready"),
        ] {
            let out = h.receive(raw.clone());
            assert!(matches!(out.event, HostEvent::Rejected(_)), "{raw}");
            assert!(out.replies.is_empty(), "{raw} was answered");
        }
        assert!(matches!(
            h.receive_json("{not json").event,
            HostEvent::Rejected(_)
        ));
    }

    #[test]
    fn capture_round_trip() {
        let mut h = host();
        let first = h.capture_request();
        let second = h.capture_request();
        parse_outbound(first.clone()).expect("capture:request must match the contract");
        assert_ne!(first["reqId"], second["reqId"]);
        let out = h.receive(msg(json!({
            "type": "capture:result", "reqId": 1, "dataUrl": "data:image/png;base64,AA==", "width": 1, "height": 1
        })));
        assert_eq!(
            out.event,
            HostEvent::Captured {
                data_url: Some("data:image/png;base64,AA==".into()),
                error: None
            }
        );
        assert!(out.replies.is_empty());
    }

    #[test]
    fn chrome_messages_are_ignored_not_rejected() {
        let mut h = host();
        let out = h.receive(msg(
            json!({ "type": "keydown", "key": "k", "code": "KeyK" }),
        ));
        assert_eq!(
            out.event,
            HostEvent::Ignored {
                kind: "keydown".into()
            }
        );
        assert!(out.replies.is_empty());
    }
}
