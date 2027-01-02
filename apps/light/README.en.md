# Monky Light

[Português (Brasil)](README.md)

Native **headless** Monky Light core, under development. It connects to a Monky
server and participates in P2P and SFU voice calls without a resident window
or browser. A tray interface (`--tray`), with chat and settings windows, already
exists; the Windows installer ships in Monky's beta versions.

The core does not depend on Electron, Node, or a webview at runtime. Node is a
build tool: it compiles `@monky/shared` and generates the C++ contracts before
native compilation. Targets are Windows x64 and macOS 12+ Intel/Apple Silicon.
Local execution was available on Windows; the macOS CI matrix is prepared,
but does not replace actual platform qualification.

## Building

Development prerequisites:

- Node.js 22 or newer and the monorepo's npm dependencies.
- CMake 3.28 through 3.31. The pinned SDP dependency does not yet support CMake 4.
- Windows x64: Visual Studio 2022/Build Tools with C++ tools and the Windows SDK.
  The script also discovers Visual Studio's bundled CMake.
- macOS 12 or newer: Xcode development tools and CMake. Intel and Apple Silicon use separate
  build directories.

Run from the repository root:

```powershell
npm run build:light
```

On macOS, select an architecture when needed:

```text
npm run build:light -- --arch x64
npm run build:light -- --arch arm64
```

Outputs go to `apps\light\build\windows-x64`, `macos-x64`, or `macos-arm64`.
The script builds the `Release` configuration. To use CMake outside `PATH`,
set `MONKY_LIGHT_CMAKE` to the executable's path.
`--version 1.2.3` records the version the system shows in the program's
properties; without it, it stays `0.0.0`, which marks a build that is not a release.

The icon (`resources/monky-light.ico` and `.icns`) is drawn from the Monky logo
by `node scripts/generate-light-icons.js`.

### Testing without building

Every CI run keeps the Light that passed the tests for 7 days, under
*Artifacts*: `monky-light-windows-x64`, `monky-light-macos-x64`, and
`monky-light-macos-arm64`. Downloading requires being signed in to GitHub. This is
not a release: nothing in it is signed.

- **Windows:** extract it and open `monky-light.exe`. If SmartScreen warns, use
  *More info › Run anyway*. The same package has the installer (see *Windows
  installer*).
- **macOS:** extract the `monky-light.zip` inside the package and release the
  application before opening it: `xattr -dr com.apple.quarantine monky-light.app`.

To keep away from the real profile, set `MONKY_LIGHT_PROFILE` to a disposable
folder before opening it (see *Opening as an application*).

## Running the core

Use a disposable server from the same branch/protocol version and a dedicated
Light profile, never the installed Monky profile. The profile's parent must
exist; the program creates the final directory. Windows example (adjust the
address to the local server you started):

```powershell
& .\apps\light\build\windows-x64\bin\monky-light.exe `
  --profile "$env:LOCALAPPDATA\Monky-Light-development" `
  --server ws://127.0.0.1:8080 --nickname Light
```

The macOS executable is inside the `monky-light.app` bundle under `bin` in the
architecture's build directory. Run the bundle's executable from a terminal to
keep stdin and stdout available. The bundle declares its microphone usage purpose.

`--help` lists the options. `--tray` adds the tray interface, described below.
`--channel` takes a voice channel ID;
`--muted`/`--deafened` apply preferences from entry. If the server requires a
password, supply `MONKY_LIGHT_PASSWORD` in the process environment, not on the
command line. It is not saved in the profile.

`--server` also accepts a Monky invitation link (`https://monkyweb.vercel.app/invite/<name>#~…`
or `monky://#~…`), read as the desktop app reads it: Light joins the invitation's
address, uses the invitation's password when `MONKY_LIGHT_PASSWORD` is not set
and, if the invitation carries the server's identity key, expects that key.
That is how Light joins again a server whose key changed (see below).
When the invitation carries several server addresses, Light uses only the main one.
A channel link enters only the server: Light ignores the link's channel, and
the call is still chosen with `--channel`, the `join` command or the tray.

Output consists of JSON events, including `authenticated` with the server name
the channel list and, in `occupants`, who is in each visible voice channel.
`channels-changed` arrives whenever the channel list changes, and
`voice-occupancy`, with the whole `occupants`, when someone enters, leaves,
changes channel, or mutes.
Enter one JSON object per line in the terminal, using the received channel ID:

