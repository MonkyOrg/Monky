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
| Read information, history and attachments | `get_state`, `list_servers`, `list_channels`, `list_members`, `read_messages`, `search_messages`, `wait_for_messages`, `read_attachment`, `list_forum_posts`, `get_poll`, `list_events`, `get_call_state` |
| Send, edit and react to messages, posts and polls | `send_message`, `edit_message`, `delete_message`, `react_to_message`, `create_forum_post`, `create_poll`, `vote_poll` |
| Create events | `create_event` |
| Join and leave calls | `join_call`, `leave_call` |
| Attach files from this computer and save attachments to it | `save_attachment`, `save_dm_attachment` and the `filePaths` field of the sending tools |
| Read and send direct messages (all conversations) | `list_dm_conversations`, `read_dm_messages`, `send_dm`, `read_dm_attachment` |
| Change your status on every server | `set_status` |

A tool appears to the assistant only when every permission it uses was granted. `save_dm_attachment`, for example, needs direct messages and files.

`list_servers` returns a `sessionRef` for each authorized connection. Use it for subsequent operations; list the servers again after reconnecting. Operations do not change the visible server or channel. Reading history does not mark messages read.

### Messages

`read_messages`, `search_messages` and `wait_for_messages` include the author, reply, reactions, edits, deletion, poll and each attachment's details (name, type, size and dimensions). `list_channels` flags channels with unread messages and mentions, and lists who is in each voice channel. Forum posts are channels with a `forumId`; read a post and its replies with `read_messages`.

`wait_for_messages` waits up to 20 seconds for new messages in a channel. Pass the `createdAt` of the newest message already seen in `afterTimestamp`, so messages that arrived between two calls are not missed.

`send_message` requires a UUID in `clientMessageId`; reuse the same UUID when retrying the same attempt. The server must advertise `chat-delivery`, which prevents delivering the same attempt twice. A message can reply to another (`replyToMessageId`) and attach local files. Bot commands are not executed.

The assistant only edits or deletes its own messages that it already received through one of the tools on this connection. Reacting again with the same emoji changes nothing and is confirmed normally.

### Attachments and files

`read_attachment` hands the content to the assistant: PNG, JPEG, GIF and WebP images as images, audio as audio and text files as text, up to 10 MB. The file's address on the server is never revealed. Videos, PDFs, archives and larger files return `inline_unavailable` or `too_large`; use `save_attachment` for them, which saves the file in the `automation-files` folder of the Monky profile and returns its path. Files in that folder are deleted after 7 days. Only attachments of messages the assistant already received on this connection can be read.

To attach files, pass absolute paths in `filePaths` (up to 10 files). Monky reads the files, and the server's size limit still applies. This permission lets the assistant send any file your computer account can read: grant it only to assistants you trust.

### Forum, polls and events

`create_forum_post` creates a post with a title, text and attachments. `create_poll` requires a `clientMessageId`, 2 to 10 options and a duration or a voter limit. `vote_poll` replaces your vote; `get_poll` shows the totals.

Events are one-off, without images or recurrence, using the app’s default audience. Supply start and end times as Unix epoch milliseconds, an IANA time zone such as `America/Sao_Paulo`, and a location. Listing includes scheduled and active events. The server must offer `server-community`, and your user must have permission to create events.

### Calls

A newly joined call starts muted without capturing the microphone. You can manually unmute in the app. The assistant receives no call audio. Explicitly leave any other active call before joining a new one. `leave_call` only ends the specified session and room, confirming local cleanup even during reconnection without waiting for a remote leave acknowledgement.

### Direct messages and status

Direct messages belong to your identity, not to a server: the permission covers every conversation, even when the assistant is authorized on a single server. The `peer` is the friend's public key, returned by `list_dm_conversations`. `read_dm_messages` does not mark the conversation read. `send_dm` cannot be safely retried: another call sends another message.

`set_status` changes your presence (`online`, `brb`, `custom` or `invisible`) and custom status on every connected server, like the choice made in the app.

### Uncertain outcomes

If a write returns `unknown_outcome`, check its destination before retrying: losing a response does not mean the action did not happen. Event and post creation, deletions and direct messages are not automatically retried.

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

`test:mcp` checks contracts, authentication, cancellation, attachments, local files, PT/EN settings, and a disposable server from the same branch with two P2P and SFU participants. It uses neither the physical microphone nor installed profiles. For manual validation, create a disposable server in Monky Dev and follow the assistant setup above; verify messages, attachments, events and calls before continuing publication.
