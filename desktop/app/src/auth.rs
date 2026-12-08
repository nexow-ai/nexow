//! `DesktopAuth`: OAuth sign-in through the system browser.
//!
//! Google refuses sign-in inside embedded browsers, and this window is one (Qt WebEngine),
//! whatever its user agent says. So when the page heads for a provider (Supabase's
//! `/auth/v1/authorize?provider=…`), Shell.qml stops that navigation and calls [`begin`]:
//!
//! 1. A one-shot server starts on 127.0.0.1, on a free port.
//! 2. The authorize URL's `redirect_to` is pointed at the web app's `/api/auth/desktop` route
//!    (server/api/auth/desktop.get.ts), with that port, a random `state`, and the path
//!    the page wanted to return to. Shell.qml opens the result in the system browser.
//! 3. The user signs in there. Supabase redirects to `/api/auth/desktop?…&code=…`, which
//!    redirects to `http://127.0.0.1:<port>/callback?state=…&next=…&code=…`.
//! 4. The server checks `state`, tells the browser it can close the tab, and [`finished`]
//!    hands Shell.qml `<origin><next>?code=…` to load. supabase-js in this window finishes
//!    the PKCE exchange with the verifier it stored before the page left.
//!
//! The code is worthless without that verifier, which never leaves this window. A newer
//! sign-in, or 10 minutes without one, retires the server.
//!
//! [`begin`]: qobject::DesktopAuth::begin
//! [`finished`]: qobject::DesktopAuth::finished