```json
{"command":"channels"}
{"command":"join","channelId":"CHANNEL-ID"}
{"command":"mute","enabled":true}
{"command":"deafen","enabled":false}
{"command":"devices"}
{"command":"set-input","deviceId":"DEVICE-ID"}
{"command":"set-output","deviceId":null}
{"command":"set-input-mode","mode":"push_to_talk"}
{"command":"ptt","active":true}
{"command":"set-volume","sessionId":"SESSION-ID","volume":150}
{"command":"set-language","language":"en"}
{"command":"chat-history","channelId":"TEXT-CHANNEL-ID"}
{"command":"chat-send","channelId":"TEXT-CHANNEL-ID","content":"hi"}
{"command":"stats","id":"my-query"}
{"command":"leave"}
{"command":"reconnect"}
{"command":"quit"}
```

`enabled:false` undoes mute/deafen. Server restrictions still apply, and so does
the channel's Speak permission: without it, the microphone stays closed.
`voice-policy` carries the policy in force (`muted`, `deafened`, `serverMuted`,
`serverDeafened`, `permissionMuted`, `suppressMicrophone`, and
`suppressPlayback`), in the same shape as the `policy` of `state`. `stats`
queries devices and RTP on demand; the core does not periodically collect
telemetry. EOF, Ctrl+C, and `quit` close the connection and media. On Windows,
closing the console window or losing whoever reads the events also leaves the
call and logs out of the server; in the latter case the process exits with code 1.
Closing the console exits with code 0, also on Windows 10 and Windows Server
2022, which shut a closed console down before Light finishes logging out.

### Audio devices

`devices` answers with `audio-devices`: physical inputs and outputs (`id` and
`name`) and the saved preference. The list is created on demand, on a
temporary thread, and releases the audio device module right after; outside a
call no device remains open. On Windows, the `id` is the Core Audio endpoint ID.
The macOS ADM exposes no identifier, so the name is used there instead.

`set-input`/`set-output` take the `id` of a listed device, or `null` to follow
the system default device. The choice is saved in `monky-light-settings.json`
in the profile and applies immediately if a call is active, restarting only the
changed direction. Mute and deafen continue to apply: a switch never reopens a
stopped microphone. Each effective change emits `audio-device-selected` with the
requested device, the device in use, and `fallback`.

If the chosen device is not present (removed, disabled, or never connected),
the call uses the system default with `fallback:true`, without failing.
Windows and macOS device notifications are event-driven, without polling; after
a burst of changes the core emits `audio-devices-changed`, reapplies the
preference, and returns to the chosen device when it is reconnected. Windows
uses the Core Audio ADM (`kWindowsCoreAudio2`) with automatic stream restart.
Device removal and reconnection on macOS still require qualification on a Mac.

On macOS, microphone authorization is requested only when a call needs to send
audio. While permission is pending, receiving audio, leaving the call, and
quitting remain available. Denial keeps the microphone muted and emits
`microphone-error`; it does not try to bypass system settings. The macOS
permission flow still requires execution on a Mac.

### Speaking indicator and push-to-talk

During a call, the core emits `speaking` with `sessionId` and
`speaking:true|false` whenever someone, including the local user, starts or
stops speaking. As in the full client, this is **not** published to the server:
each client derives who is speaking from the audio.

- **Remote participants:** the level comes from the RTP header (RFC 6464) the
  sender already includes, read every 100 ms. Nothing is decoded or measured
  separately. While the user is deafened, no one is shown speaking.
- **Local user:** the level is measured on raw capture, before echo
  cancellation and noise suppression. Background noise above -40 dBov counts as
  speech.
- A sound above -40 dBov is speech, and one below -70 dBov is not. In between, it
  has to be 10 dB above that person's own background noise, which is the lowest
  level of the last 2 to 4 seconds. A quiet voice then shows, and a microphone
  with no noise filter does not stay lit all the time. Speech ends only after
  400 ms without it, so it does not flicker between words.
- Sampling exists only during a call; outside one, no thread wakes up.

`set-input-mode` selects `voice_activity` (default: always transmitting) or
`push_to_talk` and saves the choice in the profile. In push-to-talk, `ptt` with
`active:true`/`false` opens and closes transmission. The core does not capture
keys: the global hotkey belongs to whatever controls the process; the tray has
no global shortcuts yet. Capture stays open while the key is released, so a press takes
effect immediately. The track sends silence, and the local user is not shown
speaking. Mute, deafen, and server restrictions still apply while the key is
held. Switching modes or leaving the call releases the key. `ptt` outside
push-to-talk mode is rejected.

