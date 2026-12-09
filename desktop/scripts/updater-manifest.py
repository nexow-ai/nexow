"""Writes latest.json, the manifest the app's updater reads (src/update.rs).

    python desktop/scripts/updater-manifest.py TAG SIGNATURE_FILE OUT

TAG is the release tag (desktop-v0.3.0); SIGNATURE_FILE is Nexow.exe.sig from
`tauri signer sign`. The download URL points at that tag's Nexow.exe in the public
downloads repo, so it keeps working after newer releases come out.
"""
import datetime
import json
import sys

tag, signature_file, out = sys.argv[1:4]
version = tag.removeprefix("desktop-v")
manifest = {
    "version": version,
    "notes": f"Nexow desktop {version}",
    "pub_date": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "platforms": {
        "windows-x86_64": {
            "signature": open(signature_file, encoding="utf-8").read().strip(),
            "url": f"https://github.com/nexow-ai/nexow-desktop/releases/download/{tag}/Nexow.exe",
        }
    },
}
with open(out, "w", encoding="utf-8", newline="\n") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
print(f"{out}: Nexow {version}")