use core::pin::Pin;
use cxx_qt::{CxxQtType, Threading};
use cxx_qt_lib::QString;
use std::{
    io::{ErrorKind, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

#[cxx_qt::bridge]
pub mod qobject {
    unsafe extern "C++" {
        include!("cxx-qt-lib/qstring.h");
        type QString = cxx_qt_lib::QString;
    }

    extern "RustQt" {
        /// Sign-in through the system browser (see the module docs).
        #[qobject]
        #[qml_element]
        type DesktopAuth = super::DesktopAuthRust;

        /// Takes over a provider sign-in the page navigated to. Returns the URL to open in
        /// the system browser, or "" when `url` is not one (the page navigates as usual).
        /// `origin` is the web app's (ShellConfig.origin).
        #[qinvokable]
        fn begin(self: Pin<&mut DesktopAuth>, url: &QString, origin: &QString) -> QString;

        /// The sign-in came back: load `url` in the window to finish it.
        #[qsignal]
        fn finished(self: Pin<&mut DesktopAuth>, url: QString);

        /// The provider refused or the user cancelled, with its message.
        #[qsignal]
        fn failed(self: Pin<&mut DesktopAuth>, message: QString);
    }

    impl cxx_qt::Threading for DesktopAuth {}
}

/// How long a sign-in waits for the browser to come back.
const WAIT: Duration = Duration::from_secs(10 * 60);
/// The web app route that hands the browser's result to the loopback server.
/// Under /api/: the web app's service worker answers every other navigation with its
/// cached shell (a client-side 404 here), and /api/ is excluded in every worker already
/// installed, so browsers that visited Nexow before reach the server too.
const RETURN_PATH: &str = "/api/auth/desktop";

#[derive(Default)]
pub struct DesktopAuthRust {
    /// Bumped by each sign-in; a server whose sign-in is no longer the latest stops.
    generation: Arc<AtomicU64>,
}

impl qobject::DesktopAuth {
    pub fn begin(self: Pin<&mut Self>, url: &QString, origin: &QString) -> QString {
        let (url, origin) = (url.to_string(), origin.to_string());
        if !is_authorize_url(&url) {
            return QString::default();
        }
        let listener = match TcpListener::bind(("127.0.0.1", 0)) {
            Ok(listener) => listener,
            Err(e) => {
                tracing::warn!("sign-in: no loopback port ({e}); signing in inside the window");
                return QString::default();
            }
        };
        let port = match listener.local_addr() {
            Ok(addr) => addr.port(),
            Err(_) => return QString::default(),
        };
        let Some(state) = random_state() else {
            return QString::default();
        };
        let Some((external, next)) = rewrite_authorize(&url, &origin, port, &state) else {
            return QString::default();
        };

        let generation = self.rust().generation.clone();
        let mine = generation.fetch_add(1, Ordering::SeqCst) + 1;
        let qt_thread = self.qt_thread();
        tracing::info!("sign-in: continuing in the system browser (port {port})");
        thread::spawn(move || {
            let outcome = wait_for_callback(listener, &state, || {
                generation.load(Ordering::SeqCst) != mine
            });
            let queued = match outcome {
                Some(Callback::Code(code)) => {
                    tracing::info!("sign-in: the browser came back; finishing in the window");
                    let url = return_url(&origin, &next, &code);
                    qt_thread.queue(move |auth| auth.finished(QString::from(url.as_str())))
                }
                Some(Callback::Error(message)) => {
                    tracing::warn!("sign-in: the provider refused: {message}");
                    qt_thread.queue(move |auth| auth.failed(QString::from(message.as_str())))
                }
                Some(Callback::Ignore) | None => return,
            };
            if queued.is_err() {
                tracing::warn!("sign-in: the window is gone");
            }
        });
        QString::from(external.as_str())
    }
}

/// What a request to the loopback server meant.
#[derive(Debug, PartialEq, Eq)]
enum Callback {
    /// The provider's code.
    Code(String),
    /// The provider's error, for the user.
    Error(String),
    /// Not our callback (another path, a wrong state): keep waiting.
    Ignore,
}

/// A main-frame navigation to Supabase's provider sign-in, `…/auth/v1/authorize?provider=…`.
fn is_authorize_url(url: &str) -> bool {
    let Some((base, query)) = url.split_once('?') else {
        return false;
    };
    (base.starts_with("https://") || base.starts_with("http://"))
        && base.ends_with("/auth/v1/authorize")
        && query_value(query, "provider").is_some_and(|p| !p.is_empty())
}

/// `url` with `redirect_to` pointed at the web app's desktop return route, and the path
/// to come back to. The path is taken from the page's own `redirect_to` only when that is
/// on the app's origin; anything else returns to the root.
fn rewrite_authorize(url: &str, origin: &str, port: u16, state: &str) -> Option<(String, String)> {
    let (base, query) = url.split_once('?')?;
    let next = query_value(query, "redirect_to")
        .and_then(|target| {
            let rest = target.strip_prefix(origin)?;
            let path = rest.split(['?', '#']).next().unwrap_or("");
            match path {
                "" => Some("/".to_string()),
                p if p.starts_with('/') && !p.starts_with("//") => Some(p.to_string()),
                _ => None,
            }
        })
        .unwrap_or_else(|| "/".to_string());
    let redirect_to = format!(
        "{origin}{RETURN_PATH}?port={port}&state={}&next={}",
        encode(state),
        encode(&next)
    );
    let mut pairs: Vec<String> = query
        .split('&')
        .filter(|pair| !pair.is_empty() && pair.split('=').next() != Some("redirect_to"))
        .map(str::to_string)
        .collect();
    pairs.push(format!("redirect_to={}", encode(&redirect_to)));
    Some((format!("{base}?{}", pairs.join("&")), next))
}

/// Where the window goes to finish: the page it came from, with the code.
fn return_url(origin: &str, next: &str, code: &str) -> String {
    let separator = if next.contains('?') { '&' } else { '?' };
    format!("{origin}{next}{separator}code={}", encode(code))
}

/// The request target of one loopback request (`/callback?…`), judged against `state`.
fn parse_callback(target: &str, state: &str) -> Callback {
    let Some((path, query)) = target.split_once('?') else {
        return Callback::Ignore;
    };
    if path != "/callback" || query_value(query, "state").as_deref() != Some(state) {
        return Callback::Ignore;
    }
    if let Some(code) = query_value(query, "code").filter(|c| !c.is_empty()) {
        return Callback::Code(code);
    }
    match query_value(query, "error") {
        Some(error) => Callback::Error(
            query_value(query, "error_description")
                .filter(|d| !d.is_empty())
                .unwrap_or(error),
        ),
        None => Callback::Ignore,
    }
}

/// Serves the loopback listener until a callback with the right state arrives, `retired`
/// says a newer sign-in took over, or [`WAIT`] passes.
fn wait_for_callback(
    listener: TcpListener,
    state: &str,
    retired: impl Fn() -> bool,
) -> Option<Callback> {
    listener.set_nonblocking(true).ok()?;
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline && !retired() {
        match listener.accept() {
            Ok((stream, _)) => {
                if let Some(outcome) = answer(stream, state) {
                    return Some(outcome);
                }
            }
            Err(e) if e.kind() == ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(150))
            }
            Err(_) => thread::sleep(Duration::from_millis(150)),
        }
    }
    if !retired() {
        tracing::info!("sign-in: the browser did not come back in time");
    }
    None
}

