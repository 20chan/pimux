using System.Text.Json;
using System.Text.RegularExpressions;

namespace Aggregator.Sockets;

// A widget version as its frame loads it: the stored HTML after the bridge script, under a policy that sandboxes it
// without `allow-same-origin`, so it runs in an origin of its own and reaches none of pimux's login, storage or API (a
// request it makes carries no cookie). The address is a sealed, expiring token: the frame needs no sign-in of its own.
// The bridge gives the widget `pi.state`, `pi.send`, `pi.presence` and `pi.git`, and runs the agent's `widget_run` code; the page
// relays all of it (`WidgetFrame.tsx`).
public static partial class WidgetFrame {
  static readonly TimeSpan TTL = TimeSpan.FromMinutes(10);

  record Token(string u, string w, int v, long e);

  public static string Url(string userId, string widgetId, int version) {
    var token = new Token(userId, widgetId, version, DateTimeOffset.UtcNow.Add(TTL).ToUnixTimeSeconds());
    return "/w/" + Crypto.Base64Url(Crypto.SealServer("widget-frame", JsonSerializer.SerializeToUtf8Bytes(token)));
  }

  public static (string userId, string widgetId, int version)? Open(string token) {
    try {
      var t = JsonSerializer.Deserialize<Token>(Crypto.OpenServer("widget-frame", Crypto.FromBase64Url(token)))!;
      return DateTimeOffset.UtcNow.ToUnixTimeSeconds() <= t.e ? (t.u, t.w, t.v) : null;
    } catch (Exception) {
      return null;
    }
  }

  // https resources and inline code (a widget is one file; libraries come from a CDN); nothing else, and no frames,
  // forms or navigation of the page. 'unsafe-eval': charting and templating libraries compile code at run time.
  public const string CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https:; "
    + "style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; "
    + "connect-src https:; worker-src blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; "
    + "frame-ancestors 'self'; sandbox allow-scripts allow-modals";

  // The bridge goes after a leading doctype (before it, the page would render in quirks mode), so it runs before any
  // of the widget's own scripts.
  public static string Page(string html) {
    var script = $"<script>{BRIDGE}</script>";
    var doctype = Doctype().Match(html);
    return doctype.Success ? html[..doctype.Length] + script + html[doctype.Length..] : script + html;
  }

  [GeneratedRegex(@"^(?:\s|<!--[\s\S]*?-->)*<!doctype\s+html\b[^>]*>", RegexOptions.IgnoreCase)]
  private static partial Regex Doctype();

