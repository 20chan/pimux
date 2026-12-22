using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// Agent to agent: a pi's tools (pimux_hosts, pimux_send, pimux_wait, pimux_stop) start, message and stop sessions on
// its owner's machines, and wait for their replies. Only the owner's own hosts. A session may be messaged (and
// stopped) when its machine has "agents" on (machines page) and its inbox is open; each message also lets the session
// that got it send one reply back to the sender, whatever those switches say. A host token alone must not be a way
// into every machine of its owner, hence the switches.
public static class AgentCalls {
  public const int WAIT_MAX_S = 600;
  const int REPLY_MAX = 30_000;
  const int SESSIONS_LISTED = 10;
  const int TEXT_MAX = 64 * 1024;

  // owner/receiver/sender → replies the receiver may still send the sender.
  // shortcut: in memory, so a server restart forgets open replies; persist them if replies hours later matter.
  static readonly ConcurrentDictionary<string, int> grants = new();

  // owner/requestId (the calling tool call's id) → its delivery, so a retried call doesn't message twice.
  static readonly ConcurrentDictionary<string, (DateTime at, Lazy<Task<Delivered>> delivery)> deliveries = new();

  // owner/session → the session its agent is waiting on (pimux_send, pimux_wait).
  static readonly ConcurrentDictionary<string, string> waiting = new();

  public record Delivered(Host host, Session session, long after, bool reply);

  public static async Task<JsonNode?> Handle(HostConnection connection, string method, JsonElement args) {
    var userId = connection.userId;
    switch (method) {
      case "agent.hosts": {
        var allowed = await Host.AgentHosts(userId);
        var hosts = (await Host.ListVisible(userId)).Where(h => h.level == Access.OWNER).Select(h => h.host).ToArray();
        var inboxes = await Session.Inboxes(userId);
        var sessions = (await Session.List(userId, hosts.Where(h => allowed.Contains(h.id)).Select(h => h.id).ToArray()))
          .Where(s => s.parentSessionId == null)
          .ToLookup(s => s.hostId);
        return new JsonObject {
          ["you"] = connection.host.name,
          ["hosts"] = new JsonArray(hosts.Select(h => (JsonNode)new JsonObject {
            ["name"] = h.name,
            ["online"] = HostHub.IsOnline(h.id),
            ["daemon"] = HostHub.Daemon(h.id) != null,
            ["agents"] = allowed.Contains(h.id),
            ["sessions"] = new JsonArray(sessions[h.id].OrderByDescending(s => s.updatedAt).Take(SESSIONS_LISTED)
              .Select(s => (JsonNode)Describe(userId, s, inboxes.GetValueOrDefault(s.id) ?? Session.INBOX_OPEN)).ToArray()),
          }).ToArray()),
        };
      }
      case "agent.start":
      case "agent.prompt": {
        var from = await Caller(connection, Str(args, "from"));
        var delivered = await Once(userId, Str(args, "requestId"), () => method == "agent.start"
          ? Start(connection, from, args)
          : Message(connection, from, args));
        // A session waiting on the caller runs on only once the caller's run ends: waiting for it would hold both.
        var waitsOnUs = from != null && waiting.TryGetValue($"{userId}/{delivered.session.id}", out var on) && on == from;
        var seconds = delivered.reply || waitsOnUs ? 0 : Seconds(args);
        return seconds > 0
          ? await WaitAs(userId, from, delivered.session, delivered.after, seconds)
          : new JsonObject {
            ["session"] = delivered.session.id,
            ["host"] = delivered.host.name,
            ["status"] = delivered.reply ? "replied"
              : waitsOnUs ? "sent; it is waiting for your run to end, and reads this after"
              : "sent",
            ["after"] = delivered.after,
          };
      }
      case "agent.wait": {
        var (host, session) = await Find(userId, args);
        await MayMessage(userId, host, session);
        var after = args.TryGetProperty("after", out var a) && a.TryGetInt64(out var seq) ? seq : 0;
        return await WaitAs(userId, await Caller(connection, Str(args, "from")), session, after, Seconds(args));
      }
      case "agent.stop": {
        var (host, session) = await Find(userId, args);
        await MayMessage(userId, host, session);
        var live = HostHub.Get(userId, session.id) ?? throw new HttpError(409, "that session isn't running");
        await Audit.Add(userId, host.id, session.id, $"agent.stop by {connection.host.name}");
        await live.connection.Request(new JsonObject { ["type"] = "abort", ["sessionId"] = session.id });
        return new JsonObject { ["session"] = session.id, ["status"] = "stopped" };
      }
      default:
        throw new HttpError(400, $"unknown call {method}");
    }
  }