/// Answers one request; `Some` once it was our callback.
fn answer(mut stream: TcpStream, state: &str) -> Option<Callback> {
    stream.set_nonblocking(false).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut head = Vec::new();
    let mut buf = [0u8; 2048];
    while !head.windows(4).any(|w| w == b"\r\n\r\n") && head.len() < 16 * 1024 {
        match stream.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => head.extend_from_slice(&buf[..n]),
        }
    }
    let head = String::from_utf8_lossy(&head);
    let target = head
        .lines()
        .next()
        .and_then(|line| line.strip_prefix("GET "))
        .and_then(|rest| rest.split(' ').next())
        .unwrap_or("");
    let outcome = parse_callback(target, state);
    let (status, body) = match &outcome {
        Callback::Code(_) => (
            "200 OK",
            page(
                "You're signed in",
                "You can close this tab and go back to Nexow.",
            ),
        ),
        Callback::Error(message) => (
            "200 OK",
            page(
                "Sign-in didn't finish",
                &format!("{}. Go back to Nexow and try again.", escape_html(message)),
            ),
        ),
        Callback::Ignore => ("404 Not Found", page("Nexow", "Nothing here.")),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
    (outcome != Callback::Ignore).then_some(outcome)
}

fn page(title: &str, text: &str) -> String {
    format!(
        "<!doctype html><html><head><meta charset=\"utf-8\"><title>{title} · Nexow</title>\
         <meta name=\"viewport\" content=\"width=device-width\"></head>\
         <body style=\"margin:0;min-height:100vh;display:grid;place-items:center;\
         font:16px/1.5 system-ui,sans-serif;background:#0b0b0c;color:#ededed\">\
         <main style=\"text-align:center;padding:24px\"><h1 style=\"font-size:22px;margin:0 0 8px\">{title}</h1>\
         <p style=\"margin:0;color:#a1a1aa\">{text}</p></main></body></html>"
    )
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

/// 32 random bytes as hex, or None when the OS has no randomness to give.
fn random_state() -> Option<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// The decoded value of `key` in a URL query (`a=1&b=2`).
fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').find_map(|pair| {
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        (decode(k)? == key).then(|| decode(v)).flatten()
    })
}