### Per-participant volume

`set-volume` sets, from 0 to 200%, how loud you hear one voice session
(`sessionId` from the participant list), like the full client's slider. It is a
local preference: neither the server nor the other participants know about it.
The choice is saved in the profile, applies at once to the current call and to
later ones, in both P2P and SFU, and emits `participant-volume`. `stats` lists in
`userVolumes` the non-default volumes of the current call's sessions.

WebRTC applies the gain to the decoded stream before mixing: there is no extra
processing, and 100% costs nothing. Setting 100 again removes the entry. The
profile keeps up to 256 sessions with a changed volume; beyond that, `set-volume`
is rejected until one is set back to 100.

### Text chat

Chat is **read on demand**. Until something opens it, the messages the server
broadcasts to everyone are dropped at the transport before they are parsed, as
soundboard broadcasts already are: a busy server costs nothing to a Light that
nobody is reading.

- `chat-history` (`channelId`, optional `before` in ms and `limit` up to 100,
  default 50) answers with `chat-history` and its messages, oldest first. To
  page back, pass the oldest message's `createdAt` as `before`.
- `chat-send` (`channelId`, `content`) answers with `chat-sent` once the server
  stored the message. Each send carries a `clientMessageId` (the
  `chat-delivery` feature), so the server never stores it twice. A refusal,
  such as a missing permission or a message that is too long, comes back as
  `command-error` with the server's `code`, without hurting the session.
- Both commands turn reading on. From then on `chat-message` (new, yours
  included) and `chat-message-updated` (edited or deleted) arrive for every
  text channel you can read. `chat-watch` with `enabled:false` drops them again.
- Messages are reduced to what a text interface shows: `id`, `channelId`,
  `userId`, `author`, `content`, `createdAt` and, when present, `editedAt`,
  `deletedAt` (with an empty `content`), attachment names, the quoted reply,
  `forwarded`, and the system and bot marks. Reactions, polls, blocks, and
  attachment contents are left out.
- Chat does not depend on the call: joining, leaving, or switching rooms never
  cancels a pending history or send. Only a lost connection ends them.

The chat fills the lower part of the main window, with the channel choice, the
conversation, `Load older messages`, and the message field (Enter sends). It
exists only while the window is open: closing it drops the messages from memory
and sends `chat-watch false`. The chat keeps up to 500 messages of the open
channel, and a new message is appended to the end of the text without redrawing
the conversation. After a reconnection, the open channel is read again. The
server's refusals appear in the window itself, not as a balloon.

## Opening as an application

With no arguments at all (double click, Finder, or a shortcut), the Light opens
the main window and the tray icon, with no console. The first time, a small window asks for the
invitation link or server address, the nickname, and the password if the server
needs one. Later starts connect straight to the last server. `Change server…`,
in the window or the tray, ends the current connection and reopens the window in the same
process.

- **Profile:** `%LOCALAPPDATA%\Monky Light\Profile` on Windows and
  `~/Library/Application Support/Monky Light/Profile` on macOS, apart from any
  profile given with `--profile`. For development and QA, point
  `MONKY_LIGHT_PROFILE` at a disposable absolute folder; never use the profile
  of a real installation.
- **What is saved:** only the `ws(s)://` address and the nickname, in
  `monky-light-settings.json`. An invitation link is reduced to its address:
  the server key is pinned on first contact, and the password **never** reaches
  the disk. On a server with a password, each start connects without it; the
  server's refusal reopens the window on the password field, keeping the rest.
- **Refusals the window can fix** reopen it with the reason, instead of only a
  tray alert: a wrong password (`AUTH_INVALID_PASSWORD`), a nickname in use
  (`NICKNAME_ALREADY_EXISTS`) or refused (`NICKNAME_INVALID`).
- **The window checks** what the core would refuse: empty fields, an address
  that is neither an invitation nor `ws://`/`wss://`, and a nickname above the
  shared limit (32 units, counted as the server counts them). The reason shows
  in the window itself, and the field to fix gets the focus.
- **Without a console reader**, events reach only the tray and nothing is read
  from stdin; a missing console does not end the core as it does in
  command-line mode.
- **Another copy open:** the profile keeps its exclusive lock. A second start
  shows a notice and quits without touching the first one.
- On Windows the executable is still a console program, but from Windows 11 24H2
  on a double click opens none. On earlier versions a console shows for an
  instant and the Light lets it go right away. A console shared with the terminal
  that started it is kept. To use arguments, open it from a terminal: on 24H2, a
  shortcut with arguments runs without a console.

