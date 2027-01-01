# pimux — plan

> **Living document.** Update §0 (status) and §10 (progress log) in the same change as
> the work itself. Record new decisions in §9. If code and this doc disagree, fix one of them.

Access every pi agent you and your teammates run (any machine, TUI or headless,
including pi-subagents children) from one mobile-friendly web app behind a
login (OAuth/OIDC or username and password). The agent stays on its own machine; a pi extension connects **out** to the aggregator.

Prior art: PiRC (pirc.dev; E2E relay, single user) and Xpropel/Pi-Remote (extension +
relay). Neither supports team accounts or OIDC.

## 0. Status

| Milestone | Status | Notes |
|---|---|---|
| M0 skeleton + login | ✅ done | dev login for local runs; real OIDC needs a client at the provider |
| M1 enroll + live mirror | ✅ done | e2e: `node packages/plugin/test/e2e/run.ts` |
| M2 drive + queue | ✅ done | |
| M3 subagent children + artifacts | ✅ done | custom `sessionDir` children not covered (D19) |
| M4 PWA + push | 🟨 in progress | built + RFC 8291 vector test; not yet tried on a real phone |
| M5 headless host daemon | ✅ done | |
| M6 team sharing | ✅ done | |

Legend: ⬜ todo · 🟨 in progress · ✅ done · ⏸ parked

## 1. Architecture

```
 host A: pi (TUI) + plugin ─────┐  WSS outbound, host token
 host B: pi (TUI) + plugin ─────┼─────────────► Aggregator.Api (.NET 10)
   └─ pi-subagents children     │                 ├─ db/root.db              users, hosts, keys, audit
 host C: pi-agg host daemon ────┘                 ├─ db/users/{userId}.db    sessions, transcripts, queue (encrypted)
          └─ pi --mode rpc                        ├─ db/artifacts/{userId}/  encrypted blobs
                                                  └─ wwwroot/                built SPA
 browser / phone PWA ◄─ REST + SSE (cookie) ──────┘
                         ▲
                  OIDC provider
```

- Hosts never accept inbound connections. One origin serves both the SPA and `/api/*`,
  so cookie auth works with no CORS.
- The pi session JSONL on each host is the source of truth. The server keeps an
  encrypted mirror, so history stays readable while a host is offline.

## 2. Components

### 2.1 Plugin: `packages/plugin` (pi package)
Uses only the public extension API (verified against pi 1.4.0 and 1.11.0, `dist/core/extensions/types.d.ts`).

| Need | API |
|---|---|
| snapshot | `session_start` → `ctx.sessionManager.getBranch()`, `getSessionFile()` |
| persisted updates | `message_end`, `tool_execution_end`, `session_compact`, `session_tree`, `session_info_changed` |
| live stream (not persisted) | `message_update`, `tool_execution_update` |
| busy / idle | `agent_start`, `agent_settled`, `ctx.isIdle()`, `ctx.hasPendingMessages()` |
| waiting on terminal dialog | `ui_prompt_start` / `ui_prompt_end` |
| prompt | `pi.sendUserMessage(content, { deliverAs, expandPromptTemplates: true })` |
| cancel / compact | `ctx.abort()`, `ctx.compact()` |
| the agent's questions | the `ask_user` tool (`ask.ts`, D53): `ask` in the state, `answer` from the web, `ctx.ui.select` / `input` in a terminal |
| model / thinking | `pi.setModel()`, `model_select`, `thinking_level_select` |
| login | `/pimux login [url]` command; asks for the pairing code via `ctx.ui.input` (§4.2) |