  // Messages are {channel: "pimux-widget", kind, ...}. To the page: ready, change {id, ops}, send {id, json},
  // error {text}, height {px}, presence-set {json}, answer {id, ok, json | error}, git {id, op, args}. From the page
  // also: theme {vars, css, dark} (the user's colors and fonts as --pi-* variables). From the page: state {value,
  // revision}, changed {id, ok, revision | error}, sent {id, ok, error}, presence {people}, run {id, code}, git-result
  // {id, ok, data | error}.
  // A change is shown at once; the ops still unanswered are applied again on top of every state the page sends, so the
  // frame never shows its own change undone and redone (ops are idempotent, so a state that holds them is unchanged).
  const string BRIDGE = """
(() => {
  const channel = "pimux-widget";
  const post = (message) => { try { parent.postMessage({ channel, ...message }, "*"); } catch {} };
  // pimux's look as the default: --pi-* variables (the page sends the user's theme once loaded) on html, body and
  // controls, at zero specificity (:where) and before the widget's own styles, so any rule of the widget wins.
  const defaults = document.createElement("style");
  defaults.textContent = `:where(:root) { --pi-bg: #e7e2db; --pi-fg: #1f1d1a; --pi-muted: #837d73; --pi-red: #a93e41; --pi-green: #247424; --pi-yellow: #7f6109; --pi-blue: #3b6399; --pi-magenta: #654988; --pi-cyan: #306a69; --pi-font: ui-monospace, Menlo, Consolas, monospace; --pi-mono: var(--pi-font); --pi-line: color-mix(in srgb, var(--pi-muted) 35%, transparent); --pi-hover: color-mix(in srgb, var(--pi-fg) 5%, transparent); --pi-selected: color-mix(in srgb, var(--pi-fg) 9%, transparent); background: var(--pi-bg); color: var(--pi-fg); font: 13px/1.5 var(--pi-font) }
:where(body) { margin: 0; padding: 8px 12px }
:where(*) { scrollbar-color: var(--pi-muted) var(--pi-bg) }
:where(h1, h2, h3, h4) { font-size: 14px; font-weight: 700; margin: 10px 0 6px }
:where(h1) { font-size: 16px }
:where(a) { color: inherit; text-decoration-color: var(--pi-muted) }
:where(button, input, select, textarea) { font: inherit; color: inherit }
:where(button) { border: 1px solid var(--pi-fg); background: transparent; padding: 1px 8px; cursor: pointer }
:where(button:hover:not(:disabled)) { background: var(--pi-fg); color: var(--pi-bg) }
:where(button:disabled) { color: var(--pi-muted); border-color: var(--pi-muted); cursor: default }
:where(input:not([type=checkbox], [type=radio], [type=range], [type=color]), select, textarea) { border: 1px solid var(--pi-line); background: transparent; padding: 1px 6px; outline: none }
:where(input:focus, select:focus, textarea:focus) { border-color: var(--pi-muted) }
:where(input[type=checkbox], input[type=radio], input[type=range], progress) { accent-color: var(--pi-fg) }
:where(hr) { border: 0; border-top: 1px solid var(--pi-line) }
:where(code, pre, kbd, samp) { font-family: var(--pi-mono) }`;
  // Before the bridge's own script (no <head> may exist yet when it runs), so before every style of the widget.
  const theme = document.createElement("style");
  document.currentScript.before(theme, defaults);
  const text = (values) => values.map((v) => { try { return typeof v === "string" ? v : v instanceof Error ? String(v.stack || v) : JSON.stringify(v); } catch { return String(v); } }).join(" ").slice(0, 2000);
  const original = console.error;
  console.error = (...values) => { post({ kind: "error", text: text(values) }); original.apply(console, values); };
  addEventListener("error", (e) => post({ kind: "error", text: text([e.error || e.message]) }));
  addEventListener("unhandledrejection", (e) => post({ kind: "error", text: text([e.reason || "Unhandled promise rejection"]) }));
  addEventListener("securitypolicyviolation", (e) => post({ kind: "error", text: "Blocked by the widget's security policy: " + e.violatedDirective + " " + (e.blockedURI || "") }));

  const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const diff = (a, b, path, ops) => {
    if (isObject(a) && isObject(b)) {
      for (const k of Object.keys(a)) if (!(k in b) || b[k] === undefined) ops.push(["d", [...path, k]]);
      for (const k of Object.keys(b)) {
        if (b[k] === undefined) continue;
        if (!(k in a)) ops.push(["s", [...path, k], b[k]]);
        else if (!same(a[k], b[k])) diff(a[k], b[k], [...path, k], ops);
      }
    } else if (!same(a, b)) ops.push(["s", path, b]);
    return ops;
  };
  const apply = (state, ops) => {
    const next = JSON.parse(JSON.stringify(state));
    let root = next;
    for (const [kind, path, value] of ops) {
      if (path.length === 0) { if (kind === "s" && isObject(value)) root = JSON.parse(JSON.stringify(value)); continue; }
      let parent = root;
      for (const step of path.slice(0, -1)) parent = parent == null ? undefined : parent[step];
      if (parent == null || typeof parent !== "object") continue;
      const last = path[path.length - 1];
      if (kind === "s") parent[last] = JSON.parse(JSON.stringify(value));
      else if (Array.isArray(parent)) parent.splice(last, 1);
      else delete parent[last];
    }
    return root;
  };

  let base = {}, value = {}, loaded = false, count = 0;
  const flights = new Map();
  const watchers = new Set(), getters = [];
  // A confirmed change (revision set) stays applied until a state at least that new arrives: no undo-redo flicker.
  const pending = () => [...flights.values()].some((f) => f.revision === undefined);
  const show = () => {
    value = [...flights.values()].reduce((s, f) => apply(s, f.ops), base);
    const info = Object.freeze({ pending: pending() });
    for (const w of [...watchers]) { try { w(value, info); } catch (e) { console.error(e); } }
  };
  const nextId = () => ++count + "-" + Math.random().toString(36).slice(2);
  const state = Object.freeze({
    get value() { return value; },
    get: () => loaded ? Promise.resolve(value) : new Promise((resolve) => getters.push(resolve)),
    watch: (watcher) => { watchers.add(watcher); if (loaded) { try { watcher(value, Object.freeze({ pending: pending() })); } catch (e) { console.error(e); } } return () => watchers.delete(watcher); },
    change: async (change) => {
      if (!loaded) await state.get();
      const draft = JSON.parse(JSON.stringify(value));
      await change(draft);
      const ops = diff(value, draft, [], []);
      if (ops.length === 0) return;
      const id = nextId();
      const done = new Promise((resolve, reject) => flights.set(id, { ops, resolve, reject }));
      show();
      post({ kind: "change", id, ops });
      return done;
    },
  });
  let people = [], peopleKnown = false;
  const presenceWatchers = new Set();
  let presenceJson, presenceSent = 0, presenceTimer;
  const presence = Object.freeze({
    get people() { return people; },
    get me() { return people.find((p) => p.me); },
    watch: (watcher) => { presenceWatchers.add(watcher); if (peopleKnown) { try { watcher(people); } catch (e) { console.error(e); } } return () => presenceWatchers.delete(watcher); },
    set: (v) => {
      const json = JSON.stringify(v === undefined ? null : v);
      if (json.length > 4096) throw new Error("pi.presence.set: at most 4 KB of JSON");
      presenceJson = json;
      if (presenceTimer !== undefined) return;
      presenceTimer = setTimeout(() => { presenceTimer = undefined; presenceSent = Date.now(); post({ kind: "presence-set", json: presenceJson }); }, Math.max(0, presenceSent + 100 - Date.now()));
    },
  });
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const run = async (id, code) => {
    try {
      const v = await new AsyncFunction(code)();
      let json;
      try { json = v === undefined ? undefined : JSON.stringify(v); } catch (e) { throw new Error("The value is not JSON: " + (e && e.message)); }
      post({ kind: "answer", id, ok: true, json });
    } catch (e) {
      post({ kind: "answer", id, ok: false, error: String((e && e.stack) || e).slice(0, 2000) });
    }
  };
  const sends = new Map();
  const send = (data) => new Promise((resolve, reject) => {
    const json = JSON.stringify(data);
    if (json === undefined) return reject(new Error("pi.send: the value is not JSON"));
    if (json.length > 65536) return reject(new Error("pi.send: at most 64 KB of JSON"));
    const id = nextId();
    sends.set(id, { resolve, reject });
    post({ kind: "send", id, json });
  });
  // Read-only git in the session's folder (log, show, status), answered by the session's machine.
  const gits = new Map();
  const git = (op, args) => new Promise((resolve, reject) => {
    const id = nextId();
    gits.set(id, { resolve, reject });
    post({ kind: "git", id, op: String(op), args: args === undefined ? {} : args });
  });
  addEventListener("message", (event) => {
    if (event.source !== parent) return;
    const m = event.data;
    if (!m || m.channel !== channel) return;
    if (m.kind === "state" && isObject(m.value)) {
      base = m.value;
      for (const [id, f] of flights) if (f.revision !== undefined && f.revision <= m.revision) flights.delete(id);
      const first = !loaded;
      loaded = true;
      show();
      if (first) for (const resolve of getters.splice(0)) resolve(value);
    }
    if (m.kind === "changed" && flights.has(m.id)) {
      const flight = flights.get(m.id);
      if (m.ok && typeof m.revision === "number") flight.revision = m.revision; else flights.delete(m.id);
      show();
      if (m.ok) flight.resolve(); else flight.reject(new Error(String(m.error)));
    }
    if (m.kind === "theme" && m.vars && typeof m.vars === "object") {
      for (const [name, value] of Object.entries(m.vars)) {
        if (/^--pi-[a-z-]+$/.test(name) && typeof value === "string" && value.length < 500) document.documentElement.style.setProperty(name, value);
      }
      // The theme's own stylesheet (its @font-face and @import of web fonts), before everything else.
      if (typeof m.css === "string" && m.css.length < 200000) theme.textContent = m.css;
      document.documentElement.style.colorScheme = m.dark ? "dark" : "light";
    }
    if (m.kind === "presence" && Array.isArray(m.people)) {
      people = Object.freeze(m.people);
      peopleKnown = true;
      for (const w of [...presenceWatchers]) { try { w(people); } catch (e) { console.error(e); } }
    }
    if (m.kind === "run" && typeof m.id === "string" && typeof m.code === "string") run(m.id, m.code);
    if (m.kind === "git-result" && gits.has(m.id)) {
      const { resolve, reject } = gits.get(m.id);
      gits.delete(m.id);
      if (m.ok) resolve(m.data); else reject(new Error(String(m.error)));
    }
    if (m.kind === "sent" && sends.has(m.id)) {
      const { resolve, reject } = sends.get(m.id);
      sends.delete(m.id);
      if (m.ok) resolve(); else reject(new Error(String(m.error)));
    }
  });
  Object.defineProperty(globalThis, "pi", { value: Object.freeze({ state, send, presence, git }), enumerable: false });
  let height = 0;
  const measure = () => {
    const px = Math.ceil(document.documentElement.scrollHeight);
    if (px !== height) { height = px; post({ kind: "height", px }); }
  };
  addEventListener("load", () => { measure(); new ResizeObserver(measure).observe(document.documentElement); });
  post({ kind: "ready" });
})();
""";
}