- **Start with the system**, off by default, registers this executable with
  `--background`, which opens only the tray, to open at sign-in: a value under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` on Windows and a
  LaunchAgent `~/Library/LaunchAgents/org.monky.light.plist` on macOS
  (effective from the next login; works from macOS 12). The row is checked only
  when the registration points at this very executable, and it is not offered
  with `MONKY_LIGHT_PROFILE`, so a development build never registers itself
  with the real profile.

Any other argument keeps the command-line behaviour documented above, even without
`--tray`.

## Tray interface

`--tray` adds the icon to the Windows notification area or the macOS status bar.
The stdin control stays available, so one process serves both use and QA: the
terminal shows the events that correspond to each click.

The platform event loops require the process main thread: macOS `NSApplication`
only works there, and the Windows message pump needs the thread that created the
window. So with `--tray` the interface keeps the main thread and the core loop
moves to a worker thread. Without `--tray` the core keeps the main thread,
exactly as the already qualified client does.

The tray never queries the core: it rebuilds the state from the same JSON events
printed on stdout, and sends the same commands accepted on stdin, with the same
validation and the same `command-accepted`/`command-error` answers. There is no
second query path and no parallel copy of the session state.

The menu is built when it opens and discarded when it closes; nothing keeps
rendering between activations. It carries:

- the session and call state, with the current channel;
- the server voice channels, with the current one marked, and `Leave the channel`;
- mute and deafen, marked and disabled when the server imposed them or the
  channel does not allow speaking;
- `Push-to-talk`, which switches the input mode and shows the key;
- `In the call`, with each participant, who is speaking, and the volume, in
  presets from 0 to 200%;
- `Audio devices`, with input, output, and `System default`;
- `Open Monky Light`, which opens the main window;
- `Text chat…`, which opens the main window in the message field;
- `Settings…`, which opens the settings panel;
- `Reconnect now`, `Change server…` and `Start with the system` (both only when
  opened as an application), and `Quit Monky Light`.

In a native menu an exclusive choice (channel, device) uses a radio mark and a
toggle uses a check mark: these are the native equivalents of the selectable card
and the switch of the web interface. The settings panel uses switches.

The icon reports the state with the same colours as the full client: grey
disconnected, accent connected without a call, green in a call, light green
while you speak, and red with a diagonal bar when muted or deafened. Only your
own speech redraws the icon; other people's appears in the main window while it is
open, and in the menu when it opens. It is drawn at runtime and does **not**
reuse the full Monky icon, because one edition must not pass for the other; the
Light's own identity belongs to distribution, which is not implemented yet. On
macOS the icon is a template system symbol, which follows the menu bar
appearance.

The device list is requested once the session becomes usable and on every
`audio-devices-changed`, never on a timer: enumerating opens the audio module
briefly and releases it right after. The channel list also arrives by event.
`channels-changed` is now emitted when a voice channel is created, renamed, or
deleted, because that used to be visible only by polling `state` repeatedly,
which an interface must not do.

Failures appear as a balloon notification on Windows and as the first menu row on
macOS: a native macOS notification needs an authorized, signed bundle, which
belongs to the distribution step. The icon tooltip and the accessibility label
carry the current state, so a screen reader does not announce just "icon".

The language follows the operating system, between Portuguese and English, until
one is chosen in the settings panel.

### Main window

It follows the classic layout of a voice client, with the server as a tree and the
chat below. It opens with the application. On Windows, a click on the tray icon
brings it back, and the right button opens the menu; on macOS, it is in the menu.

- **At the top:** mute and deafen as switches, disabled when the server imposed
  them; settings, reconnecting, and changing server (the last one disabled when
  the Light was opened from the command line).
- **Tree:** the server, the voice channels and, inside each, who is there, even
  before you join. The icon and the text say who is muted or deafened and, in your
  call, who is speaking. Your channel is in bold.
- **A double click, Enter, or `Join`** enters the channel; `Leave the channel`
  leaves. The right button, or the menu key on Windows, has the same actions and,
  on someone in your call, their volume.
- **Chat** and, at the bottom, the session and call state.

Closing the window does not quit the Light, and the window itself says so. Like
the panel, it keeps no state and exists only while open: only then do other
people's speech and arrivals wake the interface. The devices are in the settings.

### New version notice

On Windows, a published Light asks GitHub for the latest Monky versions: when it opens
and then every 12 hours. Without an answer, it tries again in an hour. When there is a
newer version **that carries the Light's installer**, it says so once in a balloon and
offers `Download version …` at the top of the main window and in the icon's menu. The
browser downloads the installer; nothing is installed by itself.

- The question uses Windows' HTTPS and proxy, runs on a thread that exists only while it
  waits, and carries nothing from the profile or the server. As with any access, GitHub
  sees the IP address.
- The Light builds the link from the validated version, and never copies it from the answer.
- A build without a version (`0.0.0`, such as CI's) asks nothing. Neither does macOS,
  which has no installer yet.

### Settings panel

`Settings…` opens a native window that exists only while it is open, with:

- **Language:** `System default`, Portuguese, or English. It applies at once to
  the tray, the panel, and an open chat, and from the next start also to the
  connection window.
- **Audio input and output**, the same lists as the tray.
- **Push-to-talk**, with `Change key…`, which waits for you to press the key or
  a side mouse button over the window, and `Remove key`.
- **Start with the system**, disabled and with the reason when the Light was
  opened from the command line or with `MONKY_LIGHT_PROFILE`.

The panel keeps no state: it draws what the tray draws and sends the same
commands, so a refused change returns to the value in use. The core emits
`settings` at start and after every saved preference (`language`, `inputMode`,
`pushToTalkKey`, `inputDeviceId`, `outputDeviceId`), so the panel also works
while the server is unreachable. `set-language` accepts `pt-BR`, `en`, or `null`.

### Push-to-talk shortcut

The key is chosen in the settings panel or with `--ptt-key` and saved in the profile: `A`–`Z`, `0`–`9`,
`F1`–`F24`, `Mouse4`, `Mouse5` (side buttons), `RightControl`, `RightAlt`,
`RightShift`, `Backquote`, `Insert`, or `Pause`. There is no default key, so it
never takes one the user plays with; without a key, the menu row says how to
choose one. Caps Lock and Num Lock are left out because holding them changes
their system state. macOS reports neither `F21`–`F24` nor `Pause`; the menu says so.

The shortcut is watched **only while it can transmit**: in a call, in
push-to-talk mode. Otherwise nothing is installed and nothing is spent. The key
is never consumed, so it keeps working in the foreground application, and
keyboard auto-repeat becomes a single press.

- **Windows:** a low-level keyboard hook or, for `Mouse4`/`Mouse5`, a mouse
  hook, installed on the interface thread. The mouse hook is called on every
  pointer movement, so it exists only when the key is a button.
- **macOS:** an AppKit global event monitor. The system only delivers keys to an
  application allowed under *System Settings › Privacy & Security ›
  Accessibility*; the Light asks once and shows the notice in the menu. Mouse
  buttons need no such permission. The macOS shortcut still requires
  qualification on a Mac.

### Windows installer

`scripts/package-light.js` builds `Monky-Light-<version>-win-x64-setup.exe` with the
executable that passed the tests, from `resources/installer.nsi` and the same NSIS
that makes the full Monky's installer.

Every Monky beta publishes this installer, with the same version and the same signed
checksums. The `light` job in `release.yml` builds again, to record the version, and
installs, updates and removes it before publishing. If anything fails, the beta ships
without the Light and the run shows a warning. Stable versions do not include it yet.
The installer has no Windows certificate, so SmartScreen may warn.

- It installs for the current user only, without asking for an administrator, in
  `%LOCALAPPDATA%\Programs\Monky Light`, with a Start menu shortcut. Folder,
  registry and shortcut are its own: the full Monky is not touched.
- Installing again updates. While the Light is open, the installer and the
  uninstaller ask for it to be quit, since closing it could drop a call. In silent
  mode (`/S`) they give up with code 2.
- Uninstalling removes what was installed and the start with the system, but
  **keeps the profile** (`%LOCALAPPDATA%\Monky Light\Profile`), which holds the
  identity.

`test/installer.test.cjs` really installs and removes, so it runs only in CI. There
is no installer for macOS yet.

## Shared contracts

`scripts\generate-light-contracts.js` generates `generated\protocol.hpp` in each
build directory directly from the compiled `@monky/shared` exports. The header
contains the protocol version, message types, error codes, limits, and
reconnection intervals.

Do not edit the generated header or copy protocol version numbers or message
types into native code. Generation does not replace payload validation or the
client state machine.

```powershell
npm run test:light:scripts
```

CI prepares native runs on Windows, Intel macOS, and Apple Silicon macOS.
Tool versions come from `buildTools` in `dependencies.json`; the cache contains
downloaded archives, which remain subject to hash validation.

## Identity and profile isolation

`ProfileIdentity` owns the installation identity. It takes an absolute path,
creates only the final directory when needed, and requires its parent to exist.
It holds the signing key and profile lock for its entire lifetime.

The public `monky-light.json` file stores the format version, public key, and a
random `deviceId` independent of the key. It contains no seed, private key, or
password. Inconsistent metadata, pending files, or a missing identity component
require explicit recovery, never silent replacement. Directories containing
another application's files are rejected.

`monky-light-settings.json` stores only user preferences (currently audio
devices, the input mode, and each participant's volume) and never participates in identity validation. It is replaced
atomically under the profile lock. Invalid or unreadable settings emit a
`warning`, fall back to defaults, and are replaced by the next save; an
interrupted settings write does not require recovery.

`monky-light-servers.json` stores each server's identity key (by `--server`
address), pinned on the first protected sign-in. The sign-in signature is bound
to that key, and Light refuses to join, without retrying, a server that presents
another key, no key after having presented one, or the key pinned for another
address of the profile (see
[the signature is valid for one server only](https://monkyorg.github.io/Monky/en/arquitetura.html#the-signature-is-valid-for-one-server-only)).
An unreadable key file is never recreated: it requires explicit recovery, so
first-contact trust is never silently reopened.

As in the desktop app, only an invitation replaces a pinned key: passing in
`--server` a new invitation carrying the new key makes Light accept it and pin
it in place of the old one. An invitation carrying the key pinned for **another**
address of the profile is refused, as on the desktop, because a server may be
relaying that one's sign-in. Light has no "Add address": the same server reached
at two addresses needs one profile for each.

`IdentityStore` requires an existing absolute profile directory. It holds an
exclusive lock for its lifetime and stores a 32-byte Ed25519 seed with
user-scoped DPAPI on Windows or Keychain on macOS. Calls must be serialized,
and callers must wipe the seed buffers they own.

A missing identity is different from an invalid, locked, or inaccessible one:
the latter conditions fail explicitly, never silently replacing the identity.
`save()` creates a new identity and does not overwrite an existing one.
Recovery, import, and migration are outside this API.

On Windows, `identity.dpapi.pending` indicates an interrupted write requiring
explicit recovery. On macOS, each `IdentityStore` retains the default Keychain
selected at construction and restricts queries and creation to it, without
changing the user's search list or default. The first construction disables
legacy Keychain UI once for the entire headless process: this backend does not
honor the data-protection Keychain's per-query UI flags. The store must be unlocked
and readable, and `save()` also requires write permission. Unlocking or authorizing
access must happen outside the process before retrying. Unrelated Keychains,
even locked ones, do not interfere.
The service is `org.monky.light.identity.ed25519-seed.v1`, and the account is the
canonical profile path. Moving the directory or reopening with another default
Keychain requires explicit migration/recovery; keys are never moved or replaced.

The platform scenario executable creates disposable subdirectories and removes
only their owned files and Keychain records. On Windows:

```powershell
npm run build:light -- --target monky-light-platform-test
& .\apps\light\build\windows-x64\bin\monky-light-platform-test.exe .\apps\light\build\windows-x64
```

On macOS, the executable is under `bin` in the selected architecture's build
directory. Pass that existing build directory as its argument; do not use an
installed Monky profile or production servers/data.
The isolation scenarios create disposable Keychains, lock only those stores,
and restore the default and search list on exit. Run them without other
Keychain tests in parallel. For headless CI, first prepare an unlocked, writable
disposable default Keychain; restore the previous configuration and delete only
that Keychain when finished.

For the available native scenarios, including signature compatibility with the
verifier used by the server:

```powershell
npm run test:light:native
```

## Connection, voice, and lifecycle

The transport uses WinHTTP on Windows and Foundation on macOS, preserving
system TLS validation and rejecting redirects. Incoming messages are bounded
across the complete message, including fragments; the initial 8 MiB limit
accommodates optional soundboard broadcasts without treating them as voice.
On macOS, the bundle's ATS exception permits `ws://` for user-supplied addresses
that cannot be listed in advance. This does not disable certificate/hostname
validation for `wss://`; prefer encrypted connections outside a trusted local
network. The transport fixture uses the same bundle policy with a separate
identifier.