- Open the socket in `session_start` and close it in an idempotent `session_shutdown`.
  Never do this in the factory (pi's docs forbid it).
- Each frame carries a per-session `seq`. The server acks, and an outbox buffers frames
  while disconnected.
- Limitation: in TUI mode, extension dialogs can only be answered at the terminal, so the
  web shows "waiting on host". M5 removes this for headless sessions.

### 2.2 Subagent children (M3)
pi-subagents writes child sessions under `<parentSessionFile without .jsonl>/<runId>/`,
and children often run with `--no-extensions`, so our plugin is not loaded in them. So:
- **Baseline:** the parent's plugin watches that directory and tails child JSONL files
  read-only. It uploads each one as a session with `parentSessionId` and `runId`.
- **If the plugin is loaded in a child** (`PI_SUBAGENT_CHILD` is set): it connects itself
  and reports `PI_SUBAGENT_PARENT_SESSION`. The server dedupes against the tailed copy by `piSessionId`.
- Children whose `sessionDir` is a temp dir are found through the `subagent` tool's
  execution events (spike in M3; record the findings in §9).
- Children are read-only in the UI. Steering a child is out of scope until a pi-subagents API exists.
- The UI shows children as a tree under their parent session, with a live status badge.

### 2.3 Host daemon: `pi-agg host` (M5)
`packages/plugin/src/host.ts`, shipped as the `pi-agg` bin of the plugin package. It opens
its own socket (`hello.daemon`) and, on request, spawns `pi --mode rpc -e <its plugin>` in a
cwd (new session, or `--session <file>` to resume). Each child gets `PI_AGG_DAEMON=<daemon
processId>` and `PI_AGG_PLUGIN=<entry>`:
- the plugin inside the child mirrors the session as usual and reports `managedBy` (D21);
- the daemon only handles process work: `listResumable`, `spawn`, `stop`, `fork`
  (edit a sent prompt), and forwarding `extension_ui_request` dialogs to the web.

### 2.4 Server: `src/Aggregator.Api` (.NET 10)
- `/ws/host`: raw ASP.NET WebSocket, bearer host token.
- `/api/sessions/{id}/events`: SSE. `Last-Event-ID` = seq, so a reconnect resumes with no gaps.
- Browser commands are REST POSTs, relayed to the host socket.
- `HostHub` (in memory) maps connections to sessions and fans out to SSE subscribers with
  one `Channel<T>` per subscriber.
- Queue dispatcher (§3). Coravel jobs for stale hosts, expired pairing codes, artifact GC and retention (§5.4).

### 2.5 Web: `packages/frontend` (TanStack Router SPA)
- Routes:
  - `/`: hosts and sessions, with children nested
  - `/s/$sessionId`: transcript, queue and composer
  - `/hosts`: pairing codes, rename, revoke
  - `/settings`: account, password, notifications; `/settings/admin` (admins): members, add member, retention
- Reuses the design package's `layouts`, `components/Box` and `utils/cn`. Don't import
  `components/System.tsx`, because it depends on react-start.
- Mobile first: composer pinned to the bottom (`dvh`, safe-area insets), collapsible
  tool calls and thinking, camera/photo attach. PWA install; Web Push in M4.

## 3. Prompt queue (CLI parity)

Prompts typed in the terminal and on the web share one queue per session, shown identically
on both sides (D29, D33).

| Web action | Agent idle | Agent busy | pi CLI equivalent |
|---|---|---|---|
| **Send** / Enter | run starts | — | Enter |
| **Steer** / Enter | — | pi's queue: after the current turn's tool calls | Enter while working |
| **Follow-up** / Alt+Enter | — | the plugin's queue: sent when pi settles | Alt+Enter (taken over by the plugin) |
| per follow-up: edit, ↑/↓, send now, remove | | | `/pimux dequeue` into the editor |
| **Stop** | — | abort; queued prompts come back into the composer | Esc |
| **Edit all queued** | — | everything back into the composer | `/pimux dequeue` |

- **Follow-ups are held by the plugin**, not by pi. pi's extension API can add to its queue
  but not read or remove from it, so the plugin takes follow-ups from the `input` event (sources
  terminal and RPC; other extensions' follow-ups stay with pi), shows them in the TUI as a
  widget above the editor, and sends the next one with `sendUserMessage` when the run settles.
  A stop pauses them until the next run (pi's own behavior after Esc); the web can resume.
- **Steering stays in pi's queue.** It's delivered within the run, and the web shows it
  read-only (reconstructed from `input` and `message_start`). Daemon sessions can also take it
  back (RPC `clear_queue`).
- The queue lives in the pi process, like pi's own: it's lost if pi exits.
- Editing an already-sent prompt needs a fork, so it is headless-only (M5).

## 4. Identity, enrollment, security

### 4.1 Web login
- The OIDC provider is set with `AUTH_AUTHORITY` (no default). Discovery is at `<authority>/.well-known/openid-configuration`.
- Client `pi-aggregator-web`: confidential, code + PKCE (S256). Uses ASP.NET
  `AddCookie()` + `AddOpenIdConnect()` with authority `AUTH_AUTHORITY`.
- User key = `sub` (`password:<username>` for password accounts). Roles `admin` / `member`
  (D37): admins manage members and retention; everyone else uses their own and shared hosts.
- Cookie: `Secure`, `HttpOnly`, `SameSite=Lax`. State-changing requests also require the
  `X-Requested-With` header or an antiforgery check.

### 4.2 Host enrollment (pairing code from the web)
Only the web talks to the OIDC provider. pi never does.

1. Logged in on the web, the user clicks **Connect a machine** on `/hosts`. The server
   creates a **pairing code**: 8 chars from an unambiguous alphabet (e.g. `K7QM-2XPA`),
   valid for 10 minutes, single use, and stored only as a SHA-256 hash. The web shows the
   code and the exact command.
2. In pi: `/pimux login https://pimux.example.com`. The plugin asks for the code through
   `ctx.ui.input`, so the code does not end up in command history.
3. The plugin calls `POST /api/hosts/pair` with `{ code, hostName: os.hostname() }`. The
   server consumes the code, creates the `host` row and returns a **host token**: 256
   random bits, of which only its SHA-256 is stored.
4. The plugin saves `{ url, hostId, token }` to `~/.pi/agent/aggregator.json` (mode 0600).
   Every pi process on that machine reuses it, and each one opens its own socket with a `processId`.
5. Revoking a host in `/hosts` deletes its token hash and closes its sockets immediately.

Why a pairing code and not a long-lived token pasted from the web: the long-lived secret
never passes through the clipboard, terminal or screen-share, and every machine gets its
own revocable token. `/hosts/pair` is rate-limited per IP and per user.

### 4.3 Rules
- **A prompt is remote code execution on that machine.** Only the host owner can drive
  it. Sharing is an explicit ACL, read-only by default (M6).
- TLS only. Check `Origin` on the browser endpoints. Cap frame and upload sizes.
- The audit log records who did what to which session. It **never stores prompt or output content**.

## 5. Storage & encryption

### 5.1 Files
| File | Contents | Encrypted |
|---|---|---|
| `db/root.db` | `user`, `host`, `pairing_code`, `host_acl`, `audit`, `migration` | wrapped DEKs only |
| `db/users/{userId}.db` | `session`, `entry`, `queue_item`, `artifact`, `migration` | content columns |
| `db/artifacts/{userId}/{hmac}` | blobs | whole file |

One file per user isolates write contention (SQLite allows one writer per file). Deleting a
user is: delete their file and artifact dir, then their DEK.

### 5.2 Schemas
```
root.db
  user(id TEXT PK, sub TEXT UNIQUE, email, name, wrappedDek BLOB, createdAt,
       passwordHash NULL, role /* admin | member */, disabledAt NULL)
  kv(key PK, value BLOB /* sealed */)  -- VAPID key, retentionDays (absent = forever)
  host(id TEXT PK, userId, name, tokenHash BLOB UNIQUE, lastSeenAt, revokedAt, createdAt)
  pairing_code(codeHash BLOB PK, userId, expiresAt, usedAt NULL)
  host_acl(hostId, userId, level, PK(hostId, userId))          -- M6
  audit(id INTEGER PK, userId, hostId, sessionId, action, ts)

users/{userId}.db
  session(id TEXT PK, hostId, piSessionId UNIQUE, parentSessionId NULL, runId NULL,
          status, model, thinking, enc BLOB /* {name, cwd} */, createdAt, updatedAt)
  entry(sessionId, seq, entryId, parentEntryId, role, ts, enc BLOB, PK(sessionId, seq))
  queue_item(id TEXT PK, sessionId, pos REAL, status, enc BLOB /* {text, artifacts[]} */,
             createdAt, updatedAt)
  artifact(id TEXT PK /* hmac */, sessionId, mime, size, createdAt)
```

### 5.3 Encryption (at rest, per user)
- **Master key (KEK):** 32 bytes from `AGG_MASTER_KEY` (base64). It is never written to
  any db. The server refuses to start without it.
- **Per-user DEK:** 32 random bytes, created on first login. Stored as
  `user.wrappedDek = AES-256-GCM(KEK, DEK, aad = "dek:" + userId)`.
- **Columns:** `enc = version(1) ‖ nonce(12) ‖ ciphertext ‖ tag(16)` using
  `System.Security.Cryptography.AesGcm`, with `aad = table + ":" + rowKey`. The AAD stops
  ciphertext being swapped between rows. Payloads are UTF-8 JSON.
- **Artifacts:** file name = `HMAC-SHA256(DEK, bytes)`, which dedupes within a user
  without leaking hashes of the plaintext. Contents are AES-GCM with `aad = artifactId`.
- **Plaintext metadata** (needed for queries): ids, seq, role, status, timestamps, mime,
  size, model name.
- **Threat model:** protects disk, backup and db-file leaks, and keeps users' data
  separated. It does **not** protect against a compromised running server, which must
  decrypt to relay. End-to-end encryption between browser and host is a possible later
  step (see PiRC) and would also need client-side queue storage.
- Unwrapped DEKs stay in memory only, cached per user and evicted after 15 minutes idle.
- **Key rotation:** re-wrap the DEKs under a new KEK (`Aggregator.Api rotate-kek`). There is no data re-encryption.

### 5.4 Retention
- The default is **forever** (no `retentionDays` in `kv`). One server-wide value, set by admins
  on `/settings/admin` (forever, or N days) and changeable back at any time.
- A daily Coravel job, when a value is set, goes through every user. In their db it deletes
  sessions whose `updatedAt` is older than the cutoff, together with their `entry`,
  `queue_item` and `artifact` rows, and then deletes the artifact files no longer referenced.
  Sessions that are still connected are never deleted.
- Shortening retention warns in the UI, because the deletion can't be undone.
- Deleting a single session by hand (from the session menu) uses the same delete path.

## 6. Protocol (JSON over WS; types in `packages/protocol`)

```
host → server
  hello     { processId, piVersion, hostName, cwd, session: SessionInfo }
  snapshot  { sessionId, entries[] }                 // after hello, session switch, or reconnect gap
  entry     { sessionId, seq, entry }                // persisted
  delta     { sessionId, msgId, event }              // live only
  state     { sessionId, busy, pending, waitingUi? }
  child     { parentSessionId, runId, session: SessionInfo }   // tailed subagent child
  artifact  { id, mime, size, chunk, last }          // chunked base64
  result    { reqId, ok, error? }

server → host
  ack       { sessionId, seq }
  prompt    { reqId, sessionId, content[], deliverAs? }
  abort | compact | setModel | setThinking   { reqId, sessionId, ... }
  readFile  { reqId, sessionId, path }               // M3, owner only
```
Pi entries and events are forwarded as-is. The frontend renders pi message types
(`docs/message-types.md`), so the server stays mostly content-agnostic. Image blocks are
moved out to artifacts on arrival.

## 7. Repo layout

```
pimux/
  AGENTS.md  PLAN.md  mise.toml  .editorconfig  biome.json
  Aggregator.slnx  Directory.Packages.props
  src/Aggregator.Api/
    Program.cs  Database.cs  Crypto.cs
    Table/          record structs + their SQL
    Controllers/
    Sockets/        HostSocket, HostHub
    Plugins/        GlobalExceptionHandler, EventDispatcher
    migrations/     {unixTs}_{Name}.cs
  packages/                     pnpm workspace
    protocol/  plugin/ (extension + pi-agg daemon)  frontend/  design/
  db/                           gitignored
```

## 8. Milestones

Every milestone ends with a manual test on a phone, and §0 and §10 updated.

**M0: skeleton + login**
- [x] `mise.toml` (dotnet 10, node), `.editorconfig` and `biome.json` copied from the reference repos
- [x] Aggregator.Api: Program, GlobalExceptionHandler, migrations runner for root and user dbs
- [x] `Crypto.cs`: KEK load, DEK wrap/unwrap, `Seal`/`Open` + tests (`src/Aggregator.Tests`)
- [x] OIDC login/logout, `GET /api/me`, CSRF header check, dev login (`AGG_DEV_LOGIN=1`, Development only)
- [ ] Register `pi-aggregator-web` at the OIDC provider (user action) and test a real OIDC login. The redirect to the provider (PKCE S256, `query` response mode, callback URL) is verified with a placeholder client id
- [x] Frontend SPA shell with the design layout (vendored as `packages/design`), built into `wwwroot`
- **Done when:** you log in on the phone and see an empty overview, and the user row has a wrapped DEK.

**M1: enroll + live mirror**
- [x] `packages/protocol` types
- [x] `/hosts` page: create pairing code, list / rename / revoke hosts; `POST /api/hosts/pair` (rate-limited)
- [x] Plugin: `/pimux login` + code input, `aggregator.json`, socket with reconnect; resync via `known` (D13)
- [x] `/ws/host`, HostHub, encrypted `entry` writes
- [x] SSE endpoint; session list and transcript view (markdown, tool calls, thinking)
- [x] Cancel SSE and host WebSocket waits on application stopping; verified with SIGINT and open connections
- [x] e2e harness: real pi (1.4.0, now 1.11.0) in RPC mode + fake OpenAI-compatible LLM + real server
- **Done when:** a TUI session on the desktop streams live to the phone and survives a server restart.

**M2: drive + queue**
- [x] Send / steer / follow-up into pi's own queue, shown on web and terminal alike; stop (§3, D29; replaced the server-side editable queue)
- [x] Model + thinking pickers; compact
- [x] `/settings` retention (default forever) + daily cleanup job; manual session delete (offline mirrors only, recursive over children)
- [x] Session title = first user message (encrypted) when the session has no name
- **Done when:** a session on the desktop is driven from the phone the same way as in the CLI.

**M3: subagent children + artifacts**
- [x] Child-session tailing (nested, partial lines, resync on reconnect) + tree UI; spike result in D19
- [x] Image extraction → encrypted artifacts; camera upload into prompts; gallery
- [x] `readFile` download (owner only, 20 MB cap); "fetch" link on tool calls with a path
- **Done when:** a subagent run shows as live children under its parent, and an image from the agent opens on the phone.

**M4: PWA + push**
- [x] Manifest, icons, service worker (network-first API, cache-first assets/artifacts, cleared on logout), transcript backlog over cacheable GET
- [x] Web Push (VAPID + aes128gcm, stdlib only) on done (queue empty), needs-input and error; settings toggle + test button
- [ ] Verify install + notifications on Android Chrome and iOS Safari (home-screen app) over HTTPS
- **Done when:** a long run finishing sends a notification to the phone.

**M5: headless host daemon**
- [x] `pi-agg host`: start or resume sessions via `pi --mode rpc`; dialogs forwarded to the web; fork-edit; stop
- [x] "+ new session" (host, cwd with recent dirs) in the Sessions toolbar (was a `/new` page); dialog panel; "edit" on sent prompts; stop process
- [x] Plugin + daemon bundled with rolldown (`dist/`); e2e runs against sources and the bundle
- [x] Closed sessions on disk listed under each daemon host in Sessions (title = first prompt); opening one imports it read-only; "resume on host" on offline sessions
- **Done when:** an agent is started from the phone on a machine with no pi open.

**M6: team sharing**
- [x] `host_acl` (read = watch, drive = watch + prompt) by teammate email; share UI on `/hosts`; per-host activity (audit) view
- [x] Owner-only: pairing, rename/revoke, share, spawn/resume/stop, host file fetch, delete mirror. Drive: prompt/queue/abort/model/compact/fork/dialogs/uploads
- [x] Removing a share closes the teammate's open transcript stream within one heartbeat (20 s)
- **Done when:** a teammate watches my session read-only.

## 9. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | The plugin connects out from each host; the server only relays | Works behind NAT, with no open ports on desktops |
| D2 | ~~The server owns the editable queue~~ → replaced by D29 | Prompts queued on the web were invisible in the terminal |
| D3 | OIDC only in the web. Hosts pair with a one-time code from the web, then use their own host token | One OIDC client; the server never validates IdP tokens; the long-lived token never passes through the clipboard |
| D4 | `root.db` + one SQLite file per user | User's request; isolates writers; deleting a user is deleting files |
| D5 | Encrypt content columns per user with AES-GCM and a DEK wrapped by a KEK; no SQLCipher | Standard library only, with no native SQLCipher bundle to maintain |
| D6 | SPA served by .NET, not TanStack Start | One auth authority for browsers and hosts; one origin |
| D7 | Subagent children are tailed from the parent's session dir | Children often run with `--no-extensions` |
| D8 | Raw WebSocket for hosts, SSE for browsers, no SignalR | Small, language-neutral protocol; SSE resumes on its own |
| D9 | Retention defaults to forever; one server-wide value set by admins (was per user until D37) | User's request |
| D10 | The upstream design package is vendored into `packages/design` (minus Start-only files) | The repo has to build from a fresh clone for teammates |
| D11 | `Database` opens connections synchronously; table methods stay async like retsuko | SQLite is synchronous underneath; `Crypto` needs sync DEK lookup |
| D12 | Timestamps stored as ISO-8601 UTC strings | They sort correctly in SQL and round-trip as UTC to the browser |
| D13 | No plugin outbox: after each (re)connect the plugin re-announces its session; the server replies `known` (stored entry ids) and the plugin sends the rest | Entries are append-only with stable ids, so a diff is simpler than seq/ack bookkeeping; deltas are allowed to drop |
| D14 | Browser SSE event id = the entry's `seq` (user-db rowid) | `EventSource` resumes with `Last-Event-ID` on its own; the server filters duplicates published during the backlog |
| D15 | System messages are mirrored as stubs (role only); compaction drops `systemMessage` | They hold the whole prompt and tool declarations (tens of KB each) and are never shown |
| D17 | Queue dispatch runs off the host socket's receive loop (`QueueDispatcher.Kick`) | Awaiting it there deadlocks: the prompt's `result` frame arrives on that same loop |
| D18 | A dispatched prompt that never makes the agent busy releases the queue after 5 s | e.g. an extension command consumed it; otherwise the queue would stall forever |
| D19 | Spike result: pi-subagents (installed version) writes children to `<parent file without .jsonl>/<runId>/run-N/*.jsonl` unless `sessionDir` (tool param) or `defaultSessionDir` (config) is set, or the parent has no session file. Only the default layout is tailed | Covers the default; the rest would need a pi-subagents hook. Upgrade if teammates set `defaultSessionDir` |
| D20 | Artifact id = HMAC(DEK, sessionId \| bytes); files are AES-GCM blobs with AAD = id; served with `nosniff`, a sandbox CSP, and as attachments unless a raster image | Per-session dedupe without leaking content hashes; agent-produced HTML/SVG can't run on our origin |
| D21 | Daemon children load the daemon's own plugin (`-e`); `PI_AGG_PLUGIN` makes any other installed copy stay inactive; children report `managedBy` = daemon processId | pi loads two copies side by side (commands become `agg:1`/`agg:2`); dialogs must route to the daemon that owns the process |
| D22 | A dialog is cleared when the daemon reports it closed or the plugin's `waitingUi` goes non-null → null; daemon dialogs that arrive before the session announces are held | pi resolves timed-out dialogs without telling the client; spawn and announce race |
| D23 | Plugin package is bundled (rolldown) with `@earendil-works/*` external; installed from a path or npm | The private protocol package must not be a runtime dependency; pi requires its own package to stay external |
| D24 | No access → 404 (host "doesn't exist"); some access but too little → 403 | Ids don't leak to strangers; teammates get a clear reason |
| D25 | Shared users read through the owner's DEK on the server; nothing is re-encrypted per viewer | The server already holds every DEK (§5.3 threat model); per-viewer keys would only add copies |
| D26 | Docker: `web` (SPA on Caddy, proxies `/api` + `/ws`) and `backend` (API, `/data` volume, not published). Caddy trusts `X-Forwarded-*` from private ranges; the backend trusts the compose network, pinned to `AGG_SUBNET`. Data-protection keys persisted in `/data/keys` | One origin for cookie/CSRF/SSE; the https scheme must survive host proxy → web → backend, and docker picks bridge ranges unpredictably; keys in the container home dir were lost on restart. The keys sit unencrypted next to the dbs, so treat the volume as secret |
| D27 | Closed sessions on disk are listed live from the daemon and imported only when opened (`readSession`, top-level files under `<agentDir>/sessions` only); imports keep the last entry's time as `updatedAt` | Uploading every old transcript up front would copy a whole history nobody asked to share; opening is the consent. Terminal-only hosts (no daemon) can't list disk sessions |
| D28 | Sessions is one tanstack-table of mirrored + disk sessions (subagents as expandable sub-rows): host, directory, created (pi header time), last active, duration (last active − created), traces (= user prompts, as in Langfuse). Filtering is our own predicate (rows of column/operator/value, ANDed, plus search and time range), not tanstack column filters; search, filters and sort live in the URL | Langfuse-style filters allow several conditions on one column, which tanstack's one-filter-per-column model doesn't; the URL keeps them across opening a session and going back |
| D29 | Web prompts go into pi's own queue (`deliverAs` steer/followUp); the server keeps no queue (table dropped). The plugin mirrors pi's queue to the web | User requirement: web and CLI must show and run the same queue. Cost: no per-item edit or reorder; terminal sessions can't be dequeued from the web (extension API limit) |
| D30 | Resume refuses when the session is live in the aggregator (returns it instead) or another pi process runs in that cwd (Linux `/proc`; "resume anyway" overrides) | Two pi processes on one session file diverge silently and can corrupt its tree; pi keeps no lock or open fd to detect it properly |
| D31 | Session names live in pi (`setName` → `pi.setSessionName`, same as `/name`); the web only names offline sessions on the server, and hands that name to pi when the session next connects unless pi already has one | One name for terminal and web, like the queue (D29); pi stays the source of truth |
| D32 | No remote fonts in the repo; the default is the system monospace stack. A deployment's own fonts and colors go in a gitignored `theme/custom.css`, mounted into `web` by compose and linked last in `index.html` | The previous font came from a personal CDN; self-hosters shouldn't load anyone's fonts by default |
| D33 | Follow-ups live in a plugin-held queue (terminal Alt+Enter is taken over via `input` → `handled`); steering stays in pi | Users must edit/reorder/remove queued prompts from the web; pi's extension API can't touch its own queue. Cost: pi's dequeue key doesn't see them (`/pimux dequeue` does) |
| D34 | The session view loads from the end: newest 30 entries, older pages of 40 when the reader nears the top, a window around a prompt picked from the list (gaps fill from the reader's side); a prompt index (`entries?role=user`) keeps the prompt list complete. Scroll position is kept by manual anchoring (`overflow-anchor: none`); markdown is memoized | Rendering markdown, not fetching, was the cost: an 1,800-entry session (8 MB) took 9.7-17 s to show its last reply, now ~0.15 s. Safari has no scroll anchoring, and Chrome's would double-correct |
| D35 | No personal domains or paths in the repo or its history; the OIDC issuer comes only from `AUTH_AUTHORITY` | The repo is public; the deployment keeps its issuer in the gitignored `.env` |
| D36 | Login methods are opt-in (`ENABLE_AUTH_OAUTH` with `OAUTH_CLIENT_*`, `ENABLE_AUTH_PASSWORD`); password accounts come from `AUTH_USERNAME`/`AUTH_PASSWORD` (admin, synced at start, password owned by env) or the server CLI (`user set-password`), PBKDF2-SHA256 600k from the stdlib; `BASE_URL` (origin only) fixes the OIDC redirect URI and pairing URL | Self-hosters without an IdP; no open sign-up; no new dependency; subpath hosting would need router/proxy/service-worker changes |
| D37 | Roles `admin` / `member`, read from the db per request (not the cookie). Admin = the `AUTH_USERNAME` account, or `OAUTH_ROLE_CLAIM` at each OAuth login, or set on the admin page; with no admin, the next login becomes one (migration: the oldest user). Members are disabled, not deleted; disabling rejects the cookie, cuts SSE within a heartbeat and refuses host tokens. Admins can't act on themselves. Login throttling counts only failures | Team use needs member management; disable is reversible and destroys nothing; a role in the cookie would outlive a demotion |
| D38 | The host daemon starts the first `pi` on PATH outside `node_modules` (or `PI_AGG_PI_BIN`) | Under pnpm, PATH starts with the repo's dev-dependency pi (a different version); the user's extensions (e.g. pi-claude-bridge) broke on it |
| D39 | A terminal pi opened on a session the daemon's pi runs is a stale copy: the server keeps the daemon's pi as owner and tells the terminal (`background`); the plugin blocks typing there and runs `/pimux attach` itself at startup (only a command handler may `switchSession`), which waits until that pi is idle with no queue, has the daemon stop it, then `switchSession` reloads the file | pi reads a session file once; two writers split it. Waiting loses nothing; stopping from the web takes over sooner |
| D40 | Workspace UI: top bar (brand, centered search, user), left navigator (sessions/machines/settings tabs, sessions grouped by machine, + new session at the bottom), the page in the middle, and on a session a right inspector (prompts/files/info). Phones: top bar, bottom tab bar, the session full screen with back and ⋯. The window still scrolls; side columns are sticky | One place to move between sessions; the transcript keeps its window-scroll logic (pinning, anchors, lazy loading). Sides are quiet (muted lines, faint selection with a soft bar, color only for working/needs input) so the session leads |
| D41 | Sessions can be hidden (owner only, per owner db `hidden_session`): left out of the session and on-disk lists until unhidden from the filter panel, or until a pi opens the session again. Deleting a mirror also hides it | The pi file stays on the host, so a deleted mirror used to come straight back as "on disk"; hiding keeps everything and is reversible |
| D38 | No resume button: the composer always shows (except read access and subagents), and a prompt to an offline session starts pi on it through the host daemon server-side (`Revive`), then delivers. Concurrent prompts share one start. Drive-share users can revive too | A drive user can already make the agent run anything on the host; one path for every client; two pi on one session file diverge |
| D16 | The transcript shows the active branch: the newest entry if it descends from the reported leaf, otherwise the leaf | The leaf from `state` can lag behind streamed entries; `/tree` navigation moves it back |
| D17 | One host per machine: pairing again matches `host.machine` (the name it first paired with) and reuses that host with a new token, un-revoking it; revoked hosts and their sessions are hidden, not deleted. pi processes re-read the saved config before each reconnect (new server address) and, once their token is rejected, every 5s until it changes; the daemon waits instead of exiting | Re-pairing created a second host and left the sessions on the revoked one; other pi on the machine stayed disconnected until restarted |
| D18 | Disk sync: the daemon sends `sync` (1 min after connect, then every `PI_AGG_SYNC_EVERY`, default 300s; `PI_AGG_SYNC=0` off); the server lists the disk sessions and imports those whose last entry id it lacks (pi only appends), skipping hidden, live and past-retention ones. Same paged import as opening from the web (`SessionImport`); re-imports add only new entries | Sessions only on disk were unreadable while the machine was off; server-driven, so no new daemon state and one import path |
| D19 | Widgets are files (`<project>/.pi/widgets/<name>/`, `~/.pi/agent/widgets/<name>/`) the agent writes with its usual tools; every pi and the daemon watch them and upload changes (`call` → `widget.upload`; the server dedups by hash, so each change is one version). Server keeps versions, one JSON state (set/delete path ops, last write wins per key) and session pins, encrypted per user; folder names and project paths only as a MAC key. Frames load `/w/<sealed token>` (one version, 10 min) under a CSP sandbox without allow-same-origin; a small bridge gives `pi.state` and `pi.send`, relayed by the page. Tools: `widget_show` (inline via the tool result's details, `pin`), `widget_state`, `widget_set_state`; guide as the `pimux-widgets` skill via `resources_discover` | Files keep the agent on tools it knows and let project widgets live in the repo; design after Pi Roam's html-widgets, without Chord: presence, `run` and errors-to-agent came in phase 2 (D21) |
| D20 | Daemon-started pi run under a keeper (`keeper.ts`: holds pi's stdio, serves it on `<agentDir>/pimux/run/<id>.sock`, replays open dialogs to a new client), launched with `systemd-run --user --scope` when available, else detached. The daemon detaches on shutdown instead of stopping them, reattaches on start, and keeps one id across restarts (`<agentDir>/pimux/daemon-id`) so the server's `managedBy` still names it | A `pi-agg` restart killed its cgroup and closed pi's stdin, ending every headless session; the plugin inside pi mirrors on its own, so only the daemon's RPC link needed to survive |
| D21 | Widgets phase 2. Presence is in server memory only (`WidgetFrames`): each loaded frame has a page-made id, reports every 15 s and on change (version, in front, a live value ≤ 4 KB from `pi.presence.set`), closes with a keepalive DELETE (a tombstone stops a late report reopening it) or is swept after 45 s; changes go to the host's viewers as `presence`. `widget_frames` lists them; `widget_run` sends code to one frame over its viewer's own SSE topic (`user:<id>`) and waits for the page's answer (≤ 60 s). Frame errors are stored per newest version (each text once, 20 at most, encrypted) for `widget_errors`, and new ones go to the session the frame is in as a `pimux-widget-errors` message (`sendMessage` steer: into a running run, else into the session), only from people who can drive it. A widget whose folder is gone (`widget.present` from each rescan) is hidden, not deleted, and comes back with its folder. The machines page lists a host's widgets | Presence is momentary, so it isn't worth a table or surviving a restart (pages report again within 15 s); a read-only viewer must not put text in front of the agent; hiding keeps versions and state for a folder restored from git |
| D22 | Agent to agent: plugin tools `pimux_hosts`, `pimux_send` (new session in a cwd via the target's daemon, or an existing one, revived when offline; waits up to 600 s for the reply: a new assistant message and nothing left to run) and `pimux_wait`, as `agent.*` calls on the host socket (`AgentCalls`). Only the caller's owner's hosts, and only those with `host.agents` on (owner toggles it on the machines page; off by default); a pi can't prompt its own session; each start/prompt is audited with the calling machine. A session a pi starts records the caller's session as `invokedBy` (the `from` it sends, else its connection's only top-level session) (user db; display only, unlike `parentSessionId` it stays drivable), and lists nest it there, folded, across machines | A host token could otherwise reach every machine of its owner; reusing spawn/Revive/the live state keeps it to what the web can already do |
| D23 | Agent messages after Pi Roam's agent-to-agent. A message reaches the other agent under `<agent-message from-host from-session from-title [reply]>` (attributes escaped); the web shows it, and a widget's `<widget-send>`, as a card (`taggedPrompt.ts`), lists and titles as "<host> agent: …". Allowed: the machine has agents on and the session's inbox is open (`session.inbox`, info tab: or "replies"); otherwise a message the session got from the caller gives it one reply back (in-memory grant, up to 20; replies never wait, need the receiver running). `pimux_stop` aborts a run under the same rule as messaging (never by grant). Sends are deduplicated by the tool call id (`requestId`, 1 h) and the plugin retries only transport failures with it. A message to a session that is waiting on the caller doesn't wait (they would hold each other). Esc stops waiting, not the other run | The receiver must know a prompt isn't the user's; replies without opening a whole machine; retries must not double a prompt; two agents waiting on each other was seen in a browser check |
| D24 | Widgets after Pi Roam: `widget_read` (any version's HTML, from the server), `pi.state.watch(state, { pending })` (a confirmed change stays applied until a state of its revision arrives, so no flicker), pinned widgets opened in the inspector stay mounted (hidden) across tab switches | The file holds only the newest version; widgets need to show unsaved changes; switching tabs reloaded the frame and lost what was typed |
| D25 | Built-in widgets: the plugin's `widgets/` folder syncs under a third scope, `builtin` (listed in every session of the host, state per host), so older plugins that report the global folder never hide them. Widgets get `pi.git(op, args)`: read-only `log` / `show` / `status` (`git.ts`: fixed arguments, no shell, fsmonitor/external diff/textconv off, patches capped at 400 KB), relayed page → `POST …/sessions/{id}/git` (drive access) → the session's pi in its own folder, or the host daemon with the session's folder when that pi isn't running. First built-in: **Git** (history, commit diffs, working tree, presence on what each person views) | The repository is on the machine and per project, so it can't live in a widget's shared state; drive access because it reads the project's code; a scope of its own avoids a flip-flop with older plugins |
| D26 | Widgets look like part of pimux. The bridge puts a zero-specificity (`:where`) stylesheet before the widget's own: `--pi-*` variables (bg, fg, muted, line, hover, selected, red…cyan, font, mono) on the page, text and controls, a 12px inset, pimux-style buttons and inputs. Once the frame is ready the page sends the computed theme (`widgetTheme.ts`: the app's variables after custom.css and dark mode, plus custom.css's text so its web fonts load in the frame). Pinned and page widgets fill edge to edge, the widgets tab shows one flush under its row, only the transcript boxes it. The skill has a design guide (theme variables, no box, flat and dense, color for meaning, narrow layouts) | Agent-written and built-in widgets looked like third-party embeds; any widget's own CSS still wins, so nothing existing breaks |
| D27 | Files in prompts: any file can be attached (button, paste, drop; 20 MB). Images go to the model as before; other files are written by the session's pi to `<tmp>/pimux/<session>/<n>-<name>` (`writeAttachment`, name sanitized) and listed under the prompt as "Attached files (on this machine)". Offline sessions: model list, model/thinking and compact start pi first (`Revive`, as a prompt does); the selects ask for models only on focus. Widgets can be turned off per machine (`widget.disabled`, owner, settings → widgets: global and built-in). Machines → packages (owner, host daemon): list settings.json packages, install/remove/update through the pi CLI (arguments, no shell, a source never starting with `-`), turn one off with pi's object form (every resource type `[]`) and back on; pimux itself is flagged and confirmed | pi takes images only, so other files must be on the machine for the agent to read; reviving matches prompting; package changes reuse pi's own commands and settings format |
| D28 | Composer completions like pi's editor: `@` (after a space or at the start) searches the session's folder (`complete.ts`: `git ls-files` with untracked, else a bounded walk skipping node_modules/.git/…; fzf ranking; a query with `/` lists that folder), a folder keeps searching, a file goes in as a plain path (pi 1.11). `/` at the prompt's start lists pi's commands (`getCommands`: extension commands, prompt templates, skills) plus `/compact [instructions]`, `/name`, `/model`, `/thinking`, which RPC can't run, so the web app does them (compact now takes instructions). `GET …/complete?kind=file|command&q=` (drive), the session's pi or the host daemon (files) | Parity with pi's terminal editor; only results of the very token are shown and Enter waits for them, so a stale list never picks |
| D29 | pi's footer on the web: the session header's second line (all sizes) is the folder and git branch (muted) and the model and thinking level (plain, `off` hidden); the extensions' `setStatus` texts sit as one line under the prompt box, sorted by key as pi does, ANSI colors mapped to theme colors (`ansi.ts`, nearest hue for 256/truecolor). The composer is one box: the prompt with attach / stop / steer / follow-up / send in its bottom right. Sources: a terminal pi's plugin sets a footer once to keep pi's live status map and restores the built-in one (`footer.ts`; shortcut: drops another extension's custom footer if one was set before), and reports `branch` and `statuses` in its state; a daemon-run pi (RPC, no footer) sends each `setStatus` to the daemon, which reports `statuses` per session (the keeper replays them to a new daemon). Server clips both (20 statuses, 300 chars) | The footer tells at a glance what the terminal shows; pi exposes statuses only to a footer factory, which in pi 1.4 and 1.11 runs at once with the live map |
| D42 | Warm and idle stop. The web opens an offline session (drive access, not a subagent) and after 2 s, once per opening, `POST …/warm` starts its pi through `Revive` like a prompt (daemon only; refused, silently, when a terminal pi may have the file open); the header shows "starting pi…". Starting pi writes nothing to the session, so its last active time stays. Offline, the server shows the session's last known branch and command list (memory only). `IdleStop` (every minute) stops a daemon-run pi that is idle (not working, no queue or dialog, no working subagent) and that nobody has open: `warmMinutes` (5) after a pi only warmed, `idleMinutes` (30) after it last worked or was open, and at most `maxIdle` (6) idle ones per machine, least recently used first (also checked on each start). Per account (`user` columns, settings → idle sessions, 0 = off, audit `stop.warm/idle/max`). Terminal pi are never stopped | Opening a session should show its commands and footer without sending anything; idle pi cost memory (~300 MB each), so they go once unused; open pages and running work are never cut |
| D43 | Fast mode and notices. pi has no fast mode; `@pi-plugins/fast-mode` keeps its footer segment in `globalThis[Symbol.for('@pi-plugins/statusline-registry')]` (key `fast-mode`, set while fast applies to the model), which pimux's plugin reads in the same pi process and reports as `LiveState.fast`: "fast" in yellow after model · thinking. Extensions' `ctx.ui.notify` (one ui object for every extension) is wrapped once per ui object by the plugin and sent as `notify` (2000 chars), which the server passes to open pages only; the transcript shows each after the entry newest when it came, until reload (as in pi's terminal, they are not in the session) | Only that plugin knows fast mode; notices are a command's only answer, so without them `/fast` looked like it did nothing |
| D44 | Markdown links as pi's terminal prints them: only `http(s)`/`mailto` targets are links (new tab); any other target (a code path like `src/a.ts#L10`, `file:`) is text with the target after it in parentheses, muted, unless the text already shows it; muted with a dotted underline, a click (or Enter) copies the target (`navigator.clipboard`, else `execCommand('copy')` over plain http) and "copied" shows as a tooltip at the pointer, so the text never moves. Link targets skip react-markdown's URL sanitizing, since none of those becomes an `href` | Agents cite code as ``[`fn()`](path#L10)``; the web showed only `fn()`, and the link led to a pimux URL that doesn't exist |
| D45 | Machines page laid out like the sessions page: a sticky bar ("machines", "N of M online, setup guide" linking the README, a pairing code button showing the code and, under the bar, the `/pimux login <address>` line while it lasts), a table like the sessions table (status, machine, last seen, pi version, sessions; cards on phones) whose rows select a machine (`/hosts?host=`; the first opens by default on xl), and the selected one's details where a session's inspector goes (drawer below xl): info (name with rename, status, access, sessions, paired, agents button, revoke), widgets (managed, not viewed: grouped built-in, global, per project; on/off, shared state with clear, who has it open), packages (pi's version with `pi update self`; each package's installed version, an update when `pi update` would find one, on/off, remove; install and update all), shares (members, invite at the bottom as "+ new session", activity). Sections are a muted title with count and link actions, then items split by lines only. The daemon reports `pi --version` in its hello and the server keeps it per host (`host.piVersion`, root migration `HostPiVersion` 1797330000); installed versions and update checks use pi's own `DefaultPackageManager` | One place per machine, in the app's own layout; versions and updates are what an owner checks there |
| D46 | No middle dots or em dashes in anything a person sees (web app, plugin's terminal lines, Git widget, push titles, README): pieces of information are split by spacing, lists by commas, missing values are empty or a word | They read as filler |
| D47 | Sent prompts have a copy button left of edit (the text as typed, lines kept; edit still needs a forkable session). The composer browses the session's prompts with Up/Down exactly as pi's editor does (pi-tui `Editor`, `lib/history.ts`): newest first, a repeat moves to the front, at most 100; Up on the first visual line browses back when the box is empty, while browsing, or with the caret at the very start, else goes to the start; Down on the last visual line browses forward while browsing, else goes to the end; elsewhere the caret moves a line; going back saves the draft (text and caret) and going past the newest gives it back; back puts the caret at the start, forward at the end; any edit or a send ends browsing; a recalled prompt shows muted until then (web only: pi's terminal doesn't); an open completion list keeps the arrows. Visual lines are measured with a copy of the textarea (`lib/caret.ts`) | Parity with pi's terminal; multi-line and wrapped prompts move the caret before they browse, as there |
| D48 | MCP in the session's info tab, as pi's `/mcp` (`GET/POST …/sessions/{id}/mcp`, the plugin's `mcp` message, `mcp.ts`). pi keeps MCP state inside its built-in MCP extension, so: a daemon-run pi (RPC, not TUI) runs `/mcp` and pimux reads its status text from `notify` (caught, not sent to the transcript); a terminal pi (TUI, where `/mcp` opens pi's menu there) is described from `mcp.json` (user, then project when trusted, project entries replacing or overriding enabled/exposure) and each server's tools (`mcp__<server>__*`). Reconnect, sign in, sign out run `/mcp <op> <server>` in that pi (prompt access); on/off and exposure are saved to the mcp.json that defines the server (owner) and show what is saved, with a note until pi applies them, and a reload link (D49). Env, headers and tokens are never sent | Parity with `/mcp` as far as pi lets extensions see; the state from pi where it can tell, the config elsewhere |
| D49 | pi's `/reload` from the web: typed in the composer (now one of the web app's own commands, in `/` completion) or the info tab's reload button, and the MCP note's link. `POST …/sessions/{id}/reload` (prompt access, audited) asks the session's pi; the plugin answers at once and then runs its own `/pimux reload`, whose handler calls `ctx.reload()` (only a command's ctx can), the same reload as typing `/reload` (in a terminal pi's TUI too). The runtime and its connection are replaced, so the session drops and comes back. Refused while pi works. Replaces the MCP restart: a reload applies mcp.json in place, even before a session's first prompt | Changes (MCP, packages, extensions) apply without going to the machine; pi itself reloads, so it is exactly `/reload` |
| D50 | Moving a session to another working directory (its own was moved or deleted; pi in RPC mode then can't open it, and pi records a session's cwd for good): the info tab's directory row has "move" (owner, not a subagent; a pi the daemon runs only while idle: it is stopped for the move and started again in the new folder; a terminal pi has to be closed); `POST …/sessions/{id}/move {cwd}` has the host daemon rewrite the header's `cwd` (the file's first line) and move the file into pi's folder for that directory (`--path-with-dashes--`, as pi's getDefaultSessionDir), written whole before the old one goes; the server's session takes the new cwd without changing its last activity, and open pages get the new state; audited. When pi can't start a session because its folder is gone, the error says to move it | Keeps the session's id and history, as if it had always been there; pi's own terminal only offers continuing elsewhere each time, or a fork with a new id |
| D51 | SSE actions and host WebSockets link `RequestAborted` with `ApplicationStopping`; propagate the token through streaming, hello/receive, sends and close handshakes. Pending commands still fail through `HostHub.Remove` / `FailPending` | Request cancellation alone does not end long-lived requests when graceful shutdown starts; otherwise Ctrl-C waits for `ShutdownTimeout` |
| D52 | Notifications for runs a subagent's result starts: pi-subagents hands a finished background run to its parent as a hidden `custom_message` (`subagent-notify`, `subagent-incremental-child-notify`) that wakes it; the server marks the run as started by a subagent from that entry (a user message marks a prompt), and the session's "notify" setting (`muteSubagents`, owner only) drops its "done" and error notifications; "needs input" always notifies. The provider's "prompt is too long" error never notifies (pi compacts and goes on). The transcript shows such a result as a folded "from subagent" block (agent, status, duration) | The parent's reply to a subagent otherwise reads like more of the last prompt's answer, and each background run finishing would buzz the phone |
| D53 | The agent's questions: the plugin's `ask_user` tool (1 to 4 questions, each with 2 to 8 options, one or several to pick; the user can always type instead, or skip) waits inside the tool call for the answer. The open question is in the live state (`ask`, with `waitingUi` set, so "needs input" and its notification come for free), `POST …/sessions/{id}/answer` (prompt access, audited) goes to the session's own pi, not the daemon, so a terminal pi is answered from the web too; there pi's own dialogs ask at the same time and the first answer closes the other side; Esc there stops the run, as elsewhere. On the web a panel takes the composer's place (a prompt then would wait behind the question; the draft comes back), each question with its own box on the composer's completion code (`Completion.tsx`, `@` only: a command in an answer would not run). Number keys pick, but not within 0.8 s of another key: someone may still be typing as the question comes. The server says `asks` in `welcome`; without it (an older one) a headless pi's tool tells the agent to decide itself. Answers are text: no attachments | Ending the turn and answering with a prompt would survive pi stopping, but splits one run in two and notifies "done". If pi stops while it waits, the question is lost with the run |

Open: none.

## 10. Progress log

Newest first. Use one line per change: date, milestone, what changed, and anything left over.

- 2027-01-02 · Fix · A reply blinked (showed, vanished, came back) as it finished: pi saves a message only after extensions hear `message_end`, so the plugin cleared the live copy before the saved entry existed and sent the entry on a later event. It now sends the entry, then clears, on the next tick (e2e pins the order). Running pi need /reload to pick it up.
- 2027-01-02 · UI+plugin · The agent asks with options (`ask_user`, D53): a panel in the composer's place, one question at a time, pick one or several, type your own (`@` completes files) or skip; also in a terminal pi's terminal, first answer counts. The transcript keeps each question with its answer. The composer's completion moved to `Completion.tsx`, shared with the answer box. e2e 64/64.
- 2027-01-02 · UI · Each transcript entry shows its time ("14:03:22"; the date stays in the tooltip) at the right of its first line, brighter while the entry is hovered: on desktop (lg) only, and only while the transcript itself is 42rem or wider (a container query, so resizing or folding the side panes counts). A reply being written holds the place, so it doesn't rewrap when done.
- 2027-01-02 · UI · Rolled back each reply's time shown below it (tried live; the tooltip stays). A subagent group (its cyan line) keeps padding its left only.
- 2027-01-02 · Fix · Unfolded thinking ended in an empty line: models end it with a newline, shown as written (pre-wrap); it is trimmed.
- 2027-01-01 · UI · Hovering any entry in a session's transcript shows when it was written ("2027-01-01 14:03:22", the browser's own tooltip on the entry's row); tooltips inside it (buttons, paths) keep theirs.
- 2026-12-31 · Fix · The info tab's four selects (agents, notify, model, thinking) share one style (`selectClass`): same border and width, 16px on phones (iOS zooms into smaller fields; model and thinking were 14px) and 14px from sm.
- 2026-12-31 · UI · The session page's details pane folds like the navigator (from xl): a fold button at the end of its tabs; folded, a 2.5rem strip with unfold and its tabs as icons (prompts, files, widgets, info, a pin per pinned widget) that unfold onto that tab; the divider's line without resizing; kept in this browser (`agg-inspector-folded`). An open machine's header in the navigator has no tint (`FoldSections` `plain`).
- 2026-12-30 · UI · A subagent's result heads the reply to it inside the cyan line, as a tool's line does (no fold marker; "from subagent" in cyan, agent, status, duration, time); a click shows its text as a tool's output (plain, scrolls when long).
- 2026-12-30 · UI · A subagent's result is a folded header where a prompt's goes ("from subagent", agent, status, duration, time; the message unfolds), and the session's reply to it, up to the next prompt or result and while it streams, sits inside a cyan left line (`runsOf` in Transcript).
- 2026-12-30 · UI · A subagent's result reads like a prompt, quieter: a "from subagent" header (cyan; agent, status, duration, time) over the result with the prompt's left line in cyan and no box, folded when long, so the reply under it reads as the answer to it (it was a folded line the reply ran on from).
- 2026-12-30 · Fix · Clicking a folder suggestion in the new-session form closed the form: the list is drawn on top of the page (outside the popover), so its pointerdown read as an outside click. The list now stops it from reaching the popover's listener.
- 2026-12-30 · UI · The info tab's actions are their own "actions" section (like mcp's) instead of a wrapped row in the list: compact, reload and hide on one line, the red stop process and delete mirror on the next; what each does, or why it is greyed, on hover (`useSessionActions`, `ActionsSection`).
- 2026-12-30 · UI · The session navigator's machines are fold sections like the widgets tab's (shared `FoldSections`): each folds under its header (name, offline, count), the open ones share the height and the line between two resizes them (double click evens out); folded machines (`agg-nav-folded-hosts`) and sizes (`agg-nav-sizes`) kept in this browser.
- 2026-12-30 · UI · Subagent results in the transcript as a folded "from subagent" block (they were hidden, so the parent's reply to one read as more of the last answer); per-session "notify" setting mutes notifications for runs a subagent's result starts (user migration `SessionMuteSubagents` 1797350000, `PUT …/notifications`); no notification for "prompt is too long" (D52).
- 2026-12-30 · UI · "hide" and "delete mirror" work while a daemon-run pi is idle (they needed pi stopped, and opening a page starts it): the server stops it first (`IdleStop.StopFor`, audited `stop.hide`/`stop.delete`) and acts once its socket is gone; greyed while pi works, refused for a terminal pi. The info tab's actions read compact, reload, hide, then the red stop process and delete mirror.
- 2026-12-30 · Fix · The web app stalled for 12 minutes (02:36 to 02:48 UTC) with the server, both proxies and the pi all fine: no request reached the backend while 5 tabs kept their event streams open. The service worker opened the browser cache before every `/api` fetch and wrote each response before returning it, across all tabs (the 85 KB session list several times a second), so a stuck cache stalls every request. It now fetches first and writes the cache in the background (`event.waitUntil`); a cache read that doesn't answer in 2 s counts as empty; the cache is renamed `agg-v2` (the old one is dropped). Lists refetch on live changes at most once a second (was 300 ms).
- 2026-12-29 · M1 · Removed the standalone shutdown test and reverted its shared harness startup change at user request; only the server cancellation fix remains. Earlier SIGINT checks passed; no permanent shutdown regression test retained.
- 2026-12-29 · M1 · Fixed slow Ctrl-C shutdown: SSE and host WebSockets observe application stopping (D51). Original SSE/host code fails the 5 s deadline; corrected connections shut down in 18–30 ms. C# tests 38/38.

- 2026-12-29 · UI · The composer textarea can be resized vertically, with a minimum height of two lines that follows its font and padding.
- 2026-12-29 · UI · The navigator folds (from lg): a fold button at the end of its tabs; folded, a 2.5rem strip with unfold, the sections' glyphs and a "+" for a new session, and the divider's line without resizing. Kept in this browser (`agg-nav-folded`); the width comes back on unfold.
- 2026-12-28 · UI · Light/dark toggle in the header's top right (the dark palette existed but nothing turned it on): the system's theme until clicked, a click flips it and is kept in this browser (`agg-theme`), and flipping back to the system's clears it so it follows the system again. Applied before the first paint (index.html's inline script), with the browser bar color, color-scheme, other tabs and open widgets following. custom.css.example shows per-theme colors.
- 2026-12-27 · UI · Moving a session works while its daemon-run pi is idle (it used to need pi stopped, and opening a page starts it): the daemon stops it, moves the file and starts it again in the new folder; refused while it works (server and daemon check) or runs in a terminal, where "move" is greyed with the reason. The page showed the old folder after a move: the server now publishes the session's state. Needs the daemon restarted.
- 2026-12-27 · UI · Folder fields use the prompt box's completion list instead of the browser's dropdown: folder icon, name with fzf's matches in bold, its folder muted; ↑/↓, Enter or Tab takes one and goes on with its subfolders, Esc closes the list only. Drawn on top of the page (a popover or scrolling pane cut it off), above the field or below where there is more room. The daemon ranks a folder's entries with fzf (needs it restarted).
- 2026-12-27 · UI · Folder fields (new session, moving a session) suggest the chosen machine's own folders under what is typed (`GET /api/hosts/{id}/dirs`, the daemon's `listDirs`: entries starting with the last part, hidden ones once a dot is typed, `~/` kept) and, empty, only that machine's recent ones; they used to offer every machine's recent folders, fetched once. Needs the daemon restarted on each machine.
- 2026-12-27 · UI · Move a closed session to another working directory from its info tab (D50). e2e 62/62.
- 2026-12-26 · UI · The status line keeps its place while pi isn't running: the line the session (else another on its machine) last showed stands in, muted, until pi reports its own; a session seen without one shows none (an empty line counts after 5 s, as pi sends statuses just after it connects). Remembered in the browser (localStorage, `lib/statusLine.ts`).
- 2026-12-26 · UI · Composer: as much space under the status line as between the prompt box and it (4px; iPhones add their home bar's inset).
- 2026-12-26 · UI · A send's error (and "start pi anyway") shows above the prompt box, so the box and status line stay at the bottom; editing the prompt clears it.
- 2026-12-24 · UI · The session's side pane (and the machines page's) is a new one per session or machine: switching no longer keeps the last one's scroll, so prompts open on the current prompt and files on the newest.
- 2026-12-24 · UI · Files tab lists only files a prompt sent and what pi produced: composer uploads start unsent (user migration `ArtifactSent` 1797340000), a prompt marks its files sent, taking one out of the composer deletes it, unsent ones go after a day (hourly job).
- 2026-12-24 · plugin · MCP status with an unreachable server: pi's /mcp waits on it up to a minute, so pimux answers after 6 s with the servers it hasn't heard of as connecting ("pi is still connecting its servers") and asks again every 3 s; the late answer is caught (notices are now matched: /mcp's status, or the server's name for reconnect/sign-in) instead of landing in the transcript. The "runs in a terminal" note shows only for a terminal pi.
- 2026-12-24 · UI · Attachments: files over 20 MB are refused in the composer with their size (the upload used to break mid-way: Kestrel stops reading, the proxy answered 502); a repeated file (the server's id is the content's) isn't attached twice and says so, since a browser can hand over the previous clipboard image on a second paste (seen: pi got the first pasted image twice). Kestrel's own 413 reads "too large" when it gets through.
- 2026-12-24 · UI · `/reload` from the web (composer, info tab, MCP note), as pi's own reload through `/pimux reload` (D49); the MCP restart is gone. Pi with an older plugin need one `/reload` in their terminal (or a restart) first. e2e 60/60.
- 2026-12-24 · UI · MCP servers in the session's info tab, like pi's /mcp: state, tools, errors, exposure, reconnect, sign in/out, on/off, restart to apply (D48). e2e 60/60 with a fake MCP server. Terminal pi show tool counts, not sign-ins or errors (pi gives extensions no MCP state). mcp.json is rewritten whole with 2-space indentation.
- 2026-12-24 · UI · Session files tab: oldest first, opens scrolled to the newest (the pane kept the prompts tab's scroll); the "path on the host" fetch field is gone (fetching a file from a `read` tool call stays).
- 2026-12-24 · UI · A prompt recalled with Up/Down shows muted in the composer until it is edited or sent.
- 2026-12-24 · UI · Copy button on sent prompts; Up/Down prompt history in the composer as pi's editor (D47). The transcript still shows a prompt's single line breaks joined (Markdown).
- 2026-12-24 · UI · Machines page redone like the sessions page: table, details beside it (info, widgets, packages, shares), pi version per machine, package versions and updates, `pi update self`, pairing line with the login command (D45). Middle dots and em dashes gone from the UI (D46). e2e 59/59 (also from the bundle). README previews retaken with it.
- 2026-12-24 · docs · README previews retaken: the session shows code paths, "fast" and a `/fast` notice (the demo's `/fast` imitates `@pi-plugins/fast-mode`, which only applies to OpenAI models); the demo widgets (card finish, payouts rollout) follow the widget design guide (theme variables, no box, panes split by hairlines, one pane below 640px).
- 2026-12-24 · docs · README: fzf completion with argument values, fast mode in the header, extensions' notices and code paths in the transcript, idle sessions (warm on open, stop limits table), machines → packages, settings → widgets. Previews not retaken.
- 2026-12-23 · UI · Clicking a code path after a link's text copies it ("copied" for a moment); works over plain http too. Then: muted with a dotted underline, "copied" as a tooltip at the pointer instead of inline text.
- 2026-12-23 · UI · Links to code paths show their target, `fn() (src/a.ts#L10)`, as pi's terminal does, instead of a dead link (D44). The path doesn't open the file in the files tab.
- 2026-12-23 · UI · `@pi-plugins/fast-mode`: "fast" in the header while it applies; any extension's `ctx.ui.notify` shows in the open transcript (not stored) (D43). Needs the plugin reloaded on each pi. Other fast-mode plugins aren't detected; `/fast`'s arguments (on/off/status) don't complete on the web.
- 2026-12-23 · UI · Opening an offline session warms its pi after 2 s ("starting pi…"); offline sessions show their last branch and commands; idle daemon-run pi stop after 5 min (only warmed) / 30 min (after work), at most 6 idle per machine, set per account in settings (D42). Root migration `IdleStop` 1797320000. e2e 58/58. The 5/30-minute timers themselves aren't covered by a test (only the cap and the warm path are).
- 2026-12-23 · UI · fzf for every completion: `/model` and `/thinking` values, and a folder query (`@src/wi`) ranks that folder's own entries by fzf on what follows it (empty: folders first, by name), on the machine and in the browser, highlighted. The model list loads as soon as `/model` or `/thinking` is typed.
- 2026-12-23 · UI · Completion matching is fzf's (the `fzf` package, fzf-for-js: its v2 algorithm, shorter first among equal scores) on the machine for files and commands and in the browser for the kept command list and held file results; the list highlights the characters fzf matched.  New dependency in the plugin and the web app: machines need `pnpm install` after pulling.
- 2026-12-23 · UI · Completion lists no longer blink: a session's commands are fetched once (an empty query answers the whole list, up to 500) and filtered in the browser; file answers are asked on every key and, while the next one loads, the last one stays narrowed to what is typed (or as it was). Enter still waits for the fresh file answer. Measured key by key in a browser.
- 2026-12-23 · UI · Slash commands: pi's built-ins never reach the model as text (RPC can't run them): `/compact`, `/name`, `/model`, `/thinking` run in the web app, `/model` or `/thinking` without a value opens its list, the rest are refused with why. `/model ` and `/thinking ` complete their values (the session's models and levels). The composer clears on submit and puts the prompt back if sending fails (typing right after Enter no longer mixes into the sent text). Extension commands, templates and skills were already running (checked on pi 1.4 and 1.11, idle and busy); other extensions' argument completers aren't reachable through pi's API.
- 2026-12-23 · UI · pi's footer on the web (D29): header subtitle with branch, model and thinking; extension statuses under the prompt box, in theme colors; buttons inside the prompt box. e2e: a daemon-run session's statuses and a session's branch; frontend test for the ANSI mapping; checked with an interactive pi in a pseudo-terminal (statuses reach the web and change live, pi's own footer still draws) and in a browser idle and busy. Left: "fast" (no source in pi or claude-bridge).
- 2026-12-23 · plugin · The package's pi entry is `src/index.ts`, not `dist/index.js`: pi 1.11's `/reload` re-runs a `.js` extension from Node's module cache (a rebuilt bundle never loads until pi restarts), while TypeScript it compiles again each time. Checked with pi 1.11: a changed source loads on /reload, and the package plus the daemon's `-e` of the same file load one copy. `dist` stays for the bundled e2e run.
- 2026-12-23 · UI · `/` lists pi's commands for a session whose pi runs an older plugin too, when the host daemon runs it (asked of pi's RPC `get_commands`); otherwise the list says why ("/reload it", or pi not running). The command endpoint answers `{ commands, note }`.
- 2026-12-23 · UI · `@` file and `/` command completion in the composer (D28). e2e: files and commands through the session's pi; plugin unit tests for fuzzy, folders and command ranking; frontend tests for the token, applying and web commands; browser check on desktop and phone (caught stale results picking the wrong item and a caret jump; both fixed).
- 2026-12-23 · UI+M5 · (D27) Idle is green in the sidebar too. Paste or drop images and files into the composer (files land on the machine and are named in the prompt). Model, thinking and compact work on offline sessions (pi starts first). Settings → widgets turns global and built-in widgets off per machine. Machines → packages manages each machine's pi packages. e2e: file prompt, offline model list, widget off/on, packages list/off/on and refusals; plugin unit tests for attachment names and settings.json edits; browser check of all of it.
- 2026-12-23 · widgets · Frames get pimux's scrollbar colors (classic Chrome scrollbars were white). Git widget: nothing selected at first (the history fills it), a click opens a commit's diff beside it, a second click (or ‹ History on a phone) closes it.
- 2026-12-23 · widgets · Widgets tab as sidebar sections: any number open, sharing the tab's height, resized by dragging the line between open ones (double click evens them), open/sizes kept per session; no duplicate title under a section header. `pi.git` falls back to the host daemon when the session's pi predates it, with a clear message when neither can; the Git widget keeps errors visible ("Loading…" before the first answer) and shows dot-paths right.
- 2026-12-23 · widgets · Widgets follow the theme (D26): `--pi-*` variables and defaults in every frame, the user's fonts loaded there too, pinned/page/tab widgets without a box, a design guide in the skill, the Git widget rebuilt on the theme (full bleed, navigator-style selection, theme greens and reds). Caught in the browser: a duplicate `base` in the bridge broke every widget; e2e now compiles the bridge.
- 2026-12-23 · widgets · Built-in widgets (D25) and the first one, **Git**: history (paged), commit diffs with line numbers and foldable files, the working tree (uncommitted diff, untracked files), presence on what each person views, phone layout list → diff. `pi.git` for any widget. Tests: plugin unit test on a real repository, e2e step (listed as builtin; log/show/status through the session's pi; refusals), browser check on desktop and phone.
- 2026-12-23 · docs · README title image (`docs/images/hero.png`, 1600×1100 @2x): the card-finish widget pinned beside its session, inline too, with a teammate adjusting it and the agent saving the finish the widget sent.
- 2026-12-22 · docs · README widget preview is now an interactive 3D card-finish widget (three.js, sliders and presets in shared state, presence on the slider being dragged, `pi.send`), pinned in a widened pane on desktop and on its own page on the phone.
- 2026-12-22 · UI · Prompts taller than 6 lines (any: typed, widget sends, agent messages) show folded with a fade and "show all" / "fold" (`FoldedPrompt`, measured with a ResizeObserver, `6lh`).
- 2026-12-22 · widgets · Wide widgets: the session's right pane may widen to 65% of the window (per-pane limits in `usePaneWidth`), and ⤢ on a widget's bar opens it on its own page `/s/$hostId/$sessionId/w/$widgetId` (full width, back link, sends still to the session). Previewed with an sl2-style HUD editor.
- 2026-12-22 · docs · README previews regenerated in the deployed theme's font (Maple Mono).
- 2026-12-22 · docs · README: widgets (presence, errors, versions, `widget_read`, cards) and agents on other machines, previews regenerated with a widget (pinned + inline, two people) and an agent-started session; the lost `## Hosting` heading restored. Fixes the capture found: widget frames crashed the page on plain HTTP (`crypto.randomUUID` is secure-context only; now `getRandomValues`); the machines page is wider so five buttons stay on one row.
- 2026-12-22 · UI · "Working"/running is yellow again, with the theme's yellow now `#7f6109` (was `#6f6c1b`); removed the temporary counter widget (its folder; the server hides it).
- 2026-12-22 · agents+widgets · Roam parity (D23, D24): agent messages carry a sender block and show as cards, as do widget sends; one reply per message even where agents are blocked; per-session inbox (open / replies, user migration `SessionInbox`); `pimux_stop`; Esc stops waiting; deduplicated, retried sends; no mutual wait. Widgets: `widget_read`, `watch(state, { pending })`, pinned frames kept loaded. Titles of agent-started sessions read "<host> agent: …". e2e: sender block, inbox, replies with agents blocked (two, then refused), stop, widget_read; C#: dedup, sender block escaping; browser check of cards, inbox, pending, kept frames. Left: none of the list (agent `@` mentions and person-made widgets were not asked).
- 2026-12-22 · M5 · Fix: a daemon spawn could fail with ECONNREFUSED (the keeper's socket file exists from bind, a moment before listen) and leave an unattached keeper; `attachListening` retries refused connects until the start deadline. Seen on 5ml-pc; unit test for the gap.
- 2026-12-22 · agents · A plugin from before `from` still nests what it starts: the server takes the calling connection's only top-level session. Linked the first remote test session (5ml-pc) to its caller by hand.
- 2026-12-22 · agents · Sessions `pimux_send` starts nest (folded) under the session that started them, in the sidebar and the table, with the machine shown when it differs (`session.invokedBy`, user migration `InvokedBy`). Machines page: the agents switch is a button in the row, "agents allowed" (green) / "agents blocked", same width either way; buttons wrap as one group (revoke no longer cut off on phones). "Working"/running is blue instead of yellow (waiting for input stays yellow).
- 2026-12-22 · agents · Agent to agent (D22): `pimux_hosts`/`pimux_send`/`pimux_wait`, per-machine `agents` opt-in on the machines page, root migration `HostAgents`. e2e step: off by default, start a remote session and get its reply, continue it, refuse prompting itself. Left: no cancel of a waiting `pimux_send` (Esc waits for the call to end).
- 2026-12-22 · ops · pi 1.4.0 → 1.11.0 (managed install; 1.4.0 kept beside it). e2e 52/52 from source and bundle on 1.11, no plugin changes needed; the plugin still accepts ^1.4.0.
- 2026-12-22 · widgets · Widgets phase 2 (D21): presence (`pi.presence`, `N open` on the card), `widget_frames`/`widget_run`/`widget_errors` tools, frame errors steered into the session, deleted folders hide their widget, a machine's widgets under machines → widgets. e2e step plus a real-browser check (two people, a `widget_run` click, an error, closing tabs). Left: version diffs (phase 3).
- 2026-12-22 · M5 · Headless sessions survive a daemon restart (D20): keepers in their own systemd scopes, reattach, stable daemon id. e2e step restarts the daemon with a dialog open; checked by hand that a keeper outlives `systemctl --user stop` of the unit that started it. Sessions started by a daemon before this still stop at its next restart.
- 2026-12-22 · widgets · HTML widgets phase 1 (D19): file sync, versions, shared state, `pi.send`, sandboxed frames, inline/widgets tab/pinned tabs, agent tools and skill; plugin↔server `call`/`reply`; fake LLM `tool <name> <json>`. Left: presence, `widget_run`, frame errors to the agent, deleting widgets whose folder is gone, a machine-level widgets page.
- 2026-12-21 · UI · `scrollbar-gutter: stable` on html: the layout no longer shifts ~15px when a filtered list stops scrolling (classic scrollbars only).
- 2026-12-21 · UI · `--font-mono` in the design theme (code, pre, kbd); themes set it in custom.css (`var(--font-main)` for the same font).
- 2026-12-21 · UI · Session duration is active time (each prompt → its last reply or tool result, summed; `activeMs` from the server, from the disk scan for on-disk sessions), not creation → last activity. Run ends ignore system stubs, renames and extension entries written later, in the prompt list too.
- 2026-12-21 · UI · Storage used: per machine in account settings (`/api/me/usage`, encrypted entries + artifact sizes, revoked machines too) with the account total on disk (db, WAL, artifact files); per member on the admin page; per session (with subagents) in session info. e2e step added.
- 2026-12-21 · M5 · Disk sync (D18): daemons copy sessions only on disk to the server and catch up grown ones; `lastEntryId` in the disk scan; import moved to `SessionImport`. e2e step with a second machine. pi-subagents children of on-disk sessions are not synced.
- 2026-12-21 · UI · Current prompt is picked by seq (entry under the header → last prompt starting at or before it), so a prompt above a gap counts before it loads; it fell back to #1 while scrolling up from the tail. Entries carry `data-seq`.
- 2026-12-21 · UI · Jumping to an early prompt: the prompt list kept only loaded prompts plus those older than the oldest loaded one, so the middle vanished and numbers shifted; now "not loaded" is per entry. The transcript re-pinned to the end in the frame the jump's page rendered (scroll event not yet delivered), leaving the gap unreachable; it now checks the scroll position before following the end. A prompt whose run reaches a gap shows no duration.
- 2026-12-21 · M5 · Importing a session from disk goes in ~4 MB pages (`readSession` `start`/`next`): files over the 32 MB frame limit failed with "too large to import". A failed first import is rolled back. e2e step with a 36 MB file.
- 2026-12-19 · docs · README previews retaken (cards on phones, header search, /pimux); README: navigator/table/filters/⌘K/hide, prompt list, machines page naming, revoke and re-pair. Example domain pimux.example.com.
- 2026-12-19 · plugin · pi command renamed `/agg` → `/pimux` (status bar `pimux ●`). Terminal pi need `/reload`.
- 2026-12-19 · UI · Phone session cards: status dot before the name (aligned with the page title), expand arrow at the end of the first line, no column header; page title "sessions" on phones.
- 2026-12-19 · UI · Phones: the session table is the sessions page (grouped list and `?table` gone); search moved into the top bar on phones too (16px there against iOS zoom).
- 2026-12-16 · UI · Prompt list: also re-places the current prompt when the prompt index arrives (earlier prompts inserted above at scrollTop 0 got no scroll anchoring) and when the panel or page resizes; far jumps center, reading scrolls minimally.
- 2026-12-16 · UI · Prompt list scrolls to the current prompt: centered (or as far as it goes) when a session opens, then follows the transcript as you read.
- 2026-12-16 · UI · Transcript paragraphs: my-2.5 (was my-1.5).
- 2026-12-16 · UI · Session transcript text is text-sm (composer stays base size: iOS zooms into inputs under 16px).
- 2026-12-16 · M6 · Re-pairing a machine reuses its host (no duplicate host/sessions); revoked hosts disappear with their sessions; plugin and daemon pick up a new token from the saved config. e2e step added. Live data: duplicate `cindy` merged into the original.
- 2026-12-16 · docs · Project renamed to pimux (header, titles, PWA manifest, notifications, docs, package names `pimux`, docker images `pimux-web`/`pimux-backend`). Kept for compatibility: `/agg`, `aggregator.json`, `AGG_*`, cookie, C# `Aggregator.*`, `@pi-aggregator/*` scope, compose project (its volume holds the data).
- 2026-12-16 · M5 · Hide sessions (D41): hide in the table (hover, closed/on-disk rows) and the info tab, unhide under "Hidden sessions" in the filter panel; delete mirror hides too; reappears when pi opens it. e2e step added.
- 2026-12-16 · UI · Session table: status as a dot and small text (no box) in a narrower column; subagents folded by default; narrow/phone rows show a dot and host · directory · time under the title, aligned with it, with spacing between rows.
- 2026-12-16 · docs · README previews retaken with the new workspace design (desktop at 1920×1080).
- 2026-12-16 · UI · Rename moved from the session header to the info tab; context use (pi's estimate, new `LiveState.context` from the plugin) shown there with a bar; home directories shown as `~` everywhere incl. new-session suggestions (daemon expands a bare `~` too); table header 28px; files tab 3 images per row opening an in-app preview; settings pages lose their inner account/admin tabs. Terminal pis need `/reload` and the daemon a restart to report context.
- 2026-12-16 · UI · One row height (30px) for navigator items and session-table rows (a minimum in the table: two-line rows on narrow widths grow). Previews now at 1920×1080.
- 2026-12-16 · UI · Status dots without halo (StatusDot, quiet palette in side lists); session header shows a colored dot instead of the status badge; brand no longer clips descenders; session table fixed-layout (columns keep their width while loading and searching); navigator rows as tall as table rows (44px), subagents folded by default with a chevron (the viewed one unfolds its parents); filter "all" aligned with the counts.
- 2026-12-16 · UI · All-sessions page laid out like a session: sticky header (title, "n of m sessions"), table in the middle, filters docked on the right like the inspector (resizable; a right drawer below xl, bottom sheet on phones). FilterBar removed.
- 2026-12-16 · UI · Light line under the session header; sessions page: filter panel always docked at xl (button only below), time range at its bottom, filter and table headers aligned, 14px table; all fields use the search box's soft border (dark on focus); send not bold.
- 2026-12-16 · UI · New workspace design (D40): app shell with navigator and inspector, phone tab bar and session header, `#n · time · duration` above prompts, soft muted bars, frameless sections (Box), session table fits its width again. Old SessionBar, drawers and design RootLayout/SideNav no longer used. Context/token/cost in the info tab not shown: pi does not report them to the server yet.
- 2026-12-15 · docs/UI · README previews retaken (full-height panels, 12rem nav). Fix: the prompt panel's negative bottom margin made the session page 12px taller, shifting the nav up when scrolled to the end.
- 2026-12-15 · UI · Left panes as full-height panels (variant B): from the nav border to the divider line, inner padding = layout padding, full-width row highlight with a 2px bar; the session title bar's line runs edge to edge; phone drawer/sheet rows match.
- 2026-12-15 · UI · Prompt list spacing back to the original (inset rows, left bar on the current prompt); kept: pinned PROMPTS (n) header (count in the phone drawer too) and duration-left / date-time-right.
- 2026-12-15 · UI · Prompt list rows and the PROMPTS (n) header share a 0.5rem inner padding; the header stays pinned while the list scrolls (docked and in the phone drawer, which now shows the count too).
- 2026-12-15 · UI · Prompt list: rows flush with the PROMPTS header (no inset/left bar), duration next to #n, full date and time (YYYY-MM-DD HH:mm) on the right.
- 2026-12-15 · UI · Filter panel keeps a fixed section order (active filters no longer jump to the top).
- 2026-12-15 · ops · `GET /api/health` (no login, opens the root db) and compose health checks: backend via bash /dev/tcp (no curl in the image), web via wget; web waits for a healthy backend.
- 2026-12-14 · UI · Left panes (session filters, prompt list) get a visible divider: drag or arrow keys to resize (180–560px, at most half the window), double-click resets, width remembered per pane.
- 2026-12-14 · UI · Session filters as a Langfuse-style faceted sidebar: one section per column with a summary chip, checkbox values with counts and "only", ranges for numbers/dates, active first, clear all; sticky rail at xl, bottom sheet below. URL filter format unchanged.
- 2026-12-14 · docs · README: one pi per session (background start from the web, terminal takeover at startup), daemon pi lookup.
- 2026-12-14 · M5 · Terminal pi takes over a daemon-run session by itself at startup (no `/agg attach` to type). Not tried in a real TUI, only RPC mode in e2e.

- 2026-12-14 · M5 · `/agg attach`: hand a daemon-run session to a terminal pi (stale copy blocked until then). e2e step added; harness clears PI_AGG_DAEMON/PI_AGG_PLUGIN so tests can run from inside a daemon-run pi.
- 2026-12-14 · M1 · Two pi on one session: when the owning connection closes, another connection with the same session takes over (state reset and published) instead of the session going offline. e2e step added.
- 2026-12-14 · M5 · Daemon started the repo's dev pi 1.10 instead of the installed 1.4 (pnpm PATH) → claude-bridge "prompt-capture" errors on web prompts; now skips node_modules/.bin and logs the pi it uses. Revive: missing session file gives 409, not 500.
- 2026-12-14 · M5 · Resume button removed; composer always shown; prompting an offline session revives it via the daemon (one start for concurrent prompts, "start pi anyway" on MAYBE_OPEN). e2e step added.
- 2026-12-14 · docs · README rewritten: what it is, features, how it works, quick start (hosting + connecting machines), login/roles, commands, hosting, config, development.

- 2026-12-14 · auth · Roles (admin/member), `/settings/admin`: members (role, set password, disable), add member, server-wide retention; `OAUTH_ROLE_CLAIM`; failure-only login throttle; migration Roles (oldest user → admin, retention → kv). e2e step added.
- 2026-12-14 · auth · Env renamed: `ENABLE_AUTH_PASSWORD`, `ENABLE_AUTH_OAUTH`, `OAUTH_CLIENT_ID/SECRET`; admin account from `AUTH_USERNAME`/`AUTH_PASSWORD`.

- 2026-12-14 · auth · Username/password login (CLI-created accounts, change in settings, rate-limited, share by username), OIDC behind `ENABLE_OIDC`, `/login` page, `BASE_URL`; e2e step added. Deployments must now set `ENABLE_OIDC=1`.
- 2026-12-14 · ops · Removed personal domains/paths from files and the whole history (rewritten, force pushed); `AUTH_AUTHORITY` now required with a client id, no default.
- 2026-12-14 · docs/UI · README preview as desktop/mobile pairs, session preview with an image; transcript stays pinned to the end when an image grows the page (only scrolling up unpins).
- 2026-12-14 · docs · README previews (sessions, session, hosts on desktop; sessions, session on mobile) in docs/images, from a scripted demo; fixed numbered-list markers spilling left (pl-[4ch]) and the squeezed offline host row on mobile.
- 2026-12-14 · UI · Nav back to plain theme text (no icons, normal size); artifacts moved out of session details into an "artifacts (n)" sheet next to "prompts (n)"; both sheets portaled to body (the sticky composer's z-10 hid them under the session bar).
- 2026-12-14 · UI · Polish: header icons/title share one size and center line; nav with icons, active state, mobile drawer with backdrop and account footer; session details as an aligned label/value list without shadows (pinned prompt flat too). Vendored design diverges from upstream, listed in packages/design/README.md.
- 2026-12-14 · UI · Desktop: the session bar spans the prompt list and the transcript; the prompt list sticks below it.
- 2026-12-14 · UI · Session bar on mobile: only name, status and ⌄; rename and model move into the unfolded panel (which has rename on every screen size). Desktop bar unchanged.
- 2026-12-14 · UI · Session header replaced by a sticky one-line bar (name ✎, status, model chip, ⌄ for host/cwd/thinking/compact/stop/files as an overlay panel that never shifts the transcript). Pinned prompt, prompt jumps and scroll anchoring measure from the bar.
- 2026-12-14 · UI · Lazy session loading (D34): last reply of an 1,800-entry session visible in ~0.15 s instead of 9.7-17 s; older pages on scroll-up without the view jumping; jump to an early prompt in ~0.3 s. e2e 39/39.
- 2026-12-14 · M4 · Notifications: every push now shows a notification (a skipped one made Android show Chrome's generic "updated in the background" under the Chrome icon); monochrome status-bar badge; "done" titled with the session and the start of the last reply. Service-worker push handling checked in Chrome via CDP. Still not verified on a real phone.
- 2026-12-14 · queue · Follow-up queue manageable from the web (edit, reorder, send now, remove, take back), for terminal sessions too: the plugin holds follow-ups and shows them in the TUI (D33). Stop restores the queue everywhere. e2e 38/38 (sources and bundle).
- 2026-12-14 · deploy · Personal font CDN removed from the whole history (rebased M0). Fonts/colors now come from a local `theme/custom.css` mounted by compose (D32).
- 2026-12-14 · UI · Status is the first column in Sessions. Sessions can be renamed from the session header (✎); live ones through pi itself (`/name` in the terminal shows on the web too), offline ones adopted by pi on resume (D31). e2e 36/36 (sources and bundle).
- 2026-12-14 · UI · Pinned prompt: hidden whenever any prompt is visible between header and composer; compact (text-sm, 2 lines, tight padding), number aligned with the text, ▾/▴ to expand with line breaks kept.
- 2026-12-14 · UI · Pinned prompt: while reading an answer, its prompt stays pinned under the header (zero-height sticky overlay, so pinning/collapsing never shifts the page); long prompts collapse to ~3 lines with "more", tap to expand.
- 2026-12-14 · UI · Running state made obvious: labelled status badge (working with spinner / needs input / idle / offline / on disk) in the sessions table (new Status column, sorts running first) and session header; "working · m:ss" line above the composer; ● in the tab title while working.
- 2026-12-14 · M3/M4 · Bug: tapping an image opened a tab with the app's "Not Found" page; the service worker answered every navigation, including `/api/...` artifact links, with the SPA shell. Fixed in `sw.js`; images now open in an in-app viewer (a new window in the installed app has no back button). Agent-produced images (tool results) show under the collapsed tool call. Fake LLM can call pi's `read` tool; e2e 34/34 checks a real PNG round trip. Storage needs no object store (no MinIO/RustFS).
- 2026-12-14 · sync · Bug: "resume on host" started a second pi on a session a terminal pi (started before the plugin was installed) already had open; the two diverged. Now: resume returns live sessions as is and refuses when another pi runs in that directory. Web prompts use pi's own queue (shown identically in terminal and web, from both sides); Enter/Alt+Enter like the CLI; stop/edit-queued restore the queue on daemon sessions. Server queue removed. e2e 33/33 (sources and bundle).
- 2026-12-14 · UI · Session view: prompt list (Langfuse-style; #, time, run duration, current prompt highlighted, click to jump) as a left panel on xl and a drawer from the sticky bar below xl. Fixed opening at "almost the end": the page now scrolls to its real end (the sticky composer used to cover the last lines) and re-pins when late content grows it.
- 2026-12-14 · UI · Sessions tab rebuilt as a table with Langfuse-style filters; "new session" tab removed (button in the toolbar). Server: `createdAt` = pi header time, `updatedAt` only moves on activity, prompt counts; daemon lists all disk sessions (scan cached by mtime/size; 53 files / 58 MB in ~200 ms). e2e 29/29, filter unit tests.
- 2026-12-14 · M5 · Sessions list shows each daemon host's closed sessions ("on disk"); open = read-only import, then "resume on host". e2e 29/29 (sources and bundle).
- 2026-12-14 · M5 · `pnpm --filter pi-aggregator host` runs the daemon from a clone via tsx (no build step); README and systemd unit use it.
- 2026-12-14 · deploy · Split into `web` (Caddy + SPA) and `backend` images in compose (D26). Checked through Caddy: SPA fallback + cache headers, https redirect URI across two proxy hops, pi WebSocket, live SSE deltas, login + data surviving a backend restart.
- 2026-12-14 · deploy · Dockerfile + docker-compose.yml + .env.example. Fixed two things only a container exposed: login keys not persisted, forwarded headers untrusted from the docker gateway. Checked in the container: SPA, https redirect URI behind a proxy, host pi mirroring, data and login surviving a restart.
- 2026-12-14 · M0 · Fixed OIDC callback: `form_post` would have been blocked by the CSRF check, now `query`; failed/expired callbacks give a 400 page instead of 500. Checked against the provider's discovery with a placeholder client.
- 2026-12-14 · M6 · Host sharing (watch / watch + prompt) by email, owner-only actions, activity log with names, stream cut on unshare. e2e 28/28 (second user: hidden until shared, read 403s, drive prompt + audit without content, unshare closes SSE).
- 2026-12-14 · M5 · Host daemon (`pi-agg host`): spawn/resume/stop headless pi, web-answered extension dialogs, fork-to-edit, `/new` page. Plugin bundled to `dist/`. e2e 24/24 on sources and on the bundle.
- 2026-12-14 · M4 (wip) · PWA + Web Push server/client. Fixed a startup crash from static init order across partial migration files (§11.2). Removed comments that only restated code; tightened the comment rule in §11.1. e2e 17/17 green.
- 2026-12-14 · M3 · Subagent children tailed read-only (nested), images both ways as encrypted artifacts, host file fetch, gallery. e2e: image prompt round trip + artifact files not plaintext, file fetch, child tailing + read-only enforcement.
- 2026-12-14 · M2 · Drive from the web: send/steer/queue (edit, reorder, delete), stop / stop + clear, model + thinking, compact, retention settings + daily job, mirror delete, session titles. e2e covers queue order after edit/reorder/delete, steer, abort+clear, models, retention validation. Found and fixed a dispatch deadlock (D17).
- 2026-12-14 · M1 · Pairing + host socket + encrypted mirror + SSE + overview/hosts/transcript UI. e2e passes against pi 1.4.0 (pair, live session, entries/deltas/busy, SSE resume, no plaintext in user db, offline on exit). Screenshots checked at 390px. Session titles fall back to cwd (no first-message title yet).
- 2026-12-14 · M0 · Skeleton: .NET API (sqlite root/user dbs + migrations, AES-GCM crypto, cookie + OIDC auth, dev login, CSRF header), protocol types, SPA shell. Smoke-tested with dev login; real OIDC login still untested (needs client registration).
- 2026-12-14 · plan · Host login changed from OIDC device flow to a one-time pairing code made in the web (D3). Retention is forever by default and editable per user (D9, §5.4). Roles deferred.
- 2026-12-14 · plan · Wrote this plan. Verified pi 1.4.0 extension API, pi-subagents child session layout and the OIDC provider's discovery (device flow supported).

---

## 11. Code style

Match the reference repos: `~/repo/retsuko-backend` for C# and the upstream design repo for
TypeScript/React. When in doubt, copy the nearest existing file.

### 11.1 General
- 2-space indent, LF line endings, UTF-8, final newline, no trailing whitespace (`.editorconfig`).
- Comments only for what the code can't say: a non-obvious reason, constraint, security
  decision, or format/unit of a value. No comments that restate a name, summarize the next
  lines, or describe a component ("Shared control styles", "Mirrors the session"). When in
  doubt, leave it out. One line where possible; no commented-out code.
- Keep the code to the smallest change that solves the task. No speculative options or
  layers. A known limit gets a `// shortcut: <limit>, <when to upgrade>` comment.
- Never log prompt or output content, tokens or keys.

### 11.2 C# (.NET 10)
- `mise.toml` pins `dotnet = "10"`. Central package versions live in
  `Directory.Packages.props`; `.csproj` lists packages without versions. `Nullable` and
  `ImplicitUsings` are enabled. The solution file is `.slnx`.
- Braces on the same line everywhere (`csharp_new_line_before_* = false`).
  `else`, `catch` and `finally` go on the closing-brace line.
- File-scoped namespaces: `namespace Aggregator;`, `namespace Aggregator.Controllers;`.
- Inheritance is written with no space before the colon: `class HostController: Controller`.
- Use PascalCase for types, methods and properties. **Record positional parameters are
  camelCase**, so the JSON shape is camelCase without converters:
  ```cs
  public record struct Host(string id, string userId, string name, DateTime? lastSeenAt) {
    public static async Task<Host?> Get(string id) {
      using var conn = Database.Root();
      using var command = conn.CreateCommand();
      command.CommandText = "SELECT userId, name, lastSeenAt FROM host WHERE id = $id";
      command.Parameters.AddWithValue("$id", id);

      using var reader = await command.ExecuteReaderAsync();
      if (!reader.Read()) {
        return null;
      }

      return new Host(id, reader.GetString(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetDateTime(2));
    }
  }
  ```
- Data access is raw SQL in static methods on the table record (`Table/*.cs`). Use `$name`
  parameters only and never build SQL with string interpolation. No EF.
- `Database` is a static class. Unlike retsuko's shared static connections, it **opens a
  pooled `SqliteConnection` per operation** (`Database.Root()`, `Database.User(userId)`),
  because Microsoft.Data.Sqlite connections are not thread-safe. Use WAL mode and
  `foreign_keys=ON`, set in the connection-open helper.
- Encrypted columns are only read and written through `Crypto.Seal(userId, aad, obj)` and
  `Crypto.Open<T>(userId, aad, blob)`. Table records expose decrypted values; raw `enc`
  never leaves `Table/`.
- Controllers: `[Route("api/x")] public class XController: Controller`, with
  `[HttpGet("...")]` actions returning `IActionResult` via `Ok()`, `NotFound()` or
  `Forbid()`. Request records are nested in the controller and use `[Required]`.
  Authorization happens in the controller (owner check) before any data access.
- Errors go through `GlobalExceptionHandler`, which returns `{ error }`, plus
  `AddProblemDetails()`. Don't catch exceptions just to rethrow them.
- Cross-cutting events use the static `EventDispatcher`, as in retsuko. Background jobs use Coravel.
- Migrations: `migrations/{unixTs}_{Name}.cs`, a `static partial class Migrations`, applied
  in order and recorded in a `migration` table. User dbs migrate lazily when first opened.
  Each new migration is a `static Migration X => new(...)` property listed in the `Root` /
  `User` arrays (a field would race the arrays' initializer in another file).
- Config comes from environment variables (`Environment.GetEnvironmentVariable`) with
  `appsettings.json` for non-secrets. Top-level constants are `UPPER_SNAKE` `const`s.

### 11.3 TypeScript / React
- pnpm workspace, TypeScript strict (`noUnusedLocals`, `verbatimModuleSyntax`,
  `moduleResolution: bundler`), ESM (`"type": "module"`).
- Biome is the formatter and linter: single quotes in TS, double quotes in JSX, 2 spaces,
  organized imports. Run `pnpm fix` before committing, and `pnpm lint` must pass.
- Imports use the `#/` alias (`package.json` `"imports": { "#/*": "./src/*" }`) inside a
  package, and `workspace:*` between packages.
- Frontend layout (same as the upstream design repo):
  - `src/routes/`: file routes via `createFileRoute`, loader + `useSuspenseQuery`, component named `RouteComponent`
  - `src/components/<area>/`: components plus an `index.ts` barrel
  - `src/components/queries/*.query.ts`: `queryOptions` objects
  - `src/lib/api/*.ts`: fetch functions; `src/lib/dtos/*.ts`: response interfaces
- Components are named `export function`s, with props as `export interface XProps`. Use
  `cn()` for conditional classes, `Box` / `Box.Header` for panels, and Tailwind v4
  utilities. Mobile first, with `max-lg:` / `lg:` breakpoints as in `TraderList.tsx`.
- Doc comments use `/** ... */` on DTO fields whose meaning isn't obvious.
- Plugin: import pi types with `import type` only from `@earendil-works/pi-coding-agent`.
  No runtime dependencies beyond Node ≥ 22 (global `WebSocket`, `fetch`, `crypto`).
- Tests: `node --test` for the plugin and protocol, with one test per parser, crypto or
  queue rule. For C#, a small xunit project is added only when logic warrants it (crypto, queue ordering).
