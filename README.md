# LinBPQPages

A web application for reading and composing messages on a [LinBPQ](https://www.cantab.net/users/john.wiseman/Documents/) instance. It is a sister project to [LinFBBPages](https://github.com/luispichio/LinFBBPages), with direct access to the LinBPQ filesystem.

## Features

- Sign in with a callsign and password from `BBSUsers` in `linmail.cfg`.
- Browse a paginated, searchable message list from `DIRMES.SYS`, following LinBPQ privacy rules.
- Browse All, Bulletins, Personal, NTS, or Favorites and narrow any view to unread messages. Favorites and read history follow your callsign across devices.
- Read messages from `Mail/m_%06d.mes`, including `R:` headers, RFC822/MIME content, and downloadable B2 attachments (with safe previews for raster images).
- Automatic character-set detection for legacy messages (UTF-8, CP437, CP1251, Windows-1252), including DOS box-drawing art.
- Compose private messages (`SP`) or bulletins (`SB`) through `Mail/Import/mail.in`, with an indication of the configured import interval.
- Browse decoded 7+ files from `HTML/7plus/`.
- Responsive interface with English and Spanish translations.
- Installable web app on supported browsers over HTTPS.
- Application version and project links in the footer.

## Architecture and data access

- Go backend using **only the standard library**, with a vanilla HTML/CSS/JS frontend embedded via `go:embed`.
- Reads `DIRMES.SYS`, `Mail/*.mes`, `linmail.cfg`, and `HTML/7plus/`.
- The only write in the LinBPQ directory is an append to `Mail/Import/mail.in`. Favorites and read marks are kept separately in a private application state directory.
- Sessions are kept in memory and use an `httpOnly`, `SameSite=Lax` cookie.
- The LinBPQ JSON API is not used: it currently exposes neither message bodies nor a sufficient message-submission endpoint.
- Detailed on-disk formats, message parsing, user-record fields, and queue/import behavior are documented in [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Requirements

- Go 1.22+ to build.
- Make for the versioned build targets.
- Read access to `DIRMES.SYS`, `Mail/`, `linmail.cfg`, and `HTML/7plus/`.
- Write access to `Mail/Import/` to create or append to `mail.in`.
- The LinBPQ HTTP service in this environment uses port `8080`; LinBPQPages defaults to `8081`.

## Build and run

```sh
make build
./linbpqpages --version
./linbpqpages --bpq-dir /home/luis/linbpq --listen :8081
```

[`VERSION`](VERSION) holds the application version. `make build` embeds that number without changing the file. Run a different target when you want to bump the version:

| Command | Result starting from `0.1.0` |
|---|---|
| `make build` | Builds `0.1.0` without changing `VERSION`. |
| `make build-patch` | Builds `0.1.1`. |
| `make build-minor` | Builds `0.2.0` and resets the patch number to zero. |
| `make build-major` | Builds `1.0.0` and resets the minor and patch numbers to zero. |

Version bumps update `VERSION` only after a successful build. Commit that file to share the new version. Building works from a source archive as well as a Git checkout.

Without Make, you can still build directly:

```sh
CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -o linbpqpages ./cmd/linbpqpages
```

A direct build reports `devel`. `--version` does not require a configured BBS. The web footer displays the same version on the sign-in screen and dashboard, along with the copyright year and links to the author, repository, and license.

Configure it with `--help` or environment variables:

| Flag | Environment variable | Default | Description |
|---|---|---|---|
| `--bpq-dir` | `LINBPQPAGES_BPQ_DIR` | `/home/luis/linbpq` | LinBPQ data directory. |
| `--listen` | `LINBPQPAGES_LISTEN` | `:8081` | HTTP listen address. |
| `--mail-cfg` | `LINBPQPAGES_MAIL_CFG` | `<bpq-dir>/linmail.cfg` | BBS configuration. Relative paths are resolved from `bpq-dir`. |
| `--sevenplus-dir` | `LINBPQPAGES_SEVENPLUS_DIR` | `<bpq-dir>/HTML/7plus` | Decoded 7+ files. |
| `--state-dir` | `LINBPQPAGES_STATE_DIR` | `$XDG_STATE_HOME/linbpqpages/<instance-id>` | Persistent web state. If `XDG_STATE_HOME` is unset or relative, uses `$HOME/.local/state` as its base. |
| `--session-ttl` | `LINBPQPAGES_SESSION_TTL` | `8h` | Lifetime of in-memory sessions. |

The state directory must be writable by the service account, private (`0700`), outside LinBPQ and the 7+ gallery, and dedicated to one instance. The default instance ID is derived from the resolved BBS directory. For a service with no writable home directory, set `--state-dir` explicitly. Back up that directory to preserve favorites and read history.

Opening a message with an available body marks it as read. You can mark it unread again in the detail view, or use **Clear read history** below the list to make all messages unread again while keeping your favorites. Favorites remain subject to the BBS retention policy: if LinBPQ removes a message, its favorite disappears from the list, and the application later removes the orphaned marks.

Tests and lint:

```sh
go test ./...
go vet ./...
```

Fixtures are for tests and are read-only. To run the application, point `--bpq-dir` at a LinBPQ instance or a disposable working copy; do not use `design/fixtures` as the outbound message queue.

## Install as a web app

Open the instance at its HTTPS URL. An existing reverse proxy can terminate TLS and serve the app at the root of the domain; it must forward `/manifest.webmanifest` and `/icons/` along with the other app routes. The certificate must be trusted by the device.

- **Android (Chrome):** Open the browser menu and choose **Install app** or **Add to Home screen**, depending on the browser version.
- **iPhone/iPad (Safari):** Use **Share → Add to Home Screen**. If offered, leave **Open as Web App** enabled.
- **Desktop:** Use the install option in Chrome or Edge, or **File → Add to Dock** in Safari on supported macOS versions.

The installed app opens in its own window and needs a connection to the BBS instance. It has no offline mode. Plain HTTP instances still work as websites; browsers may offer a shortcut rather than app installation. `http://localhost` is suitable for local testing on the same device, but a LAN address over plain HTTP is not equivalent.

## HTTP API

The API uses UTF-8 JSON. All endpoints except `POST /api/login` require a session. Private responses use `Cache-Control: no-store`.

| Method | Path | Description |
|---|---|---|
| `POST` | `/api/login` | `{callsign,password}` → session cookie. |
| `POST` | `/api/logout` | Sign out. |
| `GET` | `/api/me` | Authenticated user. |
| `GET` | `/api/status` | BBS, import interval/status, queue size, and index counters. |
| `GET` | `/api/messages` | Filtered list; `type`, `q`, `starred=true`, `unread=true`, `page`, `page_size` (maximum 200). |
| `GET` | `/api/messages/{num}` | Metadata, routes, text, and attachment metadata. |
| `PATCH` | `/api/messages/{num}/state` | `{mark_key,read?,starred?}` → update one or both boolean marks. |
| `DELETE` | `/api/messages/read-history` | Clear the signed-in user's read marks, preserving their stars. |
| `GET` | `/api/messages/{num}/attachments/{index}` | Download an attachment after checking message visibility. |
| `POST` | `/api/messages` | `{type:P\|B,to,via,title,body}` → enqueue a message. |
| `GET` | `/api/files` | List 7+ files. |
| `GET` | `/api/files/{name}` | Download a 7+ file; only regular basenames are accepted, and symlinks are rejected. |

List entries and detail metadata return `read`, `starred`, and a `mark_key` when the record can be identified unambiguously. `GET` does not change read history. To mark a message, send its `mark_key` back with the current message number; a stale key or ambiguous reference returns `409` for a visible record. Hidden or missing records return `404`.

## Security

- Callsigns are case-insensitive; passwords are case-sensitive. Users with an empty password or `F_Excluded` cannot sign in.
- Regular users can see bulletins/NTS messages except those with status `K` or `H`, and private messages only when they are the sender or recipient. Sysops can see all valid records. Hidden messages return `404`.
- `Mail/Import`, `Mail/Export`, `Mail/Restart`, and raw 7+ parts are not served.
- File names are validated and symlinks are not followed. Message content and attachment names are rendered as text; MIME HTML is never executed.
- `linmail.cfg` may contain plaintext passwords. Do not copy it into fixtures or this repository; `design/fixtures/linmail.cfg` uses synthetic credentials.
- The application is intended for trusted networks (LAN/VPN). If exposed outside the network, use TLS and perimeter authentication/a reverse proxy.

## Project structure

```text
ARCHITECTURE.md         # on-disk formats and outbound queue behavior
cmd/linbpqpages/        # binary and HTTP server
internal/bpq/           # libconfig, DIRMES, MIME, queue, and 7+ files
internal/api/           # HTTP API, privacy, and sessions
internal/config/        # flags and environment variables
web/                    # embedded English/Spanish interface
design/fixtures/        # synthetic/sanitized examples for tests and development
```

## Roadmap

### Roadmap (current)

- BBS information
- Message list
  - Sort by columns
  - Infinite scrolling
- Messaging
  - File sending (7+ conversion)
  - 7+ messages preview (on the fly / filesystem)  
  - Markdown support
  - Hyperlink auto-detection
  - Recipient & Route auto-completion (based on WP)
- Login without password (read-only)
  - User request form
- Terminal
  - Web application <-> backend <-> Telnet <-> LinBPQ
- API
  - Documentation, examples

### Roadmap (future)

- LinBPQ instance management
  - Sysop
    - Configuration
    - User administration
    - Logs
    - ...

## License

This project is licensed under the [MIT License](LICENSE).

## Author

**Luis Pichio**

- [GitHub](https://github.com/luispichio)
- [QSL.net](https://qsl.net/lw6dio)
