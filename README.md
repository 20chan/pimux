# pimux

<img src="docs/images/hero.png" alt="pimux: a session on a connected machine, with a 3D widget its agent wrote pinned beside it; a teammate is adjusting it, and the agent saves the finish the widget sent" width="100%">

One web app for every [pi](https://pi.dev) coding agent you and your team run, on any machine.
Watch sessions live, prompt them, start new ones and get notified when they finish, from a
desktop browser or your phone.

pi runs in a terminal, on whichever machine has the code. With a few machines and a few
terminals each, keeping track of what every agent is doing (and answering it) means walking
between screens. pimux puts them all in one place: a small pi extension on each machine
connects out to a server you host, and that server gives you and your teammates a
phone-friendly web app.

## Why pimux

pimux is written entirely by an LLM, with a human directing it and making the decisions on
architecture, design and features.

These days, building your own tool is cheap, and it fits your needs exactly, which makes it a
better choice than one made for everyone. pimux is one of those, built for my own needs: several
machines, accounts, staying in sync with the pi CLI, widgets and a design to my taste. There are
many great tools like it, but none covered everything I wanted, so I built my own. If it happens
to cover everything you want too, it may save you some time.

## What it does

- **All sessions in one place**: every pi on every connected machine, with its live state
  (working, idle, offline, or only on disk), host, directory and
  [pi-subagents](https://github.com/nicobailon/pi-subagents) children nested under their parent.
  A navigator groups them by machine; the full table has filters (host, status, title,
  directory, dates, duration, prompts) and search (⌘K from anywhere). Hide the ones you're done
  with.
- **Live transcripts**: messages, tool calls, images and markdown stream in as pi writes them.
  The prompt list beside it follows your place and jumps to any earlier prompt. Code the agent
  cites as a link (``[`fn()`](src/a.ts#L10)``) shows its path after it, as pi's terminal does; click
  the path to copy it. What extensions announce with `ctx.ui.notify` (a command's answer) shows in
  the transcript too.
- **Drive from the web**: send prompts, steer a running turn, queue follow-ups and edit or
  reorder them. Web and terminal share pi's own queue, so both stay in sync. Switch model or
  thinking level, compact, rename (the same name as pi's `/name`), and answer extension dialogs.
  The info tab lists the session's MCP servers like pi's `/mcp` (state, tools, errors), and reconnects,
  signs in or out, turns them on or off and changes their exposure; `/reload` (typed in the prompt, or the
  info tab's button) reloads that pi as its terminal's `/reload` does, so changes apply without going to the
  machine.
  The session's header shows its folder, git branch, model and thinking level (and **fast** while
  [`@pi-plugins/fast-mode`](https://www.npmjs.com/package/@pi-plugins/fast-mode) applies), and the
  line under the prompt what its extensions show in pi's footer (`ctx.ui.setStatus`, colors
  included). As in pi's editor, `@` completes the project's file paths and `/` its commands
  (extension commands, prompt templates, skills, and `/compact`, `/name`, `/model`, `/thinking` with
  their values), ranked as [fzf](https://github.com/junegunn/fzf) ranks them; paste or drop images
  and files into the prompt.
- **Questions with options**: when a choice is yours, the agent asks (its `ask_user` tool) with options to
  pick from, and waits. Pick one or several, type your own answer (`@` completes files there too) or
  skip it. Several questions come one at a time and go back together. A terminal pi shows them in
  its terminal as well: whichever side answers first counts.
- **Headless sessions**: with the optional host daemon, start new sessions and stop them with no
  terminal open. Opening or prompting a closed session starts pi on it again in the background,
  and pi left idle stops by itself. See [Idle sessions](#idle-sessions).
- **Widgets**: the agent writes small HTML apps (a chart, a form, a checklist, a preview) that
  show in the web app, inline in the transcript or pinned as a tab, with state shared live between
  you, your teammates and the agent, and who has them open. See [Widgets](#widgets).
- **Agents on other machines**: an agent can start or prompt a pi on another of your machines
  ("run the tests on the build server") and read its reply. Those sessions nest under the one
  that started them. See [Agents on other machines](#agents-on-other-machines).
- **Files and images**: attach images to prompts, see every image a session produced, and fetch
  files from the machine.
- **Notifications**: install it as an app (PWA) and get push notifications when an agent
  finishes, needs input or fails.
- **Teams**: share a machine with teammates to watch, or to watch and prompt. Prompts from others
  land in the owner's audit log.
- **Accounts**: username and password and/or OAuth (OIDC) login, admin and member roles, and an
  admin page for members and retention.
- **Private by default**: transcripts are encrypted at rest with a key per user, kept forever
  unless an admin sets a retention period.

## Preview

### Sessions

<table>
  <tr><th>Desktop</th><th>Mobile</th></tr>
  <tr>
    <td><img src="docs/images/sessions-desktop.png" alt="Session list on desktop" width="600"></td>
    <td><img src="docs/images/sessions-mobile.png" alt="Session list on a phone" width="170"></td>
  </tr>
</table>

### Session

The agent's code references with their paths (click one to copy it), **fast** in the header and
the `/fast` notice at the end of the transcript.

<table>
  <tr><th>Desktop</th><th>Mobile</th></tr>
  <tr>
    <td><img src="docs/images/session-desktop.png" alt="A session on desktop" width="600"></td>
    <td><img src="docs/images/session-mobile.png" alt="A session on a phone" width="170"></td>
  </tr>
</table>

### Widgets

A 3D preview the agent wrote for picking the new card's finish (three.js from a CDN), pinned in a
widened pane beside its session, drawn in pimux's theme like the rest of the app: drag the sliders
or pick a preset and everyone with it open sees the same card, "here" lists who has it open and
"bob adjusting" what he is dragging, and **Use this finish** sends the settings to the agent. On the
phone it is open on a page of its own, in one pane.

<table>
  <tr><th>Desktop</th><th>Mobile</th></tr>
  <tr>
    <td><img src="docs/images/widgets-desktop.png" alt="A 3D card widget with finish sliders, pinned beside a session on desktop" width="600"></td>
    <td><img src="docs/images/widgets-mobile.png" alt="The 3D card widget on a page of its own on a phone" width="170"></td>
  </tr>
</table>

### Agents on other machines

The session the rollout's agent started on the build server, nested under it, with the message
it got.

<img src="docs/images/agents-desktop.png" alt="A session another agent started on another machine" width="600">

### Machines

<img src="docs/images/hosts-desktop.png" alt="Connected machines on desktop" width="600">

## How it works

```
 machine A: pi (terminal) + extension ──────┐
 machine B: pi-agg host daemon → pi, pi, …──┤  outbound WebSocket, host token
                                             ▼
                                  pimux server (.NET, SQLite, encrypted)
                                             ▲
              browser / phone (PWA) ─────────┘  HTTPS + live updates, login cookie
```

- The **extension** (`packages/plugin`) loads into every pi on a machine. It connects *out* to
  the server, so machines need no open ports and can sit behind NAT. It mirrors each session's
  transcript to the server and carries prompts and commands back into pi.
- A machine is **paired** once: `/pimux login <server url>` in pi asks for a one-time code from the
  web's machines page and stores a long-lived host token in `~/.pi/agent/aggregator.json`.
- The **server** (`src/Aggregator.Api`) keeps one SQLite database per user. Transcripts and
  files are encrypted (AES-GCM) with that user's key, which is wrapped by `AGG_MASTER_KEY`.
- The **web app** (`packages/frontend`) reads over REST and receives live updates over
  server-sent events.
- The **host daemon** (`pi-agg host`) is optional: a background process on a machine that
  starts and stops headless pi sessions when asked from the web, and copies the sessions that
  are only on its disk to the server, so they stay readable while the machine is off.

The agent, your code and your model keys stay on your machines. Only the session transcripts,
and the files you fetch, go to the server.

## Quick start

You need a server with Docker and a domain with TLS, plus pi ≥ 1.4 and Node ≥ 22 on each
machine that runs agents.

**1. Run the server**

```sh
git clone https://github.com/20chan/pimux && cd pimux
cp .env.example .env
# in .env: AGG_MASTER_KEY=$(openssl rand -base64 32), and AUTH_PASSWORD for the admin account
docker compose up -d --build
```

It listens on `127.0.0.1:5400`. Put your TLS proxy in front, e.g. Caddy:

```
pimux.example.com {
  reverse_proxy 127.0.0.1:5400
}
```

Open `https://pimux.example.com` and log in as `admin` (from `AUTH_USERNAME`). Back up
`AGG_MASTER_KEY`: without it, no stored transcript can be read.

**2. Connect a machine**

```sh
git clone https://github.com/20chan/pimux ~/pimux && cd ~/pimux
pnpm install && pnpm --filter pimux build
pi install ~/pimux/packages/plugin
```

In pi, run `/pimux login https://pimux.example.com` and enter the code from the web's **machines →
connect a machine**. Every pi you start on that machine now shows up in the web app.

**3. Optional**

- Run the [host daemon](#headless-sessions-host-daemon) to start sessions from the web.
- On your phone, open the site, add it to the home screen, and turn on notifications in
  settings.
- Add teammates on **settings → admin**, or turn on OAuth login (below).

## Login and accounts

Turn on one or both methods; the login page shows what is enabled.

- **Username and password** (`ENABLE_AUTH_PASSWORD=1`). `AUTH_USERNAME` and `AUTH_PASSWORD`
  give the admin account, created or updated at every start (its password changes only there).
  There is no sign-up: admins add members (username and a first password) and reset passwords
  on the admin page, and users change their own password in settings. From the server's shell:

  ```sh
  docker compose exec backend dotnet Aggregator.Api.dll user set-password alice
  ```

- **OAuth / OIDC** (`ENABLE_AUTH_OAUTH=1`) with `AUTH_AUTHORITY` (the issuer URL),
  `OAUTH_CLIENT_ID` and `OAUTH_CLIENT_SECRET`: a confidential client at your provider with
  redirect URI `https://<your host>/api/auth/callback`. When OAuth is the only method, the app
  goes straight to the provider. With `OAUTH_ROLE_CLAIM` (e.g. `roles` or `groups`), the role
  is read from that claim at every login: `admin` in it makes an admin, anything else a member.

**Roles.** Users are `admin` or `member`. Admins get **settings → admin**: the member list
(role, set password, disable or enable), adding password members, and the server-wide transcript
retention. The admin is the `AUTH_USERNAME` account, whoever `OAUTH_ROLE_CLAIM` says, or whoever
an admin promotes; with no admin at all, the next user to log in becomes one. Disabling keeps
the account's data but logs them out, cuts their live views and disconnects their machines.

**Sharing.** On the machines page, share a machine with a teammate by email (OAuth) or username
(password), to watch only or to watch and prompt.

## Connecting machines

The extension adds one command to pi:

| Command | |
|---|---|
| `/pimux login [url]` | pair this machine (asks for the one-time code) |
| `/pimux status` | which server, and whether it is connected |
| `/pimux dequeue` | move the queued follow-ups back into the editor |
| `/pimux attach` | take over a session the host daemon is running; pi does this by itself at startup |
| `/pimux logout` | forget the host token (also revoke the machine on the machines page) |

The status bar shows `pimux ●` while connected and `pimux ○` while the server is unreachable.
Pairing is per machine: every pi started there afterwards connects by itself.

Revoking a machine on the machines page disconnects it and hides it with its sessions. Pairing it
again (`/pimux login`, same machine name) brings both back instead of adding a second machine,
and every pi already running there picks up the new login by itself. The same goes for moving
the server to a new address: log in once to the new one.

### Headless sessions (host daemon)

To start and stop sessions from the web (and answer extension dialogs there), keep the host
daemon running on the machine. It uses the token from `/pimux login`, so pair first.

```sh
pnpm --filter pimux host                 # from the repo clone
pnpm --filter pimux host -- --model x/y  # anything after -- goes to every pi it starts
```

**One pi per session.** A session runs in one pi process at a time, so the web and the terminal
never write different continuations into the same session file:

- Prompting a closed session from the web starts pi on it in the background.
- Opening that session in a terminal (`pi --resume`) takes it over by itself: right away if the
  background pi is idle, otherwise when its current run ends (stop it on the web to take over
  sooner). Until then the terminal shows a notice and holds your input.
- Closing the terminal closes the session; the next web prompt starts it in the background again.
- Two terminals on one session are not coordinated yet: open it in one terminal at a time.

**Sessions on disk.** A session pi ran without pimux (before the plugin, or while the server was
unreachable) exists only on the machine. The daemon copies those to the server a minute after it
connects and every 5 minutes after, and catches up ones that grew since. It skips hidden sessions,
running ones (mirrored live already) and ones older than the retention period. `PI_AGG_SYNC=0`
turns this off for the machine; `PI_AGG_SYNC_EVERY` sets the interval in seconds.

**Packages.** With the daemon running, a machine's **packages** tab (machines page) shows its pi
version (update it with `pi update self`) and the pi packages in its settings, each with its
installed version and an update when a newer one is out. It installs, removes, updates and turns
them on or off through the pi CLI.

The daemon starts the first `pi` on `PATH` outside `node_modules`; set `PI_AGG_PI_BIN` to choose
another.

As a systemd user service (`~/.config/systemd/user/pi-agg.service`):

```ini
[Unit]
Description=pimux host daemon

[Service]
WorkingDirectory=%h/pimux
ExecStart=/usr/bin/env pnpm --filter pimux host
Restart=on-failure
# pi, node and pnpm must be on PATH, or set PI_AGG_PI_BIN=/path/to/pi
Environment=PATH=%h/.pi/agent/bin:%h/.local/bin:/usr/local/bin:/usr/bin

[Install]
WantedBy=default.target
```

`systemctl --user enable --now pi-agg`.

Sessions the daemon started keep running when it stops or restarts (an update, a crash): each pi
runs under a small keeper process that holds it, in a systemd scope of its own (`pimux-pi-*`), and
the next daemon takes them back, with any dialog still open. Stop a session from the web; stopping
the daemon alone doesn't. Without systemd (or with `PI_AGG_SCOPE=0`) keepers are only detached
from the daemon, which survives a daemon restarted by hand but not a service manager that kills
the daemon's whole process group.

#### Idle sessions

Opening a closed session in the web app starts its pi after 2 seconds ("starting pi…" in the
header), so its commands and footer are there before you send anything; until then it shows the
command list and branch it last had. Starting pi writes nothing to the session, so its "last
active" time stays.

pi that the daemon runs stop once idle, and start again on the next prompt or opening. Under
**settings → idle sessions**, per account (0 turns a limit off):

| Setting | Default | |
|---|---|---|
| opened, nothing sent | 5 min | a pi only started by opening its page |
| after it last worked | 30 min | counted from its last run, or from when its page was closed |
| idle ones per machine | 6 | past that, the least recently used stop first |

A pi is never stopped while it works, has a queue or an open dialog, has a subagent still
working, or has its page open somewhere. Terminal pi are never touched. Each stop is in the
machine's audit log.

## Widgets

A widget is an HTML file the agent writes with its normal tools; the plugin uploads every change.

- **Where:** `<project>/.pi/widgets/<name>/widget.html` (that project's sessions) or
  `~/.pi/agent/widgets/<name>/widget.html` (every session on the machine), with an optional
  `widget.json` (`{ "title", "description" }`). One file, at most 2 MiB; libraries may load from
  https CDNs.
- **Showing:** `widget_show({ name, pin? })` puts it inline under the call in the transcript;
  `pin` also adds it as a tab beside the session. Every session's **widgets** tab lists its
  machine's global widgets and its project's. Each save is a version; step through them on the
  widget's bar.
- **Shared state:** `pi.state` in the widget's script is one JSON object on the server, live for
  everyone who has it open (changes by others show at once; `watch(state, { pending })` says
  whether this frame's own change is saved yet). The agent reads and changes it with
  `widget_state` and `widget_set_state`.
- **Who has it open:** `pi.presence` lists the people with it open now, each with a live value
  their frame set (what they are editing, say); the widget's bar shows "2 open". The agent sees
  them with `widget_frames`, and `widget_run` runs code in one person's frame (what do they see,
  click this for them).
- **Talking to the agent:** `pi.send(value)` sends a prompt from the person who clicked, shown in
  the transcript as a card with the widget, its version and the value.
- **Errors:** what a widget hits in someone's browser (console errors, uncaught errors, blocked
  resources) reaches the session's agent by itself; `widget_errors` lists them for the newest
  version.
- **Versions:** each save is a version, kept on the server; `widget_read` gives the agent any
  version's HTML. Deleting a widget's folder hides it; writing the folder again brings it back.
- **Where else:** pinned widgets stay loaded while other tabs show; machines → widgets lists every
  widget of a machine. **Settings → widgets** turns a machine's global and built-in widgets off for
  all its sessions.
- **Built in:** the plugin brings widgets of its own, listed in every session: **Git** (the project's
  history, each commit's diff, and the uncommitted changes). Widgets read the project's git with
  `pi.git` (read-only: log, show, status), run on the session's machine for people who can prompt it.
- **Looks like pimux:** a widget gets the user's theme (colors, fonts, dark mode) as `--pi-*` CSS
  variables, already applied to its page, and the agent's guide asks for widgets that use them, with
  no box of their own. Pinned and full-page widgets fill their space edge to edge.
- **Wide widgets:** drag the pane beside a session wider (up to about two thirds of the window), or
  open a widget on a page of its own with ⤢ on its bar (`/s/<host>/<session>/w/<widget>`), as wide
  as the window, with `pi.send` still going to its session.
- **Isolation:** each widget runs in a sandboxed frame with an origin of its own: it can't read the
  login, call pimux's API, or touch the page or the machine. Reading a widget follows the machine's
  read access; changing its state or sending needs drive access.

The plugin ships a guide for the agent, the `pimux-widgets` skill, which pi offers whenever the
plugin is loaded. Widgets stay on the server (encrypted like transcripts), so they work while the
machine is off; the agent's tools need the machine's pi connected.

## Agents on other machines

An agent can hand work to a pi on another of your machines: `pimux_hosts` lists them with their
recent sessions, `pimux_send` starts a session in a folder there (or prompts an existing one) and
waits for its reply, and `pimux_wait` picks up a reply that took longer. The other pi runs on its
own machine with its own tools, so "run the tests on the Windows box" works from anywhere. A
session an agent started nests under the session that started it, folded, in the session lists.

The other agent reads the prompt under a sender block naming the session it came from, and the
web app shows it as a card ("from the agent of …"). Each message lets it reply once with
`pimux_send` (replies don't wait); `pimux_stop` stops a run, and Esc stops waiting.

Agents are blocked on every machine until you allow them under machines (`agents blocked` →
`agents allowed`), since an agent that can prompt a machine can run commands on it. A session can
also take agents' messages only as replies to its own (info tab → agents). Only your own machines
can be reached, and every remote start, prompt, reply and stop is in the machine's audit log with
the machine it came from.

## Hosting

`docker compose` runs two services:

- `web` (`packages/frontend/Dockerfile`): the built web app on Caddy. It forwards `/api` and `/ws`
  to `backend`, so browsers see one origin. It is the only published port: `127.0.0.1:5400`.
- `backend` (`src/Aggregator.Api/Dockerfile`): the API, not reachable from outside.

Both services have health checks: `docker compose ps` shows `(healthy)`, and `web` starts once
`backend` is healthy. `backend` checks `GET /api/health`, which needs no login and answers `ok`
when the server is up and its database opens; use the same URL for an outside uptime monitor
(`https://pimux.example.com/api/health`). `web` checks that it serves the app. Details:
`docker inspect --format '{{json .State.Health}}' $(docker compose ps -q backend)`.

Everything persistent (SQLite databases, encrypted files, login cookie keys) is in the `data`
volume. Back it up together with `AGG_MASTER_KEY`; neither is useful without the other.
`X-Forwarded-*` headers from your TLS proxy pass through `web` to `backend`, which trusts the
compose network (`AGG_SUBNET`, default `10.240.88.0/24`). If the proxy rewrites hosts, set
`BASE_URL`.

Without Docker: `pnpm -r build` writes the web app into `src/Aggregator.Api/wwwroot`, then
`dotnet publish src/Aggregator.Api -c Release`. Set `AGG_TRUSTED_PROXIES` if the proxy isn't
on loopback.

### Configuration

| Variable | Default | |
|---|---|---|
| `AGG_MASTER_KEY` | required | 32 bytes base64; wraps every user's data key |
| `AGG_DB_DIR` | `../../db` | `root.db`, `users/*.db`, `artifacts/` |
| `ENABLE_AUTH_PASSWORD` | | `1` turns on username and password login |
| `AUTH_USERNAME`, `AUTH_PASSWORD` | | admin account, synced at every start (needs `ENABLE_AUTH_PASSWORD`) |
| `ENABLE_AUTH_OAUTH` | | `1` turns on OAuth (OIDC) login; needs the three below |
| `AUTH_AUTHORITY` | | OIDC issuer URL |
| `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET` | | OAuth client |
| `OAUTH_ROLE_CLAIM` | | claim that sets the role at login (`admin` in it = admin); unset: roles are set on the admin page |
| `BASE_URL` | from the request | public origin, e.g. `https://pimux.example.com` (no path): the OIDC redirect URI and the URL in the pairing instructions |
| `AGG_THEME_DIR` | `./theme` | compose only: directory with `custom.css`, mounted into `web` |
| `AGG_TRUSTED_PROXIES` | | comma-separated CIDRs whose `X-Forwarded-*` headers are trusted (loopback always is) |
| `AGG_DEV_LOGIN` | | `1` enables `/api/auth/dev-login` (Development only) |
| `AGG_VAPID_SUBJECT` | `mailto:admin@localhost` | contact for Web Push services; set a real `mailto:` |

### Theme (fonts, colors)

The web container serves `./theme/custom.css` (gitignored), loaded after the app's own styles:

```sh
cp theme/custom.css.example theme/custom.css   # then edit: @import a web font, set --font-main (--font-mono for code), colors
```

Changes apply on reload, with no rebuild. Point `AGG_THEME_DIR` at another directory to keep the
theme outside the repo. Without Docker, put the file at
`src/Aggregator.Api/wwwroot/theme/custom.css`.

## Development

Requirements: `mise install` (dotnet 10, node 26, pnpm 12).

```sh
pnpm install

# server on :5400
cd src/Aggregator.Api
export AGG_MASTER_KEY=$(openssl rand -base64 32)
export AGG_DEV_LOGIN=1                    # or ENABLE_AUTH_PASSWORD=1 AUTH_USERNAME=admin AUTH_PASSWORD=...
dotnet run

# web on :3400 (proxies /api and /ws to :5400)
cd packages/frontend && pnpm dev
```

Tests:

```sh
dotnet test --solution Aggregator.slnx
pnpm -r test
dotnet build Aggregator.slnx && node packages/plugin/test/e2e/run.ts   # real pi + fake LLM
AGG_E2E_DIST=1 node packages/plugin/test/e2e/run.ts                     # same, against the bundle
```

Layout: `src/Aggregator.Api` (server), `packages/plugin` (pi extension and host daemon),
`packages/frontend` (web app), `packages/protocol` (messages between them),
`packages/design` (UI components). Architecture, decisions and code style are in
[PLAN.md](PLAN.md).
