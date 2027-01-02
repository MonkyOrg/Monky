# Monky Light: manual QA plan

[Português](QA.md)

This plan covers what automated tests cannot replace: people listening, physical
devices, real networks, and resource comparison with the full Monky client.
Record results in the Light continuity issue, keeping **build**, **synthetic
audio**, **real hardware**, and **human use** separate.

## Safety rules

- Always use a **disposable server from the same branch** and protocol; never a
  production server to work around incompatibility.
- Each participant uses a dedicated profile: an absolute `--profile` for Light and
  `--user-data-dir` for the development client. Never point them at the installed
  Monky profiles.
- Do not close the installed version to test; stop only processes the test started.

## Preparation

1. `npm ci`, `npm run build:light`, and `npm run build --workspace=apps/server`. Instead
   of building the Light, you can download the one from CI (README, *Testing
   without building*).
2. Start the disposable server with its own `MONKY_HOME` and port.
3. Record for each round: commit, operating system and version, CPU, audio
   devices, network (LAN, internet, NAT), and topology (P2P or SFU).

## 1. Audible calls between people

Participants: at least one person on Light and one on the full Monky client;
repeat with three or more people. Run everything in **both P2P and SFU**.

| # | Step | Expected | P2P | SFU |
|---|---|---|---|---|
| 1.1 | Light and the full client join the same channel | Both hear each other clearly, with no noticeable echo | | |
| 1.2 | A third participant joins | Everyone hears everyone | | |
| 1.3 | Light uses `mute`, then undoes it | Others stop and resume hearing it; Light keeps hearing | | |
| 1.4 | Light uses `deafen`, then undoes it | Light stops hearing and sending; both resume when undone | | |
| 1.5 | A moderator applies server mute and deafen to Light | Light honors the restriction even when undoing locally | | |
| 1.6 | Light switches rooms | Leaves the previous room (no ghost participant) and hears the new one | | |
| 1.7 | `reconnect` on Light during a call | Returns to the same room and audio resumes | | |
| 1.8 | A moderator kicks Light from the call | Light leaves and does not rejoin by itself after `reconnect` | | |
| 1.9 | An administrator switches P2P ↔ SFU during the call | The call continues both ways, preserving moderation | | |
| 1.10 | A call of at least 30 minutes | No dropouts, growing delay, or robotic audio | | |
| 1.11 | A moderator moves Light twice in a row, into rooms it sees; repeat with rooms it cannot see | Either way, Light ends up in the last room, hearing and being heard | | |
| 1.12 | An administrator denies `Speak` to everyone in the call's channel, then allows it | Light stays in the call listening, without sending (the full client does not hear it); once allowed, it sends again | | |

## 2. Physical devices

| # | Step | Expected | Result |
|---|---|---|---|
| 2.1 | `npm run test:light:hardware` | Passes with the physical microphone | |
| 2.2 | USB or Bluetooth headset as input and output | Audio goes in and out through the headset | |
| 2.3 | Change the system default device during a call | Behavior documented in the README; the call does not drop | |
| 2.4 | Disconnect and reconnect the headset during a call | The call does not drop; audio returns on reconnection | |
| 2.5 | Microphone blocked in privacy settings | Explicit error; Light keeps receiving audio | |

## 3. Real networks

| # | Scenario | Expected | P2P | SFU |
|---|---|---|---|---|
| 3.1 | Same LAN | Audio both ways | | |
| 3.2 | Participants on different networks over the internet | Audio both ways | | |
| 3.3 | One participant behind restrictive NAT (e.g. 4G) | Connects via TURN when needed | | |
| 3.4 | Forced TURN (host/srflx candidates blocked) | Connects through relay only | | |
| 3.5 | 5% and 15% packet loss and 150 ms latency (e.g. clumsy on Windows) | Intelligible audio; recovers when the network normalizes | | |
| 3.6 | 10 s and 60 s network outage | Reconnects and returns to the room without intervention | | |

## 4. Resource use: Light × full Monky client

Same computer, server, channel, topology, participants, devices, and audio
policy. Measure **one edition at a time**, with the other closed, each phase for
at least 5 minutes, with the full client window minimized and then visible.

