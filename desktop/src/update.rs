//! Self-update for the portable Nexow.exe.
//!
//! A while after launch, and every few hours after that, the app asks the public downloads
//! repo for `latest.json` (tauri-plugin-updater, endpoint and public key in
//! tauri.conf.json). When it names a newer version, the app downloads that version's
//! `Nexow.exe`, which the updater only hands over once its signature checks out against
//! the public key built into this app (the private key signs releases in CI).
//!
//! The updater's own `install()` runs an installer; this app is a single portable exe, so it
//! swaps the file itself: Windows lets a running program's file be renamed, so the running
//! `Nexow.exe` becomes `Nexow.exe.old` and the new one takes its name. Nothing restarts
//! under the user: the new version starts the next time Nexow opens, and that launch
//! deletes the `.old` file.
//!
//! Off in debug builds and when NEXOW_DESKTOP_NO_UPDATE is set.

use std::{
    fs, io,
    path::{Path, PathBuf},
    thread,
    time::Duration,
};

use tauri::AppHandle;
use tauri_plugin_updater::UpdaterExt;

/// After launch, so the update check doesn't compete with the page loading.
const FIRST_CHECK: Duration = Duration::from_secs(20);
/// For an app left open for days.
const EVERY: Duration = Duration::from_secs(6 * 60 * 60);

/// Clears what the last update left behind and starts checking for updates.
pub fn start(app: &AppHandle) {
    if cfg!(debug_assertions) || std::env::var_os("NEXOW_DESKTOP_NO_UPDATE").is_some() {
        log::info!("update: off");
        return;
    }
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(e) => {
            log::warn!("update: off, no path to Nexow.exe ({e})");
            return;
        }
    };
    remove_leftover(&exe);

    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(FIRST_CHECK);
        // The version already swapped in: the running app is still the old one, so every
        // later check finds the same update.
        let mut staged: Option<String> = None;
        loop {
            match tauri::async_runtime::block_on(check_and_stage(&app, &exe, staged.as_deref())) {
                Ok(Some(version)) => {
                    log::info!("update: Nexow {version} is ready; it starts next time Nexow opens");
                    staged = Some(version);
                }
                Ok(None) => {}
                Err(e) => log::warn!("update: {e}"),
            }
            thread::sleep(EVERY);
        }
    });
}

/// Downloads and swaps in a newer version, if there is one. Returns its version.
async fn check_and_stage(
    app: &AppHandle,
    exe: &Path,
    staged: Option<&str>,
) -> Result<Option<String>, String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let Some(update) = updater
        .check()
        .await
        .map_err(|e| format!("check failed: {e}"))?
    else {
        return Ok(None);
    };
    if staged == Some(update.version.as_str()) {
        return Ok(None);
    }
    log::info!(
        "update: downloading Nexow {} (this is {})",
        update.version,
        update.current_version
    );
    // The updater checks the signature before handing the bytes over.
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| format!("download failed: {e}"))?;
    replace(exe, &bytes).map_err(|e| format!("could not replace {}: {e}", exe.display()))?;
    Ok(Some(update.version))
}

/// Where the running exe goes when a new one takes its place.
fn leftover(exe: &Path) -> PathBuf {
    exe.with_extension("exe.old")
}

/// Puts `bytes` (a whole Nexow.exe) where `exe` is. On any failure `exe` is left as it was.
fn replace(exe: &Path, bytes: &[u8]) -> io::Result<()> {
    if !bytes.starts_with(b"MZ") {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "the download is not a Windows program",
        ));
    }
    let new = exe.with_extension("exe.new");
    let old = leftover(exe);
    fs::write(&new, bytes)?;
    // A leftover from an earlier update that could not be deleted then.
    let _ = fs::remove_file(&old);
    if let Err(e) = fs::rename(exe, &old) {
        let _ = fs::remove_file(&new);
        return Err(e);
    }
    if let Err(e) = fs::rename(&new, exe) {
        let _ = fs::rename(&old, exe);
        let _ = fs::remove_file(&new);
        return Err(e);
    }
    Ok(())
}

fn remove_leftover(exe: &Path) {
    let old = leftover(exe);
    if old.exists() {
        match fs::remove_file(&old) {
            Ok(()) => log::info!("update: removed the previous version"),
            Err(e) => log::warn!("update: could not remove {} ({e})", old.display()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("nexow-update-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn swaps_in_the_new_exe_and_keeps_the_old_one_aside() {
        let dir = dir("swap");
        let exe = dir.join("Nexow.exe");
        fs::write(&exe, b"MZ old").unwrap();
        replace(&exe, b"MZ new").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"MZ new");
        assert_eq!(fs::read(dir.join("Nexow.exe.old")).unwrap(), b"MZ old");
        assert!(!dir.join("Nexow.exe.new").exists());

        // The next update replaces the leftover, and the next launch removes it.
        replace(&exe, b"MZ newer").unwrap();
        assert_eq!(fs::read(&exe).unwrap(), b"MZ newer");
        assert_eq!(fs::read(dir.join("Nexow.exe.old")).unwrap(), b"MZ new");
        remove_leftover(&exe);
        assert!(!dir.join("Nexow.exe.old").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn refuses_anything_but_a_windows_program() {
        let dir = dir("refuse");
        let exe = dir.join("Nexow.exe");
        fs::write(&exe, b"MZ old").unwrap();
        assert!(replace(&exe, b"<html>not found</html>").is_err());
        assert_eq!(fs::read(&exe).unwrap(), b"MZ old");
        assert!(!dir.join("Nexow.exe.old").exists());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn leaves_the_exe_alone_when_it_cannot_be_moved() {
        let dir = dir("missing");
        let exe = dir.join("Nexow.exe"); // not there: the rename fails
        assert!(replace(&exe, b"MZ new").is_err());
        assert!(!exe.exists());
        assert!(!dir.join("Nexow.exe.new").exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
