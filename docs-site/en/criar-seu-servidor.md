---
description: "Host a Monky server from the app itself: name, password, advanced options and SFU or P2P voice mode."
---

# Create Your Server

::: warning The server runs on your computer
Monky doesn't work like Discord: the server goes offline when you quit Monky or
turn off your computer, and friends on another network need an open port, a
VPN or a VPS to join. See the [FAQ](/en/faq).
:::

Choose where the server will live and follow the steps. The text below covers
creating it from the app in detail.

<ServerGuide />

In Home, click the **+** button on the server rail and choose **Create my
server**. Give it a name and, if you want, a password. The server starts with one
text channel and one voice channel, which you can rename or add to later. Monky
uses the global nickname saved under **My Profile**.

**Advanced options** holds the local port, the member limit and the
[voice mode](#voice-media-modes-p2p-mesh-vs-sfu). The suggested values suit most
servers.

<AppScreenshot src="/screenshots/criar-servidor-en.png" alt="Create my server form with the advanced options open: the choice between SFU and P2P Mesh and the estimate of how many people the server can hold." caption="The app hosts on your computer. Internet availability also depends on networking and firewall rules." />

Click **Create and Start Server**. The server starts on your machine, listens on every network interface on the chosen port, and opens for browsing. Joining a voice channel is a separate action.

Created servers are saved (up to 10) and appear on the rail like any other
server. Right-click the icon to **Start** or **Stop** it, open **Monitor**
(while it is running) or **Delete server and local data**. Deletion is permanent:
after confirmation, Monky stops the server and erases this computer's messages,
channels, members and files. Cancelling the stop or a failed deletion preserves
the entry in the list.

**Remove connection from list** appears for connections that are not servers
created in this Monky: it removes only the saved address, without deleting the
server. Created servers stay on the rail so they can be started again; to only
take them offline, use **Stop**.

Clicking your hosted server checks the app's own instance, not just a network
response at that address. If stopped, it asks for confirmation to start. Sign-in
begins only after startup is acknowledged; a failure reports the startup error
without trying to join another process answering on the same port.

You can keep several of your servers running at the same time, each on its own
port. The form suggests a free port and does not accept a port used by another
of your servers. Starting an offline server from the server rail preserves the
current call, including camera, screen shares and mute, and never stops
another running server.

Returning Home through the house icon does not disconnect servers or end the
call. To start another saved server without leaving the call, use its entry in
the server rail.

## Invite friends

Inside the server, click the **server name** › **Invite Friends**. Click **Copy invitation** and send the link to your friends.

The same link works for everyone. It carries the server addresses that may work, and the recipient's Monky finds the one that does. The screen shows who can get in:

| Who gets in | What it takes |
|---|---|
| People in the same house as the server | Nothing: the same Wi-Fi or cable is enough |
| People somewhere else, over the internet | The server port [open on the router](#open-access-over-the-internet) |
| People on your VPN (Radmin VPN, Hamachi, ZeroTier or Tailscale) | The VPN open and on the same network, without touching the router |

Whoever receives the invitation can see these addresses. To choose which ones go in the link, or to add a domain, open **Advanced options**.

## Voice & Media Modes (P2P Mesh vs SFU)

When creating or managing a server, you choose the media topology:
- **Centralized SFU (mediasoup), the default when creating:** Each broadcaster sends media tracks once to the server, which forwards them to viewers. Saves CPU and upstream bandwidth when sharing 1080p60 screens, but uses the host's bandwidth. With SFU selected, open **How many people can the server hold?** and pick your upload speed to see an estimate. The CLI shows this estimate too.
- **P2P Mesh:** Audio and video try a direct path between participants. Without a relay, the server does not forward this media; when TURN is needed, the relay consumes bandwidth to carry it.

## Open access over the internet

- **Primary TCP Port:** Allow port `3000` (or your chosen port) in your firewall and configure router port forwarding.
- **Ports for SFU (mediasoup):** In SFU mode, the default, also forward/allow port `40000` — on UDP and on TCP; without it, friends can join but get no voice or screen (if you already opened the `40000-49151` range, nothing needs to change). On a VPS, see [Opening the SFU mode ports](/en/hospedar-em-vps#opening-the-sfu-mode-ports).
- **Without touching the router:** Use a virtual network/VPN such as Radmin VPN, Hamachi, ZeroTier, or Tailscale.
- **Secure connection (wss://) without a domain:** With a public IP and an open port, right-click the server's icon and open **Automatic secure connection**. The server gets and renews a Let's Encrypt certificate for your IP by itself; port `80` (TCP) must also be open and forwarded to this computer. It does not work over a VPN, CGNAT or a local network only. See [`monky tls`](/en/cli#monky-tls).
- **Behind a reverse proxy or tunnel:** Right-click the server's icon and open **Reverse proxy** to list your proxies' addresses. Without it, everyone shares the same login attempt limit. See [Behind a reverse proxy](/en/hospedar-em-vps#behind-a-reverse-proxy).

## Administer

In **Server Settings**, rename the server, change/remove its password, switch
P2P/SFU and adjust limits and Soundboard. Use **+** to create channels and
the channel's **More options** menu to edit or delete.
The [administration guide](/en/administrar-servidor) covers roles, private
channels and moderation.

Edits apply immediately, with text fields applying when editing finishes.
**Done** closes the window; there is no final save step. Dismissal stays
blocked while an operation awaits the server's acknowledgement. Failures
are shown and allow correction and retry.

The limit counts **registered members**, not who is online: a person takes the seat from their first join onwards, even while disconnected. To free the seat, kick the member. With the limit off, the server accepts as many people as want to join.

## Server Monitor

Open **server name › Server Monitor** to inspect the connected server, including
one running on a VPS. Administrators have access; other members need the
**View server monitor** permission in a role. **Manage server** alone does not
grant access. The server checks authorization for every request; the client
does not need to host a local server.

For a server hosted on this device, the **Monitor** action in the rail context
menu still opens the explicitly local monitor, separate from the remote server
in focus.

The panel shows:

- **Live metrics**, refreshed every 3 seconds: uptime, people online, registered members (and the limit, when there is one), channels and messages.
- **Recent logs**, with a level filter (`INFO`, `WARN`, `ERROR`), text search, auto-scroll and copying of visible entries. **Clear view** clears only this window, without deleting server history.

In-memory history is bounded. Remote logs show protected operational summaries
without credentials, private data or system details. Full details remain
available to the server host, including through
[`monky logs`](/en/hospedar-em-vps). Switching servers closes the remote monitor.
Disconnection or permission loss stops polling and removes retained data
from the window, without disconnecting you from Monky.