```powershell
npm run measure:client -- --name monky-light --label light-sfu --seconds 300 --output measurements.jsonl
npm run measure:client -- --name Monky --label full-sfu --seconds 300 --output measurements.jsonl
```

| Phase | Light CPU (1 core) | Light RAM (MiB) | Full CPU (1 core) | Full RAM (MiB) |
|---|---|---|---|---|
| Connected without a call | | | | |
| P2P call (2 people) | | | | |
| SFU call (3 people) | | | | |
| Deafened | | | | |
| After leaving the call | | | | |

Also record `peakIntervalOneCoreCpuPercent`, `peakWorkingSetMiB`, the process
count and, for long-running use, `npm run measure:light` with
`MONKY_LIGHT_MEASURE_SECONDS=60` and `MONKY_LIGHT_MEASURE_CYCLES=20`.

## 5. macOS (real hardware)

Run on Intel and Apple Silicon and, if possible, on macOS 12.

| # | Step | Expected | Intel | Apple Silicon |
|---|---|---|---|---|
| 5.1 | `npm run build:light` and the `test:light:*` scenarios | Pass | | |
| 5.2 | Microphone permission granted, denied, and pending | Requested only when sending; denial keeps mute and receiving | | |
| 5.3 | Join already muted | No permission request until unmuting | | |
| 5.4 | Locked Keychain | Explicit error, without generating another identity | | |
| 5.5 | Reopen the same profile | Same identity (same user on the server) | | |
| 5.6 | Rebuild and reopen the same profile | Identity preserved or explicit recovery | | |
| 5.7 | `ws://` on the LAN and `wss://` with a valid certificate | Connect | | |
| 5.8 | `wss://` with an untrusted certificate | Refused | | |
| 5.9 | Audible call with the full client (section 1) | Same as Windows | | |
| 5.10 | Tray with `--tray` (section 6) | Same as Windows | | |

## 6. Tray interface

Run with `--tray` alongside the normal options. The stdin control stays
available, so the terminal shows what each click did.

```powershell
& .\apps\light\build\windows-x64\bin\monky-light.exe --tray `
  --profile "$env:LOCALAPPDATA\Monky-Light-qa" `
  --server ws://127.0.0.1:8080 --nickname QA
```