`ApplicationLoop` serializes events and deadlines on one thread with a bounded
queue. With no work or deadline, it waits for notification rather than polling.
Messages this client never reads, such as soundboard audio (up to ~4 MiB each),
are dropped by type before entering the queue. If network input outgrows its
share of the queue because the core fell behind (for example, with the console
blocked), a message is lost: the core opens a new connection and returns to the
call instead of ending the process.
`ConsoleControl` delivers input lines and shutdown signals; its destruction
cancels blocked reads before releasing callbacks. On Windows, closing the
console window holds the process while the core leaves the call and logs out;
main itself then ends the process, with its own exit code. While it uses the
console, the Light turns selection by click (QuickEdit) off, since it would block
the core until the selection ends, and gives it back on exit. Selecting through
*Edit › Mark*, in the window menu, still works and still blocks.

`ProtocolSession` confirms admission before creating media, reconciles the
participant roster, and correlates replies by connection, generation, ID, and
type. Reconnecting preserves identity; kicks cancel the intent to rejoin, and a
server move is followed only during a call or an admission to one, with a single
join of the new room and no `VOICE_LEAVE` for the old one, as the full client
does. While a join awaits its answer, a notice that Light left the room it asked
for can only concern an earlier stay (a leave the server processed first, as
when leaving and rejoining the same room, or the room the join of a crossed move
took it out of), and does not end the admission: the join's own answer decides.
If the requested room leaves Light's list before that answer, Light gives up on
it with `VOICE_LEAVE`, so the server keeps no membership an earlier move's join
created. The same goes for an admission answering a join already given up on,
such as one a kick crossed: with no other join or call under way, Light sends
`VOICE_LEAVE`. Since the server ends a call in whatever room it is, that
`VOICE_LEAVE` never goes out with another join on its way. P2P/SFU transitions
follow the server protocol without hidden fallback. Protocol reading is tolerant
(`protocol_reader`): only the fields Light uses are required, and new values of
the lists the server extends (channel types, status, call health, signal types)
never refuse the session. Only `VOICE` channels take a call.

