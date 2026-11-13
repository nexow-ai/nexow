//! The palette a widget is booted with, mirroring `widgetTheme()` in app/widgets/theme.ts.

use nexow_contract::{WidgetTheme, WidgetThemeColors};

/// The built-in light or dark palette, with no Appearance overrides.
pub fn default_theme(dark: bool) -> WidgetTheme {
    let [background, text, grid, up, down, accent] = if dark {
        [
            "#0a0a0a", "#e5e5e5", "#262626", "#22c55e", "#ef4444", "#3b82f6",
        ]
    } else {
        [
            "#ffffff", "#171717", "#e5e5e5", "#16a34a", "#dc2626", "#2563eb",
        ]
    };
    WidgetTheme {
        dark,
        colors: WidgetThemeColors {
            background: background.into(),
            text: text.into(),
            grid: grid.into(),
            up: up.into(),
            down: down.into(),
            accent: accent.into(),
        },
    }
}
