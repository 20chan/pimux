using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// Agent to agent: a pi's tools (pimux_hosts, pimux_send, pimux_wait) start and prompt sessions on its owner's other
// machines, and wait for their replies. Only the owner's own hosts, and only those the owner turned "agents" on for
// (machines page): a host token alone must not be a way into every machine of its owner.
public static class AgentCalls {
  public const int WAIT_MAX_S = 600;
  const int REPLY_MAX = 30_000;
  const int SESSIONS_LISTED = 10;

  public static async Task<JsonNode?> Handle(HostConnection connection, string method, JsonElement args) {
    var userId = connection.userId;
    switch (method) {
      case "agent.hosts": {
        var allowed = await Host.AgentHosts(userId);
        var hosts = (await Host.ListVisible(userId)).Where(h => h.level == Access.OWNER).Select(h => h.host).ToArray();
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
              .Select(s => (JsonNode)Describe(userId, s)).ToArray()),
          }).ToArray()),
        };
      }
      case "agent.start": {
        var host = await Target(userId, args);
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
        // Once its row exists (its pi connected). Nests under the session that asked for it: the caller's own, never one
        // it merely names.
        if (await Caller(connection, Str(args, "from")) is { } from && from != sessionId) {
          await Session.SetInvokedBy(userId, sessionId, from);
        }
        HostSocket.PublishHost(host.id, "session", sessionId);
        return await Prompt(connection, host, await Require(userId, host, sessionId), args);
      }
      case "agent.prompt": {
        var host = await Target(userId, args);
        var sessionId = Str(args, "session") ?? throw new HttpError(400, "session is required");
        return await Prompt(connection, host, await Require(userId, host, sessionId), args);
      }
      case "agent.wait": {
        var host = await Target(userId, args);
        var session = await Require(userId, host, Str(args, "session") ?? throw new HttpError(400, "session is required"));
        var after = args.TryGetProperty("after", out var a) && a.TryGetInt64(out var seq) ? seq : 0;
        return await Wait(userId, session, after, Seconds(args));
      }
      default:
        throw new HttpError(400, $"unknown call {method}");
    }
  }

  // Delivers the prompt (starting pi on an offline session first), then waits for the reply when asked to.
  static async Task<JsonNode> Prompt(HostConnection connection, Host host, Session session, JsonElement args) {
    if (connection.sessionIds.ContainsKey(session.id)) {
      throw new HttpError(400, "that is this session itself");
    }
    var text = Str(args, "text") is { Length: > 0 } t ? t : throw new HttpError(400, "text is required");
    var deliverAs = Str(args, "deliverAs") ?? "followUp";
    if (deliverAs is not ("steer" or "followUp")) {
      throw new HttpError(400, "deliverAs is steer or followUp");
    }
    var live = await Revive.Live(host, session, host.userId, false);
    if (live.readOnly) {
      throw new HttpError(409, "subagent sessions are read-only");
    }
    var after = await Entry.LastSeq(host.userId, session.id);
    await Audit.Add(host.userId, host.id, session.id, $"agent.prompt by {connection.host.name}");
    await live.connection.Request(new JsonObject {
      ["type"] = "prompt",
      ["sessionId"] = session.id,
      ["content"] = new JsonArray(new JsonObject { ["type"] = "text", ["text"] = text }),
      ["deliverAs"] = deliverAs,
    });
    var seconds = Seconds(args);
    return seconds > 0
      ? await Wait(host.userId, session, after, seconds)
      : new JsonObject { ["session"] = session.id, ["host"] = host.name, ["status"] = "sent", ["after"] = after };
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

  static JsonObject Describe(string userId, Session s) {
    var live = HostHub.Get(userId, s.id);
    return new JsonObject {
      ["session"] = s.id,
      ["title"] = s.name ?? s.title,
      ["cwd"] = s.cwd,
      ["status"] = live == null ? "offline" : live.state.busy ? "busy" : "idle",
      ["updatedAt"] = s.updatedAt,
    };
  }

  // A host of the caller's owner, by name or id, that the owner turned agents on for.
  static async Task<Host> Target(string userId, JsonElement args) {
    var wanted = Str(args, "host") ?? throw new HttpError(400, "host is required (pimux_hosts lists them)");
    var matches = (await Host.ListVisible(userId))
      .Where(h => h.level == Access.OWNER
        && (h.host.id == wanted || string.Equals(h.host.name, wanted, StringComparison.OrdinalIgnoreCase)))
      .Select(h => h.host)
      .ToArray();
    if (matches.Length == 0) {
      throw new HttpError(404, $"no machine {wanted} of yours (pimux_hosts lists them)");
    }
    var host = matches[0];
    if (!(await Host.AgentHosts(userId)).Contains(host.id)) {
      throw new HttpError(403, $"agents are off for {host.name}: its owner turns them on under machines in the web app");
    }
    return host;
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