`VoiceEngine` retains the ADM, audio processing, and WebRTC factory only during
a call. Mute stops actual capture; deafen stops capture and playback. Without
the channel's Speak permission the microphone stays closed; in P2P, audio from
someone who may not speak is not played either. A P2P participant's SDP/ICE
failures are isolated to that participant. In SFU, so is a microphone that
cannot be received: the consumer the server created is closed and the call goes
on. If the server refuses the microphone, the call keeps receiving until the
next policy change. SFU transport recovery starts over whenever the call is
healthy again. Screens and their audio never travel on the call connection, and
another session of the same user's audio is not played.

Full-client offers may include video even when Light only wants voice. The
pinned SDK requires nonempty video capabilities during this negotiation:
lazy VP8 factories avoid instantiating codecs, and video transceivers are
stopped before answering. Interoperability scenarios assert zero created video
encoders/decoders; this milestone has no camera, screen sharing, or video rendering.

The synthetic audio device exists only under `test`: it supplies 48 kHz mono
PCM in 10 ms frames and measures received audio energy. It never selects
hardware, even when the SDK requests a default device. On Windows, only this
test device temporarily requests 1 ms timer resolution, released when its
worker stops; it does not change the production client's timer.
The sample clock is independent of how often the system wakes the worker:
short delays accumulate up to five frames, like a device buffer. Longer stalls
discard old content and resume the original clock, without accumulating
unbounded work. Cadence diagnostics separate waiting, processing, and discarded
frames. Waits remain cancellable during teardown; the simulator neither requests
special priority nor prevents macOS system sleep.

