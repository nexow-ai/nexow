//! The desktop widget host, without Qt.
//!
//! Everything a host decides lives here, so it is testable without a window: checking
//! each message against the contract, linking widget code into the frame's entry URL,
//! the `ready` -> `init` handshake, and an answer for every request this host cannot
//! serve yet, so a widget's promise settles instead of hanging. The Qt shell (`app/`)
//! only moves JSON between the sandbox frame and [`WidgetHost`].

pub mod host;
pub mod link;
pub mod theme;

pub use host::{Handled, HostEvent, WidgetHost};
