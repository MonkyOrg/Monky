# AI integration through MCP

Monky Desktop can expose tools to any assistant that supports MCP over HTTP, such as Codex CLI, Claude Code, GitHub Copilot CLI or VS Code. The assistant controls your identity on already connected server sessions. Monky must remain running, including while minimized.

## Connect an assistant

1. Open **Settings → AI integration** in the desktop app.
2. Turn on **Enable integration**. Monky displays its local URL.
3. Select **Add assistant**, enter a name, and choose the servers and allowed actions. Connect to a new server first to make it available here.
4. Save. The **Connect an assistant** screen shows the URL and the credential, each with a copy button. The credential is shown only on this screen.
5. Enter both in your assistant's MCP server settings: the URL as an HTTP server and the credential in the `Authorization: Bearer <credential>` header. Alternatively, use **Copy as prompt** and paste the text into the assistant so it configures itself.
6. Restart the assistant session and check that the Monky tools are available.

Whenever the client supports it, store the credential in an environment variable or its secret storage instead of plain text. In Codex CLI, for example, set a variable to the credential and run `codex mcp add monky --url <URL> --bearer-token-env-var <VARIABLE>`. Your assistant client may have its own tool confirmations.

The transport is **Streamable HTTP** with bearer token authentication. The endpoint listens only on `127.0.0.1`; entirely cloud-hosted programs cannot access it directly. A local program can use a cloud model: information returned by tools may be sent to that model’s provider.

## Available tools

| Permission | Tools |
| --- | --- |
| Read information and history | `get_state`, `list_servers`, `list_channels`, `list_members`, `read_messages`, `list_events`, `get_call_state` |
| Send messages | `send_message` |
| Create events | `create_event` |
| Join and leave calls | `join_call`, `leave_call` |

`list_servers` returns a `sessionRef` for each authorized connection. Use it for subsequent operations; list the servers again after reconnecting. Operations do not change the visible server or channel. Reading history does not mark messages read.

Messages are plain text in channels, without attachments or bot commands. `send_message` requires a UUID in `clientMessageId`; reuse the same UUID when retrying the same attempt. The server must advertise `chat-delivery`, which prevents delivering the same attempt twice.

Events are one-off, without images or recurrence, using the app’s default audience. Supply start and end times as Unix epoch milliseconds, an IANA time zone such as `America/Sao_Paulo`, and a location. Listing includes scheduled and active events. The server must offer `server-community`, and your user must have permission to create events.

A newly joined call starts muted without capturing the microphone. You can manually unmute in the app. The assistant receives no audio. Explicitly leave any other active call before joining a new one. `leave_call` only ends the specified session and room, confirming local cleanup even during reconnection without waiting for a remote leave acknowledgement.

If a write returns `unknown_outcome`, check its destination before retrying: losing a response does not mean the action did not happen. Event creation is not automatically retried.

## Manage access

In the same tab, **Edit** changes servers and capabilities. **Reconnect** asks for confirmation, generates a new credential and shows the connection screen again; the previous token stops working immediately. Since Monky stores only the credential's hash, this is how you recover the connection details. **Revoke access** prevents new calls and cancels pending operations. Actions already applied by the server are not undone. Server permissions continue to apply.

After changing permissions, reconnect the assistant to refresh its tool catalog.

**Recent activity** keeps the last 100 operations, including assistant, action, time and outcome. Message content and credentials are not recorded. Tokens are stored only as hashes inside the app profile.

The URL persists across restarts. If its port is occupied, select **Generate another URL** and update the assistant configuration. Monky Dev and normal installations have separate profiles, credentials and ports.

## Development validation

```powershell
npm run build
npm run test:mcp --workspace=apps/client
npm run start --workspace=apps/client
```

`test:mcp` checks contracts, authentication, cancellation, PT/EN settings, and a disposable server from the same branch with two P2P and SFU participants. It uses neither the physical microphone nor installed profiles. For manual validation, create a disposable server in Monky Dev and follow the assistant setup above; verify messages, events and calls before continuing publication.