The disposable server fixture uses the real server, restricted to loopback,
without LAN advertising or external STUN servers:

```powershell
npm run test:light:server
```

## Exercising voice and measuring resource use

```powershell
npm run test:light:voice
```

This builds the core/server and exercises decoded PCM between native clients
and between native/Chromium over P2P and SFU. It includes three participants,
voice policies, room switching, reconnects, kicks, topology changes, invalid
signaling, and pending/denied microphone permission. It also includes two
crossed moves, into rooms Light sees and rooms it cannot see (and from a seen
room into a hidden one, where the server refuses the join the second move
overtook), a kick that crosses the join behind a move, leaving and rejoining
the same room inside one round trip, a server with a forum and an idle AFK call,
a channel without Speak, SFU consume and produce failures, transport drops in a
row, a core that falls behind, events nobody reads and, on Windows, a closed
console, with and without the interface, also as Windows 10 and Windows Server
2022 close it. That last one uses a pseudoconsole, which never opens a window.
Chromium belongs only to the interoperability scenario and uses synthetic
sources and fake devices.

To **explicitly exercise the physical microphone** on Windows or Mac:

```powershell
npm run test:light:hardware
```

The scenario uses the production executable and a synthetic receiver on
loopback. The other participant transmits no sound. It checks PCM delivery,
switching to a listed input, and capture stopping; it neither saves audio nor sends data to an external
server. An available device and system permission are required; this does not
replace listening with two people, different devices, or real networks.