  // The same request id delivers once; a retry (the plugin lost the answer) gets the first delivery.
  public static async Task<Delivered> Once(string userId, string? requestId, Func<Task<Delivered>> deliver) {
    if (requestId == null) {
      return await deliver();
    }
    var cutoff = DateTime.UtcNow.AddHours(-1);
    foreach (var (key, (at, _)) in deliveries) {
      if (at < cutoff) {
        deliveries.TryRemove(key, out _);
      }
    }
    var entry = deliveries.GetOrAdd($"{userId}/{requestId}", _ => (DateTime.UtcNow, new(deliver)));
    try {
      return await entry.delivery.Value;
    } catch {
      // A failed delivery may be tried again.
      deliveries.TryRemove(new($"{userId}/{requestId}", entry));
      throw;
    }
  }

  static async Task<Delivered> Start(HostConnection connection, string? from, JsonElement args) {
    var userId = connection.userId;
    var host = await FindHost(userId, args);
    if (!(await Host.AgentHosts(userId)).Contains(host.id)) {
      throw new HttpError(403, $"agents are blocked on {host.name}: its owner allows them under machines in the web app");
    }
    var cwd = Str(args, "cwd") ?? throw new HttpError(400, "cwd is required: a folder on that machine");
    var daemon = HostHub.Daemon(host.id) ?? throw new HttpError(409, $"{host.name} has no host daemon to start pi");
    await Audit.Add(userId, host.id, null, $"agent.spawn by {connection.host.name}");
    var started = await daemon.Request(new JsonObject { ["type"] = "spawn", ["cwd"] = cwd, ["force"] = false },
      TimeSpan.FromSeconds(90));
    var sessionId = started.GetProperty("sessionId").GetString()!;
    // spawn answers once pi is up; its plugin connects separately, right after.
    for (var i = 0; i < 120 && HostHub.Get(userId, sessionId) == null; i++) {
      await Task.Delay(250);
    }
    // Once its row exists (its pi connected): it nests under the session that asked for it.
    if (from != null && from != sessionId) {
      await Session.SetInvokedBy(userId, sessionId, from);
    }
    HostSocket.PublishHost(host.id, "session", sessionId);
    return await Deliver(connection, from, host, await Require(userId, host, sessionId), args, reply: false);
  }

  static async Task<Delivered> Message(HostConnection connection, string? from, JsonElement args) {
    var userId = connection.userId;
    var (host, session) = await Find(userId, args);
    if (connection.sessionIds.ContainsKey(session.id)) {
      throw new HttpError(400, "that is this session itself");
    }
    try {
      await MayMessage(userId, host, session);
      return await Deliver(connection, from, host, session, args, reply: false);
    } catch (HttpError refused) when (refused.status == 403) {
      // Not allowed to message it: maybe a reply to a message it sent this session.
      if (from == null || !Spend(userId, session.id, from)) {
        throw;
      }
      if (HostHub.Get(userId, session.id) == null) {
        Grant(userId, from, session.id, 1);
        throw new HttpError(409, "a reply goes only to a running session, and that one isn't running");
      }
      return await Deliver(connection, from, host, session, args, reply: true);
    }
  }