| # | Step | Expected | Windows | macOS |
|---|---|---|---|---|
| 6.1 | Start with `--tray` | The icon appears and the tooltip carries the server name and the state | | |
| 6.2 | Open the menu | Voice channels, mute/deafen, devices, reconnect, and quit | | |
| 6.3 | Join a channel from the menu | It joins the call, the channel is marked, and the icon turns green | | |
| 6.4 | Talk to someone on the full client | Audio both ways, as in section 1 | | |
| 6.5 | Mute and deafen from the menu | They are marked, the icon turns red with the bar, and the terminal shows `command-accepted` | | |
| 6.6 | A moderator applies a server mute | The row is marked and disabled, with the note that the server forced it | | |
| 6.7 | Change input and output from the devices submenu | Audio moves to the chosen device without dropping the call | | |
| 6.8 | Choose `System default` | It returns to the default device and `devices` shows `null` in the terminal | | |
| 6.9 | Unplug the chosen device and reopen the menu | It shows as unavailable and the preference stays marked | | |
| 6.10 | Plug the device back and reopen the menu | The unavailable note disappears and audio returns to it | | |
| 6.11 | Create, rename, and delete a voice channel on the server | The menu reflects the change the next time it opens, without restarting the Light | | |
| 6.12 | Delete the channel the Light is in | It leaves the call, the icon returns to connected, and the channel disappears | | |
| 6.13 | Stop the server | The icon reports reconnecting and the failure appears (balloon on Windows, first menu row on macOS) | | |
| 6.14 | `Quit Monky Light` | The icon disappears, the process ends with `stopped`, and no process is left | | |
| 6.15 | `quit` on stdin with the menu closed | Same shutdown, with no stale icon in the notification area | | |
| 6.16 | Restart Explorer (Windows only) | The icon comes back on its own, without restarting the Light | | |
| 6.17 | System in Portuguese and in English | Menu and tooltip in the system language | | |
| 6.18 | Screen reader (Narrator, VoiceOver) over the icon | Reads the current state, not just "icon" | | |
| 6.19 | Measure the same phase with and without `--tray` | The tray does not measurably change idle resource use | | |
| 6.20 | A channel without `Speak` | The mute row is marked and disabled, with the note that there is no permission to speak | | |
| 6.21 | Close the console window during a call (Windows only) | The others see Light leave at once (logout), the icon disappears and no process is left | | |
| 6.22 | Start with `--ptt-key F13` (or `Mouse4`) and turn `Push-to-talk` on | The row is checked and shows the key; nothing is watched outside a call | | |
| 6.23 | In a call, hold and release the key with another application in front | Others only hear you while the key is held, and the start of speech is not cut; the key still reaches the other application | | |
| 6.24 | Hold the key for several seconds | A single `ptt` `active:true` in the terminal, no repetition | | |
| 6.25 | Hold the key and turn `Push-to-talk` off from the menu | Transmits all the time again, with no `command-error` | | |
| 6.26 | Without Accessibility permission (macOS only) | The system asks once and the notice appears in the menu; after allowing it and reopening the menu, the key works | | |
| 6.27 | Speak in voice-activity mode | The icon turns light green while you speak and back to green when you stop | | |
| 6.28 | Open `In the call` while someone speaks | They appear with `(speaking)`; you are not listed | | |
| 6.29 | Choose 0%, 200%, and 100% for a participant | Silent, louder, back to normal; nobody else notices a difference | | |
| 6.30 | Restart the Light and reopen `In the call` | The chosen volume is still checked and applied | | |
| 6.31 | With `MONKY_LIGHT_PROFILE` on a disposable folder, double-click the executable | The console disappears at once, the `Connect to a server` window appears, and no terminal stays open | | |
| 6.32 | Paste an invitation link, pick a nickname, and connect | Joins the server; `monky-light-settings.json` holds only `server` (`ws(s)://`) and `nickname`, no password | | |
| 6.33 | Quit and open again | Connects straight to the same server, with no window | | |
| 6.34 | Invalid address, empty nickname, or one longer than 32 characters | The window stays open, explains why, and focuses the field to fix | | |
| 6.35 | A server with a password, with none or a wrong one | The window reopens on the password field with the explanation, keeping server and nickname | | |
| 6.36 | A nickname someone else already uses on the server | The window reopens on the nickname field with the explanation | | |
| 6.37 | `Change server…` in the tray | The Light leaves the current server, the icon disappears, and the window reopens filled with the current server, without a password | | |
| 6.38 | Open a second copy with the same profile | Profile unavailable notice; the first copy stays connected | | |
| 6.39 | Cancel the window | The Light quits without connecting and leaves no process | | |
| 6.40 | Turn `Start with the system` on, sign out of the system and back in | The Light opens by itself, tray only, and connects to the last server; turning it off removes the registration and it no longer opens | | |
| 6.41 | `Text chat…` in the tray | Opens the main window or brings it forward, with the cursor in the message field and the recent messages of the first text channel, oldest to newest | | |
| 6.42 | Someone sends a message in the open channel | It appears at the end at once, without the conversation flickering or jumping to the top | | |
| 6.43 | Type and press Enter | The message appears for people on the full app and in the window itself; the field empties | | |
| 6.44 | `Load older messages` up to the start of the channel | Each click brings earlier ones without repeats; at the start the button is disabled | | |
| 6.45 | Switch channels in the list | The conversation switches, without mixing both channels' messages | | |
| 6.46 | A message edited or deleted on the full app | The line turns into `(edited)` or `(message deleted)` | | |
| 6.47 | Text over the server's limit or a channel without permission to write | The reason appears below the chat, with no balloon | | |
| 6.48 | Close the window and measure at rest | Back to the use before opening chat; new messages do not wake the Light | | |
| 6.49 | `Settings…` in the tray, with the server up and down | Opens the panel with the saved language, devices, mode, and key; opening it again brings the same window forward | | |
| 6.50 | Change the language with chat open and some text typed | Panel, menu, icon tooltip, and chat change at once, and the typed text stays; the language is kept after reopening the Light | | |
| 6.51 | Choose another input and output in the panel | The tray marks the same devices at once; in a call, the audio moves without leaving it | | |
| 6.52 | `Change key…` and press F13, then `Mouse4`, then right Control | The panel and the tray show the chosen key, and it transmits in a call | | |
| 6.53 | `Change key…` and press Caps Lock, then Esc; repeat and switch windows | Caps Lock is refused with an explanation; Esc and switching windows cancel and keep the previous key | | |
| 6.54 | `Remove key` | The panel shows `none` and the tray says where to choose one | | |
| 6.55 | Turn `Start with the system` on in the panel; repeat with `MONKY_LIGHT_PROFILE` | It follows the tray both ways; with a test profile the switch is disabled and says why | | |
| 6.56 | Use the panel with only Tab, arrows, Space, and Esc, and with a screen reader and high contrast | Everything is reachable, focus is visible, switches announce on or off, and Esc closes | | |
| 6.57 | On Windows, click and drag in the classic console during a call, and wait 60 s | Nothing is selected and the Light stays connected; on exit, the terminal selects as before | | |
| 6.58 | On Windows, open the connection, main, and settings windows at 100% and 150% scale | Current system look, sharp text, nothing cut off, and the `Message` hint shows in the empty chat field | | |
| 6.59 | On Windows, look at the Light in Explorer, in the taskbar with the main window open, in Task Manager, and in the volume mixer, next to Monky | The monkey over the amber disc and the name `Monky Light`, easy to tell from Monky | | |
| 6.60 | On Windows 11 24H2 or newer, open it with a double click; then from a terminal with `--help` | No console shows on the double click; in the terminal, the help shows there | | |
| 6.61 | Open the Light with a double click and connect, with people in two channels | The main window shows the server, the channels, and who is in each, without joining any | | |
| 6.62 | Join a channel by double click, by Enter, by `Join`, and by the right button; then leave | It joins and leaves; the current channel is in bold, and `Join` is enabled only on another one | | |
| 6.63 | With someone else in the call, speak on both sides, change their volume with the right button, and use the mute and deafen switches | The tree shows at once who speaks, the volume, and who is muted, without flickering; switches, menu, and icon agree | | |
| 6.64 | Close the window, click the icon, and on Windows use the right button | The Light stays in the call; the click reopens the window on Windows and the menu on macOS, which has `Open Monky Light`; the right button opens the menu | | |
| 6.65 | Turn `Start with the system` on and sign in to the system again | Only the icon appears, with no window; if the server refuses the sign-in, the connection window appears | | |
| 6.66 | Use the main window with the keyboard alone and with a screen reader, at 150% scale | Tree, chat, buttons, and switches are reachable and announced, and nothing is cut off | | |
| 6.67 | From the full app, join, change channel, mute, be moved, and leave, with the Light outside the call and a row chosen in the tree | The tree follows, without repeating anyone or losing the chosen row or the scroll position | | |
| 6.68 | Right button on someone in another channel | The volume appears disabled and explains that you have to join their channel | | |
| 6.69 | Drop the network, send messages from the full app, and come back | While down, the channels have no people; once back, the people and the missed messages appear | | |
| 6.70 | Enlarge, shrink, and maximize the window | The tree and the chat share the space, and nothing overlaps | | |
| 6.71 | In a call, stay silent for 10 s in a room with a fan or hiss, then speak quietly and speak normally | Nobody stays lit while silent; the quiet and the normal voice light up at once and go out within half a second | | |
| 6.72 | Open `Monky-Light-...-setup.exe` with the full Monky installed | It installs without asking for an administrator and offers to open it; the Start menu has both programs, and the full Monky is unchanged | | |
| 6.73 | With the Light open, open the installer again | It asks to quit from the icon; after quitting and retrying, it updates and keeps server and settings | | |
| 6.74 | Uninstall from Windows Settings and install again | The Light leaves the Start menu and the start with the system; after installing again, identity and settings are still there | | |
| 6.75 | After a beta is published, download `Monky-Light-...-setup.exe` from the release and check the site | The installer carries the beta's version and updates an installed Light; the download page still offers the full Monky's installer | | |
| 6.76 | On Windows, with a Light beta installed, publish a newer one and open the Light | A balloon says so once; `Download version …` appears in the window and in the icon's menu, and the browser downloads that version's installer | | |
| 6.77 | On Windows, open the installed Light without internet and quit right away | No error about versions, and it quits at once | | |
