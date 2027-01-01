---
description: "Download the latest Monky for Windows, macOS, Android or iPhone, pick the right file and learn how to install and update it."
title: Download
---

# Download

The buttons below point straight at the files from the latest release — no need to hunt for anything on GitHub. If you'd rather not install anything, use the [web version](https://monkyweb.vercel.app/) in your browser.

<DownloadPanel lang="en" />

## Which file to pick

| System | File | Note |
|---|---|---|
| Windows 10/11 (x64) | `Monky-<version>-win-x64-setup.exe` | Installer — lets you pick the folder |
| Windows 10/11 (x64) | `Monky-<version>-win-x64-portable.exe` | Installs nothing, just run it |
| macOS (Intel / Apple Silicon) | `Monky-<version>-mac-<arch>.dmg` | Pick `x64` (Intel) or `arm64` (M1/M2/M3+) |
| Android 7.0 or newer | `Monky-<version>-android.apk` | Install it straight on the phone |
| iPhone and iPad (iOS 16.4 or newer) | `Monky-<version>-ios.ipa` | No Apple signature: see [iPhone and iPad](#iphone-and-ipad) |

## After downloading

Windows and macOS can warn because the app does not yet have a distribution
signature recognized by those systems. A warning alone proves neither
corruption nor safety.

Before allowing execution, confirm the official source and
[verify the release](/en/verificar-releases). After checking the file:

- **Windows**: when SmartScreen offers it, use _More info › Run anyway_.
- **macOS**: try the app's context-menu Open action and consult **Privacy & Security** in System Settings. Options vary with the macOS version.

### macOS: "The application is damaged and can't be opened"

This message can result from Gatekeeper quarantine and missing notarization.
Do not rule out an incomplete or modified download: check the original
`.dmg` checksum before changing system protections.

After verifying the source, moving **Monky.app** to *Applications* and deciding
to authorize that copy, remove only this app's quarantine:

```bash
xattr -dr com.apple.quarantine /Applications/Monky.app
```

Try opening it again. If still blocked, keep the error message and check
system compatibility. Do not disable Gatekeeper globally or remove protections
from other folders to troubleshoot.

### Android

Open the `.apk` on the phone. The first time, Android asks you to let the
browser (or the file manager) install apps: allow it for that one only.
A new version installs over the previous one and keeps the identity and the
settings.

### iPhone and iPad

The `.ipa` does not carry Apple's signature yet, which only an Apple developer
account provides. So the iPhone will not install it from the browser: install
it from a computer with [AltStore](https://altstore.io) or
[Sideloadly](https://sideloadly.io), which sign the app with your Apple ID.

- With a free Apple ID, that signature lasts 7 days. AltStore renews it on its
  own while the computer is on the same network; with Sideloadly, install again.
- Installing through TestFlight or the App Store is not available yet.

## Updates

The app tells you when a new version is out. You can also check under **Settings › About and Updates › Check for updates**.

During a check or download, use **Cancel** or the notice's **×** to stop the
operation. Once installation starts (or the install image opens on macOS),
cancelling through Monky is no longer available.

If you host servers on this computer, the app checks registered bots before
updating, even when the server is stopped or the bot is offline. When a bot's
last recorded protocol is incompatible, the warning names the server and bot;
choose **Not now** or **Install anyway**. If compatibility cannot be confirmed,
you can **Try again**, close the warning or **Install without verifying**.
People who only join remote servers do not receive this warning: updating the
client does not update those servers or their bots.

On Windows the update applies itself: Monky downloads it, installs it and reopens.

On macOS the system will not replace an app that is running, so Monky downloads the `.dmg`, opens the install window and then **closes itself**. Drag Monky into your *Applications* folder, confirm the replacement and open the app again.

To confirm the file you downloaded is the one we published, see [Verify Releases](/en/verificar-releases) — every release ships SHA-256 checksums and a Cosign signature.

## About the beta channel

Betas ship ahead of the stable release so you can try what is coming next. They go through the same build and signing pipeline, but may carry problems that have not surfaced yet. If you just want to use Monky, stay on stable.

You can receive betas through the app itself, without downloading anything by hand, under **Settings › About and Updates**.

### Going back to a previous version

If a new version brought a problem, or you want to leave a beta, use
**Install a previous version**, also under **Settings › About and Updates**.
Click **Choose version**, pick the version and confirm. Monky downloads that
version, closes and opens again on it, like an update. Every previous version
is listed, the older ones loading as you scroll to the end of the list. Those
your computer cannot install appear disabled, with the reason
next to them: no installer for your system, older than v35.0.8-beta (they can no
longer join current servers) or unable to open the data of the servers hosted on it.

- Leaving a beta for a stable version turns off receiving betas.
- Monky does not offer the version you left again on its own: it only tells you
  once a newer one comes out. **Check for updates** still shows whatever there is.
- Servers never go back a version. If you host servers on this computer, the
  versions that cannot open their data appear disabled, and Monky checks again
  before installing. If one already uses data from a newer version, the install
  is refused and the notice names the server in the way.

The server CLI does not offer this: `monky update` never installs an older
version.

## About the CLI

The CLI is for hosting a server without a graphical interface, such as on a VPS. The full command reference is in [Monky CLI](/en/cli), and the hosting guide is in [Host on a VPS](/en/hospedar-em-vps).