For a reproducible resource sample **on Windows**:

```powershell
npm run measure:light
```

It samples approximately 10-second intervals while connected idle, in P2P,
in SFU, deafened, and after leaving. The source is synthetic, but AEC, automatic
gain, and noise suppression use the default policy. The native client's process
tree is measured, excluding the server and driver. `oneCoreCpuPercent` uses
**100% = one logical processor**; `systemCpuPercent` divides by all logical
processors, like Task Manager. `workingSetMiB` and `privateMiB` are distinct
Windows measurements, not additive; `peak*` values are the largest across
samples. There is no pass threshold. Resident memory can retain allocator pages
after teardown.

For long-running usage and repeated calls, which reveal memory or threads that
survive teardown:

```powershell
$env:MONKY_LIGHT_MEASURE_SECONDS = 60   # duration of each phase, at least 10
$env:MONKY_LIGHT_MEASURE_CYCLES = 20    # joins/leaves before the last phase
npm run measure:light
```

Local reference (Windows x64, synthetic audio): 20 call cycles left no relevant
growth after leaving. In SFU, private memory **while Light is sending** rises by
about 16 MiB during the first 2 to 6 minutes and then levels off (about 25 MiB
private and 39 MiB resident in a 12-minute call); when only receiving, or in P2P,
the call levels off within about 1 minute. The source of this send-side buffer
has not been identified yet.

### Comparing with the full Monky client

`measure:client` only reads the accounting of an already open client (Light or
the full Monky client) and adds up every process in its tree: in Electron, the
renderer, GPU, network, and audio run in separate processes. It never starts,
stops, or controls the application.

```powershell
npm run measure:client -- --name Monky --label full-sfu --seconds 300 --output measurements.jsonl
npm run measure:client -- --name monky-light --label light-sfu --seconds 300 --output measurements.jsonl
```

`--name` selects the single top-level process with that name; use `--pid` when
there is more than one. For a valid comparison, measure both editions on the
same computer, disposable server, channel, topology, participants, devices, and
audio policy, one at a time with the other closed. Record each phase (connected
without a call, P2P call, SFU call, deafened, after leaving) for at least 5
minutes. The full plan is in [QA.en.md](QA.en.md).

Chat, soundboard, miniapps, watching streams, tray UI, and CLI-based hosting are
later milestones, with optional resources loaded on demand.

## Distribution

`dependencies.json` pins the WebRTC M155/libmediasoupclient combination for local
qualification, including SDK hashes for each architecture. Before each public
distribution, check WebRTC's security fixes and update the SDK.

M155 is the newest usable one today: from M156 on, WebRTC has a part in Rust that the
prebuilt SDKs leave out, and linking fails. M159 also removes the separate worker
thread, where the Light's audio runs, and which M155 already marks as deprecated.

`libmediasoupclient` 3.5.0 was made for WebRTC M140. CMake compiles a corrected copy,
verifying each file's hash before and after, without modifying the downloaded
checkout:

- Codec-less SDP sections may omit `rtcpFb` and `ext`. Const lookups of those missing
  keys caused undefined behavior; they now count as empty lists. `sdk_check.cpp`
  covers this case.
- WebRTC now gives a new microphone the extensions of the connection's first one.
  Muting closes that one and the library erased them: after unmuting, speech stopped
  showing for the others. They are now kept, and the SFU speech test covers this case.
- WebRTC removed the notice of withdrawn ICE candidates, which the library only
  logged.
- The library's internal connection factory, which the Light never uses, no longer
  asks for `FieldTrials`, whose implementation the SDK leaves out.

The intended distribution is a separate asset in the same Monky release, using
the version resolved by the existing pipeline. Light's application identity,
profile, installation, and updates remain separate from the full client.
For now only betas publish it, and only for Windows (see *Windows installer*). A Windows
certificate, automatic updates, an SDK maintenance policy, and macOS qualification
are still outstanding before it reaches stable versions.