  // The prompt, under a sender block naming the session it comes from (starting pi on an offline session first).
  static async Task<Delivered> Deliver(HostConnection connection, string? from, Host host, Session session,
      JsonElement args, bool reply) {
    var userId = connection.userId;
    var text = Str(args, "text") is { Length: > 0 and <= TEXT_MAX } t ? t : throw new HttpError(400, "text is 1 to 64 KB");
    var deliverAs = Str(args, "deliverAs") ?? "followUp";
    if (deliverAs is not ("steer" or "followUp")) {
      throw new HttpError(400, "deliverAs is steer or followUp");
    }
    var live = reply ? HostHub.Get(userId, session.id)! : await Revive.Live(host, session, userId, false);
    if (live.readOnly) {
      throw new HttpError(409, "subagent sessions are read-only");
    }
    var sender = from == null ? null : await Session.Get(userId, from);
    var after = await Entry.LastSeq(userId, session.id);
    await Audit.Add(userId, host.id, session.id, $"agent.{(reply ? "reply" : "prompt")} by {connection.host.name}");
    await live.connection.Request(new JsonObject {
      ["type"] = "prompt",
      ["sessionId"] = session.id,
      ["content"] = new JsonArray(new JsonObject {
        ["type"] = "text",
        ["text"] = SenderBlock(connection.host.name, sender, reply, text),
      }),
      ["deliverAs"] = deliverAs,
    });
    // Each message (not a reply) lets the receiver answer the sender once.
    if (!reply && from != null) {
      Grant(userId, session.id, from, 1);
    }
    return new(host, session, after, reply);
  }

  /** The prompt as the receiving agent reads it: who sent it, and that it is an agent's words, not the user's. */
  public static string SenderBlock(string hostName, Session? sender, bool reply, string text) {
    static string Attr(string? v) => (v ?? "").Replace("&", "&amp;").Replace("\"", "&quot;").Replace("<", "&lt;").Replace(">", "&gt;").Replace("\n", " ");
    // A title cut inside a sender block (from a plugin before it titled those) says nothing: leave it out.
    var title = sender?.name ?? (sender?.title is { } t && !t.StartsWith("<agent-message") ? t : null);
    return $"<agent-message from-host=\"{Attr(hostName)}\" from-session=\"{Attr(sender?.id)}\""
      + (title == null ? "" : $" from-title=\"{Attr(title.Length > 80 ? title[..80] : title)}\"")
      + (reply ? " reply=\"true\"" : "") + ">\n"
      + text + "\n</agent-message>";
  }

  static void Grant(string userId, string receiver, string sender, int count) =>
    grants.AddOrUpdate($"{userId}/{receiver}/{sender}", count, (_, n) => Math.Min(n + count, 20));

  // The receiver's reply to the sender takes one of the replies the sender's messages gave it.
  static bool Spend(string userId, string sender, string receiver) {
    // Same key as Grant(userId, receiver, sender).
    var key = $"{userId}/{receiver}/{sender}";
    while (grants.TryGetValue(key, out var n) && n > 0) {
      if (grants.TryUpdate(key, n - 1, n)) {
        return true;
      }
    }
    return false;
  }

  // Messaging (and waiting on, and stopping) a session: its machine allows agents, and its inbox is open.
  static async Task MayMessage(string userId, Host host, Session session) {
    if (!(await Host.AgentHosts(userId)).Contains(host.id)) {
      throw new HttpError(403, $"agents are blocked on {host.name}: its owner allows them under machines in the web app (a reply to a message from that session goes through anyway)");
    }
    if (await Session.Inbox(userId, session.id) == Session.INBOX_REPLIES) {
      throw new HttpError(403, "that session takes agents' messages only as replies to its own");
    }
  }

  // Wait, noting that `from` waits on the session meanwhile.
  static async Task<JsonNode> WaitAs(string userId, string? from, Session session, long after, int seconds) {
    if (from == null) {
      return await Wait(userId, session, after, seconds);
    }
    var key = $"{userId}/{from}";
    waiting[key] = session.id;
    try {
      return await Wait(userId, session, after, seconds);
    } finally {
      waiting.TryRemove(new(key, session.id));
    }
  }