/// Percent-encodes everything but RFC 3986's unreserved characters.
fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// Decodes a query component (`%XX` and `+`); None when it is not valid UTF-8 or `%`.
fn decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'%' => {
                let hex = text.get(i + 1..i + 3)?;
                out.push(u8::from_str_radix(hex, 16).ok()?);
                i += 3;
            }
            b'+' => {
                out.push(b' ');
                i += 1;
            }
            b => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8(out).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    const ORIGIN: &str = "https://x.nexow.ai";
    const AUTHORIZE: &str = "https://abc.supabase.co/auth/v1/authorize?provider=google\
        &redirect_to=https%3A%2F%2Fx.nexow.ai%2Fcommunity&scopes=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email\
        &prompt=select_account&code_challenge=abc&code_challenge_method=s256";

    #[test]
    fn recognises_only_provider_sign_ins() {
        assert!(is_authorize_url(AUTHORIZE));
        assert!(is_authorize_url(
            "https://auth.nexow.ai/auth/v1/authorize?provider=github"
        ));
        assert!(!is_authorize_url(
            "https://abc.supabase.co/auth/v1/authorize"
        ));
        assert!(!is_authorize_url(
            "https://abc.supabase.co/auth/v1/authorize?provider="
        ));
        assert!(!is_authorize_url(
            "https://abc.supabase.co/auth/v1/token?provider=google"
        ));
        assert!(!is_authorize_url("https://x.nexow.ai/?provider=google"));
        assert!(!is_authorize_url(
            "file:///auth/v1/authorize?provider=google"
        ));
    }

    #[test]
    fn points_redirect_to_at_the_desktop_return_route() {
        let (url, next) = rewrite_authorize(AUTHORIZE, ORIGIN, 53682, "s1").unwrap();
        assert_eq!(next, "/community");
        let (base, query) = url.split_once('?').unwrap();
        assert_eq!(base, "https://abc.supabase.co/auth/v1/authorize");
        assert_eq!(
            query_value(query, "redirect_to").as_deref(),
            Some("https://x.nexow.ai/api/auth/desktop?port=53682&state=s1&next=%2Fcommunity")
        );
        // Everything else the page asked for is kept, PKCE challenge included.
        assert_eq!(query_value(query, "provider").as_deref(), Some("google"));
        assert_eq!(
            query_value(query, "prompt").as_deref(),
            Some("select_account")
        );
        assert_eq!(query_value(query, "code_challenge").as_deref(), Some("abc"));
        assert_eq!(query.matches("redirect_to=").count(), 1);
    }

    #[test]
    fn returns_to_the_root_from_another_origin_or_none() {
        let elsewhere = AUTHORIZE.replace("x.nexow.ai", "evil.example");
        assert_eq!(
            rewrite_authorize(&elsewhere, ORIGIN, 1, "s").unwrap().1,
            "/"
        );
        let none = "https://abc.supabase.co/auth/v1/authorize?provider=google";
        assert_eq!(rewrite_authorize(none, ORIGIN, 1, "s").unwrap().1, "/");
        let root = "https://a.supabase.co/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Fx.nexow.ai";
        assert_eq!(rewrite_authorize(root, ORIGIN, 1, "s").unwrap().1, "/");
        let lookalike = "https://a.supabase.co/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Fx.nexow.ai.evil.example%2Fa";
        assert_eq!(rewrite_authorize(lookalike, ORIGIN, 1, "s").unwrap().1, "/");
    }

    #[test]
    fn judges_callbacks_by_path_and_state() {
        assert_eq!(
            parse_callback("/callback?state=s1&next=%2F&code=c-1", "s1"),
            Callback::Code("c-1".into())
        );
        assert_eq!(
            parse_callback("/callback?state=s2&code=c", "s1"),
            Callback::Ignore
        );
        assert_eq!(parse_callback("/callback?code=c", "s1"), Callback::Ignore);
        assert_eq!(parse_callback("/favicon.ico", "s1"), Callback::Ignore);
        assert_eq!(
            parse_callback("/other?state=s1&code=c", "s1"),
            Callback::Ignore
        );
        assert_eq!(
            parse_callback(
                "/callback?state=s1&error=access_denied&error_description=User+cancelled",
                "s1"
            ),
            Callback::Error("User cancelled".into())
        );
        assert_eq!(
            parse_callback("/callback?state=s1&error=server_error", "s1"),
            Callback::Error("server_error".into())
        );
    }

    #[test]
    fn builds_the_return_url() {
        assert_eq!(
            return_url(ORIGIN, "/", "a b"),
            "https://x.nexow.ai/?code=a%20b"
        );
        assert_eq!(
            return_url(ORIGIN, "/p?x=1", "c"),
            "https://x.nexow.ai/p?x=1&code=c"
        );
    }

    #[test]
    fn encodes_and_decodes() {
        assert_eq!(encode("/a b?c=d&e"), "%2Fa%20b%3Fc%3Dd%26e");
        assert_eq!(decode("%2Fa+b%20c").as_deref(), Some("/a b c"));
        assert_eq!(decode("%zz"), None);
        assert_eq!(decode("%2"), None);
        assert_eq!(decode(&encode("ñ €")).as_deref(), Some("ñ €"));
    }

    #[test]
    fn serves_one_callback_and_ignores_strays() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || wait_for_callback(listener, "s1", || false));
        let get = |target: &str| {
            let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
            write!(stream, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
            let mut response = String::new();
            stream.read_to_string(&mut response).unwrap();
            response
        };
        assert!(get("/favicon.ico").starts_with("HTTP/1.1 404"));
        assert!(get("/callback?state=wrong&code=x").starts_with("HTTP/1.1 404"));
        let ok = get("/callback?state=s1&next=%2F&code=the-code");
        assert!(ok.starts_with("HTTP/1.1 200"));
        assert!(ok.contains("You're signed in"));
        assert_eq!(
            server.join().unwrap(),
            Some(Callback::Code("the-code".into()))
        );
    }

    #[test]
    fn a_newer_sign_in_retires_the_server() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        assert_eq!(wait_for_callback(listener, "s1", || true), None);
    }

    #[test]
    fn states_are_random_hex() {
        let (a, b) = (random_state().unwrap(), random_state().unwrap());
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|c| c.is_ascii_hexdigit()));
        assert_ne!(a, b);
    }
}
