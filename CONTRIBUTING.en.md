# Contributing to Monky

*[Português](CONTRIBUTING.md) · **English***

Thanks for your interest! This document explains how to propose ideas, vote on
what comes first and — if you want to write code — how to open a PR that lands
without friction.

Monky is GPL-3.0-or-later and development happens entirely in public, in the
[Issues](https://github.com/MonkyOrg/Monky/issues).

---

## 🗳️ The easiest way to help: say what you want

You **do not need to know how to code** to influence where the project goes.
What goes into each cycle is decided by community votes.

### Proposing an idea

Open a discussion under
**[Discussions › Ideas](https://github.com/MonkyOrg/Monky/discussions/categories/ideas)**.

Two rules that make voting work:

1. **Search before posting.** If the idea already exists, vote on it instead of
   opening another — two identical proposals split the votes and both lose.
2. **One idea per discussion.** In a list of five requests, nobody can say they
   agree with the third and disagree with the fifth.

### Voting

Use the discussion's **upvote button** (⬆️). That is what counts — 👍 reactions
on comments do not enter the ranking.

Vote honestly: votes inflated by fresh accounts or brigading are discarded. The
point is to measure what people actually want, not who can mobilise the most
people.

### The cycle: how a vote becomes code

Every idea carries a label saying where it stands:

| Label | Meaning |
|---|---|
| `ideia` | Open for votes and discussion |
| `planejado` | Selected — already an issue |
| `em-andamento` | Someone is implementing it |
| `entregue` | Shipped in a published release |
| `fora-de-escopo` | We will not do it — always with the reason explained |

**In the first week of every month**, the ideas up for voting are reviewed. The
**three most-voted** with **at least 5 votes** are selected: they become issues
with scope and acceptance criteria and get the `planejado` label. From there
they follow the normal flow: implementation → PR → release → validation →
delivery.

The floor of 5 votes exists so the cycle does not promote noise in quiet months
— if no idea reaches the floor, none is selected and they all keep accumulating
votes for the following month. Votes do not reset between cycles.

An idea that is not selected **is not rejected** — it stays up for voting. It
only gets `fora-de-escopo` when there is an explicit decision not to do it,
always with the reason written in the discussion.

Two things we commit to:

- **A high vote count is not an automatic promise.** A heavily voted idea can
  still be turned down if it conflicts with what Monky is — P2P, self-hosted, no
  central server and no data collection. When that happens, the reason is
  written in the discussion; we do not let it die in silence.
- **The status goes back to the discussion.** If labels never change, voting
  becomes theatre and people stop voting. Closing that loop is the
  maintainers' obligation.

### Reporting a bug

Bugs start in **[Discussions › Bug Reports](https://github.com/MonkyOrg/Monky/discussions/categories/bug-reports)**, not in Issues.

The path is: you report it → someone from the project confirms it reproduces →
it becomes an issue labelled `bug` and enters the fix queue.

That confirmation step exists to separate real defects from network
misconfiguration, outdated versions or misunderstandings — things that eat the
queue without being bugs. Report anyway when you are unsure: finding out it was
not a bug is a result too.

**There is no voting on bugs.** The category exists for triage, not for a
popularity contest: a confirmed problem gets fixed regardless of how many people
voted for it. Votes are for ideas, where the question is *what to do first* — for
a bug the question is only *is this broken?*.

---

## 💻 Contributing code

### Running the project

Requirements: **Node.js 22+**, npm and your platform's native build tools
(native modules use C++: Python 3.11 x64 and Visual Studio **2022 (17.x)** on Windows,
Xcode Command Line Tools on macOS). Capture preparation uses a shared selector
for v143/MSVC 14.30–14.44, ATL/MFC and SDK 10.0.26100.0 with minimum servicing
10.0.26100.3323; it does not select VS2026/latest.

```bash
git clone https://github.com/MonkyOrg/Monky.git
cd Monky
npm ci
npm run build
npm start
```

In the UI, use the two tabs **Screens** and **Windows**. Select a window before
choosing **Window Capture (WGC)** (default) or **Game Capture (hook)**.
There is no Games tab or automatic game detection; selecting a source or
method does not run a probe/hook before sharing is confirmed.

Native sharing on Windows x64 implements WGC window/monitor capture and
explicit Game Capture, with H.264 through AMD AMF or NVIDIA NVENC and pinned
WebRTC. Read the [module guide](apps/client/native/screen-share/README.en.md)
for ATL/MFC/Windows SDK requirements, rebuilding addons for the correct Electron
and running `prepare:native-screen` before testing or packaging. `npm ci` and
`npm run build` alone do not prepare the SDK/runtime. Main checks the source
only after confirmation; unknown hardware is shown as probe pending, not
qualified. There is no automatic capture fallback to Chromium/software, AV1
or another source; the current adapter-0 limit also applies to NVENC.
On first setup, or when addon sources or Electron change, follow the guide's
`buildScreenAudio.cjs` after `prepare:native-screen`: it uses local `node-gyp`,
the installed Electron and the same VS2022/MSVC/SDK selection.
Preparing `screen-share` does not generate this addon; an old `screen_audio.node`
may lack monitor/identity exports or PCM ACKs. If it is already compatible,
a scripts/TypeScript-only update does not require rebuilding it again.

When redistributing a build, include licenses, the same-tag code and
`monky-native-sources-<version>.tar.xz` with its JSON manifest, generated by
`npm run pack:native-sources -- --version=<version>` after full preparation.
The guide details OBS/NVENC/hook contents, rebuilding and the
`publicationReady: true` requirement; do not replace pinned helpers with
autonomous compatibility downloads. `npm run package` uses electron-builder and produces
`release\win-unpacked\Monky.exe` and `release\Monky-Windows.zip`.

While developing, in two terminals:

```bash
npm run dev:server   # WebSocket + SQLite server
npm run dev:client   # Electron app with rebuild
```

Tests:

```bash
npm run test --workspace=apps/server   # server tests
npm test                               # everything, including the versioning tests
```

The Monky CLI lives in `apps/server/src/cli/` and is packaged separately:

```bash
npm run pack:cli     # builds the tarball that ships with the release
```

To try the CLI out without touching your real servers, point the `MONKY_HOME`
variable at a throwaway folder — that is where the machine's server registry
lives.

### Mobile app (Android and iOS)

The phone app lives in `apps/mobile`, in React Native (Expo SDK 58), on top of
the shared core `packages/client-core`. It has its own `package-lock.json`
and stays outside the root workspaces, so the desktop's `npm ci` downloads
nothing of it. To build the APK you need **JDK 17** and the **Android SDK**
(with `ANDROID_HOME` pointing at it); on Windows, also install the SDK's CMake
3.31 (`cmake;3.31.6`), whose ninja accepts the build's long paths.

```bash
npm run build:mobile-deps        # builds shared, dm and client-core, which the app imports
cd apps/mobile
npm ci
npm test                         # the app's types and tests
npm run android                  # builds apps/mobile/dist/Monky-<version>-android.apk
npm run ios                      # macOS only: builds apps/mobile/dist/Monky-<version>-ios.ipa, unsigned
```

`npm run android -- --arch=x86_64` builds for the emulator only, much faster.
The APK is signed with the debug key, fine for testing; the release signs it
with the key in the `MONKY_ANDROID_*` variables (see `scripts/buildAndroid.cjs`).
In the emulator the computer is `10.0.2.2`: a test server on `--port 3917`
shows up on the phone as `10.0.2.2:3917`. The phone's screen sharing uses the
hardware H.264 encoder, which the emulator lacks: there the button shows
disabled with the reason, and sending can only be tested on a physical device.
Push notifications do not exist yet: they depend on Firebase (Android) and
Apple (iOS) credentials. iOS only compiles on macOS, with Xcode 26.4 or newer and CocoaPods.
The `.ipa` carries no Apple signature: an iPhone installs it through AltStore or
Sideloadly; TestFlight and the App Store need the Apple Developer Program. CI
builds the APK and the `.ipa` on every PR (job artifacts), and the release
publishes both.

### Prepared QA without skipping the test target

Use `npm run qa -- <scenario>` to build this branch and open **the real app**
with its own disposable server, profile, identity and data. Normal `npm start`
and the installed application are unchanged. No installed profile is copied.

| Scenario | Preconfigured | Deliberately left to test |
|---|---|---|
| `connected` (default) | Fresh identity, real first-owner authentication, channels, sample message, a server picture and banner, and the custom roles `QA Moderador` (QA Ana) and `QA Convidado` (QA Bruno) | The chat feature under test |
| `empty-forum` | Empty forum and chat, 20 members including you, 10 roles including built-ins, and events enabled | Empty thread search and scrolling members/roles in private visibility |
| `server-settings` | Connected owner and the real General settings panel | Editing/applying settings |
| `voice` | Muted user, synthetic devices and a second SDK participant over real P2P | Voice behavior; `/qa-miniapp` offers a miniapp in the call, opened through the real consent; the labeled fixture is not production music |
| `voice-receive` | Listening-only SDK fixture, muted user and real room indicators | `/qa-listen` toggles reception; unmuting sends synthetic audio without physical capture or recording |
| `home` | Fresh identity and completed introduction; Home with no saved servers | Home navigation/addition and server entry |
| `login` | Home with loopback address, nickname and test password filled | Submitting the form and authenticating |
| `bot-install` | Connected server and bot URL filled in settings | Installing/linking the bot |
| `tool-consent` | Installed bot, registered catalog and local command filled | Selecting the command, consenting and preparing tools |
| `updates` | Fresh identity, the app presenting itself as a beta above every tagged release (`MONKY_SIM_VERSION`), beta channel on, a server hosted by the app itself (`QA Hospedado`) and Settings open at **About and Updates** | Choosing and installing a previous version. In development the install stops at the download, with the notice that the app is not packaged |
| `music` | Production MonkyBot, voice and real local preparation | Mandatory human consent; ready is reported only after authorization and verified tools. Playback is not invoked automatically |

```powershell
npm run qa -- server-settings
npm run qa -- empty-forum
npm run qa -- voice
npm run qa -- voice-receive
npm run qa -- bot-install --bot=fixture
npm run qa -- tool-consent --bot=fixture
npm run qa -- updates
npm run qa -- music --bot-root="C:\Projects\MonkyBot"
npm run qa -- connected --smoke
npm run qa -- connected --real-media
npm run qa -- connected --two-clients --bot-root="C:\Projects\MonkyBot"
npm run qa -- connected --two-clients --in-voice
npm run qa -- connected --two-clients --in-voice --watching
npm run qa -- connected --two-clients --in-voice --watching --camera
npm run qa -- connected --two-clients --voice-invite
npm run qa -- connected --in-voice --sfu
npm run qa -- connected --two-clients --with-files
npm run qa -- connected --two-clients --invite
```

`--bot=fixture` is an explicitly labeled SDK fixture, never a MonkyBot substitute.
`--bot-root` loads the real compiled commands from an explicit `@monky/bot`
checkout with a matching protocol. Build that checkout first; its keys,
registrations and consent are never copied. The launcher neither installs
dependencies nor hides unavailable bots, manifests or tools.

MonkyBot's compiled `dist\commands\index.js` must export `registerAllCommands`
and the same `requestedCapabilities` used by its own `BotClient`; QA never invents
a production declaration. Prepared scenarios use the owner's real manifest
preview and authorized installation to approve the declared capabilities. The
fixture requests only commands and local execution, plus voice publishing,
miniapps and device storage in `voice` or reception in `voice-receive`. In the latter, the bot counts packets
without keeping their contents and shows no publication block because it does
not request that capability. Administrative mute/deafen still shows the
corresponding block. `/qa-miniapp` has a shared counter, a sound, data kept on the
device and an attempt to open the camera, which must be refused; its `platforms`
option picks the declared platforms, to see the notice and the block on desktop,
web and phone. `/qa-local-consent` also exercises command preparation
without automatically granting local consent. `bot-install` leaves installation
and review pending; server permission
never substitutes for local consent in `tool-consent`/`music`.

To test the bot's voice admission, use `connected --bot-root=...`, not
`voice`/`voice-receive`/`music`: those scenarios already join the bot to the call.

`connected --two-clients` opens two real instances: **QA Host**, the server owner,
and **QA Espectador**, an ordinary member. They use distinct profiles and identities
on the same disposable server, with 60 sample messages in `qa-chat` for scrolling
and typing-indicator checks. Without `--in-voice`, both open at the end of that
history; `QA_READY` waits until the chat scrolls and its newest message is visible.
The second does not gain administrative permissions,
repeat the sample data or reinstall the bot, and posts one message in the text
channel so the owner has someone else's message to act on. With `--bot-root`, both receive the
real catalog already installed by the owner. Manually join the same voice room in
both windows to test `/browser`: the caller controls the site and the other sees
its image, without remote control. The launcher neither runs the command nor grants
local consent. Closing one window leaves the other open to check host departure;
closing both or pressing `Ctrl+C` stops the server and bot and deletes both profiles.

`--in-voice` (only with `connected`) puts every instance in the first voice room
with its microphone muted before **QA_READY**, so call-only actions (disconnecting
or moving a member, getting their attention, per-person volume) are ready to test
right away. With `--two-clients`, owner and member are in the same call.
Participants receive a sample status with an emoji and a `QA STATUS` tag.
The member's window focuses its own card and leaves the owner in the thumbnail
strip, ready to check the name and avatar, with the status in the thumbnail's hover tooltip.

`--voice-invite` (with `--two-clients`, without `--in-voice`) leaves **QA Host**
in the first voice room, microphone muted, and **QA Espectador** online out of
it, already friends. Use it for what needs one person in the call and another
out of it: calling someone to the voice channel, seeing where a friend is, and
the call time.

`--watching` (with `--two-clients --in-voice`) has **QA Host** share two screens
without sound, its monitor and its own window, and **QA Espectador** watch both
from the stage before **QA_READY**. Use it for what only exists while watching
broadcasts, such as stopping one of several. The launcher captures only the
monitor and Monky's own window, never bringing another application forward.
To test the audio choice when adding a game, append `--screen-audio`: the monitor
also shares computer audio with the local spectator, and **QA_READY** confirms
`ready.screenAudio: true`. Without this option, both screens remain silent.
The screens' codec follows the app's automatic choice; `--screen-codec=h264` (or
`av1`) picks another one in **QA Host**'s settings, as someone would in Quality
and sharing, on the hardware encoder. Use `h264` for what only happens with
H.264 Main, such as an Android phone watching the desktop's screen.
Append `--camera` to have **QA Host** turn its synthetic camera on too: **QA
Espectador** opens with the monitor and that camera in focus, ready to test how the
focus is arranged (camera floating over the screen, highlight, side by side). It
cannot be combined with `--real-media`: a real camera only starts when the tester
turns it on.

`--sfu` (only with `connected`) starts the server in SFU voice mode: voice and
screens go through the server instead of P2P. Use it for what only happens on
the SFU, such as a web version screen watched by the desktop's native receiver.
**QA_READY** carries an `invite` to the disposable server: with
`npm run dev:web --workspace=apps/client` running, open the web version's address
followed by the invite's fragment (`http://localhost:5174/#~...`) to join as a
second participant.

`--with-files` (only with `connected`) posts 17 files in `qa-chat` from QA Ana,
QA Bruno and QA Carla: recordings, images, a PDF, a ZIP, an `.exe` (which asks
for confirmation before opening) and a 400 MB backup. Downloads from this server
run at 20 MB/s, like a real link, so their progress can be followed. Storage is left 93% full, above the 75% at which the server
settings file list marks the next files to be removed; uploading a file of about
40 MB makes the automatic cleanup remove them.

`--invite` (with `connected --two-clients`) prepares an invitation test from start to
finish: **QA Host** is in the server and **QA Espectador** waits at Home, still
outside it. The server then answers at every address of the computer, the local
network included, because the invitation carries the real addresses. Copy the
invitation in **QA Host** and paste it in **+** › **Join with an invitation** in **QA Espectador**.

Wait for **QA_READY**, not merely a visible window. The launcher checks that the
window is visible in interactive mode and hidden with `--smoke`. Server health, authentication,
persisted chat, command registration and the voice peer are checked as applicable.
Services use loopback (except with `--invite`) without LAN announcements; all state stays under
`.qa\runs\<short-id>` and is deleted on shutdown. Each client uses the `client`
subdirectory of its own run. Closing the window (both with `--two-clients`) or
pressing `Ctrl+C` stops owned processes. Startup failures perform the same cleanup.

`--smoke` verifies readiness in a hidden window, then shuts everything down.
Production music cannot approve consent unattended: smoke fails clearly when
authorization is needed. After a build, `npm run test:qa` covers the launcher and
real scenarios; `node scripts\qa.js connected --smoke` reuses that build.

On macOS CI, real application tests use a temporary unlocked Keychain and restore
the original configuration afterwards. Identity still goes through the app's
`safeStorage`; preparation does not disable encryption to avoid prompts.
The Electron process preserves `HOME` on macOS to access that system service.
Its profile, identity, cache and `MONKY_HOME` still use explicit QA paths;
server/bot workers keep their `HOME` isolated too.

Prepared mode uses synthetic capture by default, including interactive windows.
To evaluate physical cameras and microphones, explicitly use `--real-media`:
the profile and server remain isolated, the camera starts only on user action,
and the microphone starts muted. This option cannot be combined with `--smoke`;
do not close another application to release an occupied device.

Prepared mode disables automatic updates, LAN discovery and global shortcuts.
**Do not use it to test those steps, identities or onboarding**:
use ordinary `npm start` with another isolated
`--user-data-dir` and perform the step under test explicitly. The `voice` scenario
does not replace two-machine QA for network, device or SFU problems.

### Before you start coding

**Work from an issue.** If what you want to do is not an issue yet, open the
discussion first — it saves you from investing time in something that would be
turned down in review for being out of scope.

**If the issue is not clear, ask first.** Ambiguous requirements, vague
acceptance criteria or open design decisions are guaranteed rework. Never
assume — comment on the issue and wait for the answer.

**Do not pick up issues marked as blocked.** If you think one of them should
move, comment explaining why before starting.

### Opening the PR

`main` is protected — every merge goes through a squashed PR.

**Always branch from an up-to-date `main`**, never from whichever branch you
happened to be on:

```bash
git checkout main && git pull        # before creating the branch
git checkout -b feat/my-change
# ... commits ...
git push -u origin feat/my-change
```

Branching off a branch that has an open PR makes your PR drag its commits into
the diff, and the two then depend on each other to merge. If your change really
does depend on another open PR, agree on the stacking before you branch.

Branch and commit prefixes follow [Conventional Commits](https://www.conventionalcommits.org/):
`feat:`, `fix:`, `refactor:`, `docs:`, `chore:`, `ci:`. Reference the issue in
the title when there is one: `fix(voice): restore microphone on undeafen (#89)`.

**The commit type decides the published version** — it is not just a naming
convention. The release workflow reads the messages since the last tag and works
out the SemVer on its own:

| Commit message | Version effect |
|---|---|
| `feat:`, `feature:`, `minor:` | **minor** — `1.X.0` |
| any type with `!` (`feat!:`, `fix!:`, …), `major:`, or `BREAKING CHANGE:` in the body | **major** — `X.0.0` |
| anything else (`fix:`, `docs:`, `chore:`, `refactor:`…) | **patch** — `1.0.X` |

With a scope, prefer the conventional form `feat(chat)!:`. Version calculation
also accepts the marker before the scope (`feat!(chat):`) in existing messages,
including squash entries, so neither a breaking change nor its `BREAKING CHANGE` footer is lost.

Note that **patch is the default**: an untyped, `docs:` or `chore:` commit also
adds a patch. But the type only decides the size of the step; **the files
decide whether there is a step**. A commit produces a version when it changes an
application or dependency file — the same ones that require a release note — or
adds a new note under `release-notes/`. A commit that only touches CI, scripts,
tests or documentation publishes nothing and does not count towards the next
version number either. If a build or CI change has to reach Monky users, include
a release note: that is what produces the version.

**Every commit that produces a version moves the number, one step each.** The
count does not just take the highest type in the range: a PR with three `fix:`
takes `1.0.0` to `1.0.3`, and one with two `feat:` followed by three `fix:`
takes it to `1.2.3`. Since the steps are applied in the order the commits were
made, order matters — a `feat:` after a `fix:` resets the patch it had just
added.

This holds under **squash** too, which is how `main` receives every PR. The merge
collapses the PR into a single commit, but GitHub keeps the list of the original
commits in the message body, and that list is what gets read. If you rewrite that
body by hand and drop the list, the whole PR is worth a single step again — the
one in its title.

The count starts from the **latest published release, betas included**. So a
`feat:` merged right after the `1.1.0-beta` beta ships as `1.2.0-beta`, not as a
second beta of that same `1.1.0`.

Betas are published as `vX.Y.Z-beta`, with no counter: since the base version
changes on every release, there is no second beta of the same version to number.

If your change breaks compatibility between client and server, it **must** ship
as a major. Labelling a breaking change as `feat:` publishes a minor, and anyone
who updates only one of the two sides can no longer connect.

### Release notes: two audiences, two texts

The **technical GitHub changelog** still comes from commits: keep the details,
`#123:` references in the body and compatibility information.
The **in-app recap** comes from separate files written for people who use
Monky, not for developers.

For a user-visible change, add a new file in `release-notes/`, such as
`release-notes/617-copy-version.json`:

```json
{
  "group": "novidades",
  "pt-BR": "Quer compartilhar sua versão do Monky? Clique nela para copiar. Sem decorar os números!",
  "en": "Need to share your Monky version? Click it to copy. No need to memorize the numbers!"
}
```

- Use `novidades`, `correcoes` or `outros`; empty groups are omitted.
- Write in **both languages**, using at most 280 characters per text. Explain
  what someone can do or which annoyance has gone away. Keep it short, natural
  and lightly playful, without inventing benefits.
- Do not include issue numbers, links, code or implementation instructions.
  Internal-only changes can stay in the technical changelog.
- Keep published files: **do not rename or reuse them** for a new change.
  The generator reads files added between the previous tag and `HEAD`;
  promoting a beta uses the previous stable tag and includes notes from the betas.
  Uncommitted files are not included when generating a release.

`node scripts/test-changelog.js` validates the format and note files.
CI also requires at least **one new bilingual note in the PR itself** when
it changes application files under `apps/` or `packages/`, root dependencies
or patches. This conservative rule does not depend on the PR title: editing an
old note does not count. Documentation, tests/fixtures and infrastructure-only
changes do not need invented highlights. Describe the actual impact and cover
every relevant change; CI checks presence and format, not the quality of the copy.
Check your branch's commits with:

```bash
node scripts/check-client-release-notes.js --base origin/main --head HEAD --merge-base
```

The comparison uses the merge base so recent changes on `main` are not mistaken
for PR changes. Releases repeat the check against the previous tag before
building; promotions of older betas retain the legacy flow. Git read failures
and invalid notes fail the check.

`scripts/generate-changelog.js` publishes the translations in a hidden data
block in the release description, separate from the technical `Changelog`.
The client still fetches the installed tag through the GitHub API, with no
translation service. Older releases display a change count clearly labelled
as a summary and a button for GitHub details; we do not automatically translate commits.

### What CI checks

Every PR runs the **CI** workflow. Beyond the build, it has checks that block the
merge and tend to catch people off guard:

- **Build check (win/mac)** — requires packaging with `electron-builder --dir`
  on both platforms, without publishing, the DOM suite (three shards on Windows
  and two on macOS) and native validation on Apple Silicon and Intel hardware. Catches
  native build regressions before the merge.
- **Docs traduzidos em sincronia** — every page in `docs-site/` needs its PT/EN
  counterpart. Adding only one of the languages fails the PR.
- **Site do Monky** — builds the website in every PR. A broken internal link or a
  theme error fails `Build check` before the merge.
- **Mudanca de protocolo exige release major** — touching `PROTOCOL_VERSION`
  without marking the change as major fails. Client and server require an exact
  match, so bumping the protocol is always a breaking change.
- **Discussion template slugs** — checks that the templates still point at
  categories that exist.

One known limitation: **macOS signing configuration cannot be validated by CI**,
because `Build check (mac)` runs `--dir`, which skips signing entirely. Only the
release exercises that path; see
[macOS signing certificate](#macos-signing-certificate).

A **documentation or website PR** runs only `Docs traduzidos em sincronia` and
`Site do Monky`. The `Classificar mudanças` job (`scripts/ci-changes.cjs`)
compares the PR with its base and skips the app tests only when every changed
file is Markdown at the root or in `docs/`, part of `docs-site/` (pages, theme,
images, videos, fonts and generators) or a tool that records the app for the
website (`scripts/docs-screenshots*` and `scripts/docs-videos.js`). In
`docs-site/`, the SDK installers in `public/` and the pages that tests read
(`bots-desenvolvimento.md`, `cli.md` and `verificar-releases.md`) still run
everything. So do `apps/`, `packages/`, `.github/`, `release-notes/` and the rest
of `scripts/`. The other required checks show as passed, marked not applicable.
When in doubt, and always on manual runs, CI runs everything.

Required checks on `main` require the PR to be up to date with its base.
When another PR merges first, the previous result is no longer sufficient to
allow merging: update the branch and wait for the new CI. This does not erase
the green history or update your branch automatically. Another reviewer's approval
is still required; an administrator merge is an exception, not the normal flow.

### Local CI (optional)

`npm run ci:local` runs on this machine the CI commands that make sense outside
a disposable runner. Running it before the PR is optional: GitHub CI validates
the PR. It reads the steps from `.github/workflows/ci.yml` and the
DOM suite from `scripts/test-client-dom.cjs`, keeps going after each failure
and ends by listing what failed, with the log path of each step. The default
base is `git merge-base origin/main HEAD`. Pass options after `--`:

- `--title "<PR title>"` checks the protocol major-release rule;
- `--only <regex>` runs only the steps whose `stage label` matches, for example
  `npm run ci:local -- --only dom`;
- `--package` includes `electron-builder --dir`.

The full run takes tens of minutes. To reproduce a CI failure, use `--only`
with the steps that cover the changed files.

Steps that only run on a disposable runner, such as the real clipboard and the
artifact export, show as **PULADO (só CI)**. If the branch only changes
documentation or the website, every stage except `docs` and `site` shows as skipped, as in CI. Without
`npm run prepare:native-screen`, native tests are also reported as skipped,
not failed. The local execution E2E (`local-e2e` stage) is skipped until the
pinned test FFmpeg exists (`node scripts/fixture-ffmpeg.cjs ensure`) or
`MONKY_WORKER_TEST_FFMPEG` is set. At the end it checks that the steps left no new files in the
checkout, because CI only exports builds from a clean checkout; this check runs
even with `--only`. In CI, each DOM shard also runs everything and lists **every**
failure at the end (`FALHAS: ...`): fix them all before the next push.

### Describe how to test it

In the PR (or the issue), include two sections:

- **How it was implemented** — a technical summary: files and areas changed,
  relevant decisions.
- **How to test** — step by step for validation: scenarios, expected results and
  edge cases.

This is not bureaucracy: whoever validates the change tests from the **published
build**, not from your environment. Without the steps, validation stalls.

> The project's working language is Portuguese, so these sections are written in
> PT-BR in the repository. If you are more comfortable in English, write them in
> English — being clear matters more than the language.

### After the merge

Pushing to `main` triggers the **Release** workflow automatically. CI retains
separate Windows, macOS and CLI/SDK builds for seven days, without `node_modules`,
credentials or signed installers. Release reuses only artifacts from a successful
run of the merged PR: it verifies provenance, run attempt, the ZIP and per-file
SHA-256 digests, lockfile, platform and complete Git tree. Comparing trees rather
than just commit SHAs supports squash merges without accepting untested code.
Release also saves the approved native runtime and corresponding sources to the
`main` cache under the exact keys CI recorded, without compiling: the next PR
with the same native inputs reuses them after verifying them again. Because a
PR only reads caches from `main`, never another PR's, the **Warm CI caches**
workflow saves the pinned Light SDKs and CMake and the verified mediasoup
worker there on every push to `main`, under the same keys CI uses; when they
already exist, it only looks them up.
Extensionless renderer assets, including licenses, use names without a trailing
dot; export and extraction reject ambiguous Windows paths.

The Windows artifact includes generated `LICENSE` and
`THIRD_PARTY_NOTICES` files at the `screen-share` module root, in addition to
`licenses/`, binaries and corresponding sources. All are mandatory and
hash-verified: a clean release checkout must not depend on legal notices
left over from compilation on the CI runner.

Release still installs dependencies, applies the final version, creates installers
and tarballs, tests the packaged SDK, and signs/publishes the files. Corresponding
native sources also come from CI: the `.tar.xz` is verified and reused byte for
byte, without recompiling the runtime or recompressing sources. The schema-2
external manifest binds the release version/commit to the original CI
`archiveManifest`, which remains inside the archive. Both must describe the
same Git tree, unless CI reused an archive from another commit with the same
committed native inputs: then the `nativeSourceKey` recomputed from the
published commit must match the archive's.

Missing or expired artifacts use the original build with a warning in the workflow
summary; promotions of betas predating the optimization are also supported.
API, integrity, environment or source mismatches stop the release, without silent
fallbacks. A new beta without a merged PR or successful CI is not published.
Rerunning only failed jobs may leave artifacts from different run attempts.
Release selects the highest available attempt per variant within the same
successful run and validates each manifest against the attempt that produced
its artifact, not the latest overall attempt. There is no need to rerun all of
CI merely to retain reuse.

User validation only starts **after the release is published**, never merely after
the merge. The optimization reduces duplicate release work; PRs still run all
tests and may need another run after updating their base.

### macOS signing certificate

macOS keeps the permissions granted to Monky (Screen Recording, Microphone,
Camera) by the app's signing identity. An ad-hoc signature changes with every
build, and each update would lose those permissions. That is why the macOS
release signs with the certificate in the `MAC_CSC_LINK` and
`MAC_CSC_KEY_PASSWORD` secrets. It may be self-signed; what matters is that it is
**always the same one**.

To create it, once, on a Mac or Linux machine with OpenSSL:

```bash
node scripts/create-mac-signing-certificate.js --out ~/Monky-mac-signing
gh secret set MAC_CSC_LINK < ~/Monky-mac-signing/monky-mac-signing.p12.base64
gh secret set MAC_CSC_KEY_PASSWORD < ~/Monky-mac-signing/monky-mac-signing-password.txt
```

- Keep the `.p12` and its password in a password manager and delete the folder.
  The certificate is valid for 20 years; losing or replacing it makes every
  macOS user authorize Monky again.
- Treat it as a credential: whoever holds the key can sign an app that macOS
  treats as Monky, with the permissions already granted.
- Without the secret, the macOS release is ad-hoc signed, with a warning in the
  workflow summary. An invalid certificate fails the macOS build instead of
  publishing a version that would lose the permissions.
- Only the macOS build receives these secrets: electron-builder would also sign
  the Windows installer with `CSC_LINK`, and the Windows updater would reject the
  following versions.
- Gatekeeper does not recognize this certificate, so the first installation
  still needs the authorization described in
  [Download](docs-site/en/download.md#after-downloading). Only an Apple
  Developer ID with notarization changes that. Without one, signing skips
  Apple's timestamp, which only notarization requires and which would add
  several minutes to the release.

### Android signing key

Android installs a version over the previous one only when both carry the same
signature. A release with another key would make everyone uninstall the app,
losing the identity and the settings on the phone. That is why the Android
release signs with the key in the `MONKY_ANDROID_*` secrets of the `release`
environment, always the same one.

To create it, once, with JDK 17:

```bash
node scripts/create-android-signing-key.js --out ~/Monky-android-signing
gh secret set MONKY_ANDROID_KEYSTORE_BASE64 --env release < ~/Monky-android-signing/monky-android-release.keystore.base64
gh secret set MONKY_ANDROID_KEYSTORE_PASSWORD --env release < ~/Monky-android-signing/monky-android-keystore-password.txt
gh secret set MONKY_ANDROID_KEY_PASSWORD --env release < ~/Monky-android-signing/monky-android-keystore-password.txt
gh secret set MONKY_ANDROID_KEY_ALIAS --env release --body monky
```

- Keep the keystore and its password in a password manager and delete the
  folder. The key is valid for 30 years; losing it stops every update from
  installing over the app.
- Treat it as a credential: whoever holds the key can publish an APK that
  Android accepts as an update of Monky.
- In PowerShell, pass the files with `cmd /c "gh secret set ... < file"`: the
  PowerShell pipe appends a line break, which would become part of the password.
- Without the secrets, the release ships without an APK, with a warning in the
  workflow: a debug-signed APK could never be updated.

> 🤖 If you are an AI agent working in this repository, the complete and
> mandatory flow is in [`AGENTS.md`](AGENTS.md).

---

## 🧭 What Monky is (and is not)

Useful for calibrating proposals before writing them:

- It **is** a **P2P** voice, video, screen and chat app with a **self-hosted**
  server, for small groups of friends.
- It **is** private by construction: no central server, no mandatory account, no
  telemetry, no data collection.
- It **is not** a Discord alternative at scale — the WebRTC mesh is great for a
  handful of participants and bad for dozens.
- It **is not** a SaaS. There will be no infrastructure hosted by us that people
  are expected to use.

Proposals requiring a central server, sign-up or data collection go against the
project's reason to exist and will be turned down — even when they are good
ideas in the abstract.

---

## 📜 License

By contributing, you agree that your contribution will be licensed under the
project's [GNU GPL version 3 or later](LICENSE). Preserve copyright notices and
third-party licenses; the libobs integration does not replace them.