  // Until the session has replied after `after` and has nothing left to do, or a dialog waits, or time is up.
  static async Task<JsonNode> Wait(string userId, Session session, long after, int seconds) {
    var until = DateTime.UtcNow.AddSeconds(seconds);
    string status;
    while (true) {
      var live = HostHub.Get(userId, session.id);
      var reply = await LastReply(userId, session.id, after);
      if (live == null) {
        status = "offline";
        break;
      }
      var s = live.state;
      if (s.waitingUi != null) {
        status = $"waiting for a dialog in the web app: {s.waitingUi.title ?? s.waitingUi.kind}";
        break;
      }
      if (reply != null && !s.busy && !s.pending && (s.queue?.Length ?? 0) == 0) {
        status = "done";
        break;
      }
      if (DateTime.UtcNow >= until) {
        status = "running";
        break;
      }
      await Task.Delay(500);
    }
    var last = await LastReply(userId, session.id, after);
    return new JsonObject {
      ["session"] = session.id,
      ["status"] = status,
      ["after"] = after,
      ["reply"] = last,
    };
  }

  // The text of the newest assistant message after `after` (its error when it has no text), clipped.
  static async Task<string?> LastReply(string userId, string sessionId, long after) {
    var entries = await Entry.List(userId, sessionId, after, null, 1, false, "assistant");
    if (entries.Length == 0) {
      return null;
    }
    using var doc = JsonDocument.Parse(entries[0].json);
    var message = doc.RootElement.GetProperty("message");
    var text = message.TryGetProperty("content", out var content) && content.ValueKind == JsonValueKind.Array
      ? string.Join("\n", content.EnumerateArray()
        .Where(b => b.TryGetProperty("type", out var type) && type.GetString() == "text")
        .Select(b => b.GetProperty("text").GetString()))
      : "";
    if (text.Trim().Length == 0 && message.TryGetProperty("errorMessage", out var error)) {
      text = $"(error) {error.GetString()}";
    }
    return text.Length > REPLY_MAX ? text[..REPLY_MAX] + "\n… (clipped; the whole reply is in the session on the web)" : text;
  }

  static JsonObject Describe(string userId, Session s, string inbox) {
    var live = HostHub.Get(userId, s.id);
    return new JsonObject {
      ["session"] = s.id,
      ["title"] = s.name ?? s.title,
      ["cwd"] = s.cwd,
      ["status"] = live == null ? "offline" : live.state.busy ? "busy" : "idle",
      ["inbox"] = inbox,
      ["updatedAt"] = s.updatedAt,
    };
  }

  // A host of the caller's owner, by name or id.
  static async Task<Host> FindHost(string userId, JsonElement args) {
    var wanted = Str(args, "host") ?? throw new HttpError(400, "host is required (pimux_hosts lists them)");
    var matches = (await Host.ListVisible(userId))
      .Where(h => h.level == Access.OWNER
        && (h.host.id == wanted || string.Equals(h.host.name, wanted, StringComparison.OrdinalIgnoreCase)))
      .Select(h => h.host)
      .ToArray();
    return matches.Length > 0 ? matches[0] : throw new HttpError(404, $"no machine {wanted} of yours (pimux_hosts lists them)");
  }

  static async Task<(Host host, Session session)> Find(string userId, JsonElement args) {
    var host = await FindHost(userId, args);
    var session = await Require(userId, host, Str(args, "session") ?? throw new HttpError(400, "session is required"));
    return (host, session);
  }

  // The calling pi's session: the one it names, if its connection carries it; else (a plugin from before `from`) the
  // connection's only top-level session (the others a pi's connection carries are its subagent children).
  static async Task<string?> Caller(HostConnection connection, string? from) {
    if (from != null) {
      return connection.sessionIds.ContainsKey(from) ? from : null;
    }
    var own = new List<string>();
    foreach (var id in connection.sessionIds.Keys) {
      if (await Session.Get(connection.userId, id) is { parentSessionId: null }) {
        own.Add(id);
      }
    }
    return own.Count == 1 ? own[0] : null;
  }

  static async Task<Session> Require(string userId, Host host, string sessionId) {
    var session = await Session.Get(userId, sessionId);
    return session?.hostId == host.id ? session.Value : throw new HttpError(404, $"no session {sessionId} on {host.name}");
  }

  static int Seconds(JsonElement args) =>
    args.TryGetProperty("waitSeconds", out var w) && w.TryGetInt32(out var s) ? Math.Clamp(s, 0, WAIT_MAX_S) : 0;

  static string? Str(JsonElement args, string name) =>
    args.ValueKind == JsonValueKind.Object && args.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String
      ? v.GetString()
      : null;
}
