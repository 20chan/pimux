using System.ComponentModel.DataAnnotations;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;
using Aggregator.Sockets;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Aggregator.Controllers;

[Authorize]
[Route("api")]
public class SessionController(IHostApplicationLifetime lifetime): Controller {
  [HttpGet("sessions")]
  public async Task<IActionResult> List() {
    var hosts = await Host.ListVisible(HttpContext.User.UserId());
    var result = new JsonArray();
    foreach (var group in hosts.GroupBy(h => h.host.userId)) {
      var byId = group.ToDictionary(h => h.host.id);
      var stats = await Session.PromptStats(group.Key);
      var hidden = await HiddenSession.Ids(group.Key);
      var invokedBy = await Session.InvokedBy(group.Key);
      foreach (var session in await Session.List(group.Key, byId.Keys.ToArray())) {
        var by = invokedBy.GetValueOrDefault(session.id);
        if (hidden.Contains(session.id) || (session.parentSessionId != null && hidden.Contains(session.parentSessionId))
            || (by != null && hidden.Contains(by))) {
          continue;
        }
        var (host, level) = byId[session.hostId];
        var summary = Summary(host, session, level, stats.GetValueOrDefault(session.id));
        summary["invokedBy"] = by;
        result.Add(summary);
      }
    }
    return Content(result.ToJsonString(), "application/json");
  }

  [HttpGet("hosts/{hostId}/sessions/{sessionId}")]
  public async Task<IActionResult> Get(string hostId, string sessionId) {
    var (host, level) = await Access.Require(HttpContext.User, hostId, Access.READ);
    var session = await Session.Get(host.userId, sessionId);
    if (session == null || session.Value.hostId != host.id) {
      return NotFound(new { error = "session not found" });
    }
    var stats = await Session.PromptStats(host.userId, session.Value.id);
    var summary = Summary(host, session.Value, level, stats.GetValueOrDefault(session.Value.id));
    // Only here, not in the list: it sums the whole transcript.
    summary["bytes"] = await Usage.OfSession(host.userId, session.Value.id);
    summary["inbox"] = await Session.Inbox(host.userId, session.Value.id);
    summary["muteSubagents"] = await Session.MutesSubagents(host.userId, session.Value.id);
    return Content(summary.ToJsonString(), "application/json");
  }

  [HttpGet("hosts/{hostId}/sessions/{sessionId}/entries")]
  public async Task<IActionResult> Entries(
    string hostId, string sessionId,
    [FromQuery] long after = 0, [FromQuery] long? before = null, [FromQuery] int? limit = null,
    [FromQuery] bool first = false, [FromQuery] string? role = null
  ) {
    if (limit is < 1 or > 1000) {
      return BadRequest(new { error = "limit must be 1-1000" });
    }
    var (host, session) = await Resolve(hostId, sessionId);
    var entries = await Entry.List(host.userId, session.id, after, before, limit, first, role);
    return Content(EntriesJson(entries), "application/json");
  }

  // Live transcript. Resumes after Last-Event-ID (sent by EventSource on reconnect) or ?after=.
  [HttpGet("hosts/{hostId}/sessions/{sessionId}/events")]
  public async Task Events(string hostId, string sessionId, [FromQuery] long after = 0) {
    using var stopping = CancellationTokenSource.CreateLinkedTokenSource(HttpContext.RequestAborted, lifetime.ApplicationStopping);
    var ct = stopping.Token;
    var (host, session) = await Resolve(hostId, sessionId);
    if (long.TryParse(Request.Headers["Last-Event-ID"], out var lastEventId)) {
      after = lastEventId;
    }

    var topic = Sockets.Events.SessionTopic(host.userId, session.id);
    var channel = Sockets.Events.Subscribe(topic);
    try {
      Sockets.Events.Begin(HttpContext);
      var maxSeq = after;
      foreach (var entry in await Entry.List(host.userId, session.id, after)) {
        await Sockets.Events.Write(HttpContext, new SseEvent("entry", $"{{\"seq\":{entry.seq},\"entry\":{entry.json}}}", entry.seq), ct);
        maxSeq = entry.seq;
      }
      var live = HostHub.Get(host.userId, session.id);
      await Sockets.Events.Write(HttpContext, new SseEvent("state", HostHub.StateJson(host.userId, live, live?.info ?? session).ToJsonString()), ct);
      await Response.Body.FlushAsync(ct);

      // Entries published while the backlog was read would otherwise arrive twice.
      var userId = HttpContext.User.UserId();
      await Sockets.Events.Stream(HttpContext, channel, ct, e => e.id == null || e.id > maxSeq,
        async () => await Access.LevelOf(host, userId) != null);
    } catch (OperationCanceledException) when (ct.IsCancellationRequested) {
      // Browser disconnected or the server is stopping.
    } finally {
      Sockets.Events.Unsubscribe(channel, topic);
    }
  }

  [HttpGet("events")]
  public async Task HostEvents() {
    using var stopping = CancellationTokenSource.CreateLinkedTokenSource(HttpContext.RequestAborted, lifetime.ApplicationStopping);
    var ct = stopping.Token;
    var topics = (await Host.ListVisible(HttpContext.User.UserId())).Select(h => Sockets.Events.HostTopic(h.host.id))
      .Append(Sockets.Events.UserTopic(HttpContext.User.UserId())).ToArray();
    var channel = Sockets.Events.Subscribe(topics);
    try {
      Sockets.Events.Begin(HttpContext);
      await Response.WriteAsync(": hello\n\n", ct);
      await Response.Body.FlushAsync(ct);
      await Sockets.Events.Stream(HttpContext, channel, ct);
    } catch (OperationCanceledException) when (ct.IsCancellationRequested) {
      // Browser disconnected or the server is stopping.
    } finally {
      Sockets.Events.Unsubscribe(channel, topics);
    }
  }

  // force: start pi even though another pi seems to be open in the session's directory (MAYBE_OPEN).
  public record PromptRequest(string text, string[]? artifactIds, [Required] string deliverAs, bool force = false);

  // Same as typing in pi: idle starts a run; while busy "steer" lands after the current turn's tool
  // calls and "followUp" when the agent is done. Either way it goes into pi's own queue, which the
  // terminal shows too. An offline session is started again first (Revive).
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/prompt")]
  public async Task<IActionResult> Prompt(string hostId, string sessionId, [FromBody] PromptRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var artifactIds = req.artifactIds ?? [];
    if (req.text.Trim().Length == 0 && artifactIds.Length == 0) {
      return BadRequest(new { error = "empty prompt" });
    }
    if (req.deliverAs is not ("steer" or "followUp")) {
      return BadRequest(new { error = "deliverAs must be steer or followUp" });
    }
    var live = await Revive.Live(host, session, HttpContext.User.UserId(), req.force);
    if (live.readOnly) {
      throw new HttpError(409, "subagent sessions are read-only");
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, $"prompt.{req.deliverAs}");

    // Images go to the model as images; other files are written on the machine and named in the prompt.
    var images = new List<JsonNode>();
    var files = new List<string>();
    foreach (var artifactId in artifactIds) {
      var artifact = await Artifact.Read(host.userId, artifactId);
      if (artifact is not { } a || a.sessionId != session.id) {
        continue;
      }
      if (a.mime.StartsWith("image/")) {
        images.Add(new JsonObject { ["type"] = "image", ["mimeType"] = a.mime, ["data"] = Convert.ToBase64String(a.data) });
        continue;
      }
      try {
        var written = await live.connection.Request(new JsonObject {
          ["type"] = "writeAttachment",
          ["sessionId"] = session.id,
          ["name"] = a.name ?? "file",
          ["data"] = Convert.ToBase64String(a.data),
        }, TimeSpan.FromSeconds(60));
        files.Add($"- {written.GetProperty("path").GetString()} ({a.name ?? "file"}, {a.data.Length} bytes)");
      } catch (HttpError e) when (e.Message.StartsWith("unsupported command")) {
        throw new HttpError(409, "this session's pi runs an older pimux plugin that can't take files: /reload it there, or attach images only");
      }
    }
    var text = files.Count == 0 ? req.text
      : (req.text.Length > 0 ? req.text + "\n\n" : "") + "Attached files (on this machine):\n" + string.Join("\n", files);
    var content = new JsonArray();
    if (text.Length > 0) {
      content.Add(new JsonObject { ["type"] = "text", ["text"] = text });
    }
    foreach (var image in images) {
      content.Add(image);
    }
    var result = await live.connection.Request(new JsonObject {
      ["type"] = "prompt",
      ["sessionId"] = session.id,
      ["content"] = content,
      ["deliverAs"] = req.deliverAs,
    });
    await Artifact.MarkSent(host.userId, session.id, artifactIds);
    return Content(result.ValueKind == JsonValueKind.Undefined ? "null" : result.GetRawText(), "application/json");
  }

  // The web opened an offline session: pi starts on it (as a prompt would) so its commands and footer are there before
  // anything is sent. Subagent sessions and machines without a daemon stay as they are; a terminal pi that may have the
  // file open refuses it (409), as for a prompt without force.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/warm")]
  public async Task<IActionResult> Warm(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (session.parentSessionId != null || (HostHub.Get(host.userId, session.id) == null && HostHub.Daemon(host.id) == null)) {
      return NoContent();
    }
    await Revive.Live(host, session, HttpContext.User.UserId(), false, warm: true);
    return NoContent();
  }

  // Like the TUI's dequeue: pi drops its queued prompts and returns them for editing. Daemon sessions only.
  // Like pi's dequeue key: the queued prompts come back for editing in the composer. Follow-ups are
  // held by the plugin (any session); steering is in pi's queue, which only a daemon's pi can return.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/queue/restore")]
  public async Task<IActionResult> RestoreQueue(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = HostHub.RequireDrivable(host.userId, session.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "queue.restore");
    return Content((await TakeQueue(host, session, live)).ToJsonString(), "application/json");
  }

  public record QueueOpRequest([Required] string op, string? text);

  // edit / remove / up / down / steer (send now) one of the plugin's follow-ups.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/queue/{itemId}")]
  public async Task<IActionResult> QueueOp(string hostId, string sessionId, string itemId, [FromBody] QueueOpRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (req.op is not ("edit" or "remove" or "up" or "down" or "steer" or "resume")) {
      return BadRequest(new { error = "op must be edit, remove, up, down, steer or resume" });
    }
    var live = HostHub.RequireDrivable(host.userId, session.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, $"queue.{req.op}");
    await live.connection.Request(new JsonObject {
      ["type"] = "queue",
      ["sessionId"] = session.id,
      ["op"] = req.op,
      ["id"] = itemId,
      ["text"] = req.text,
    });
    return NoContent();
  }

  public record AbortRequest(bool restoreQueue = false);

  // restoreQueue: like Esc in pi's TUI, take the queued prompts back (returned for the composer)
  // before aborting. Without it they wait, and continue after the next run.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/abort")]
  public async Task<IActionResult> Abort(string hostId, string sessionId, [FromBody] AbortRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = HostHub.RequireDrivable(host.userId, session.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, req.restoreQueue ? "abort.restore" : "abort");
    var restored = req.restoreQueue ? await TakeQueue(host, session, live) : null;
    await live.connection.Request(new JsonObject { ["type"] = "abort", ["sessionId"] = session.id });
    return Content(restored?.ToJsonString() ?? "null", "application/json");
  }

  async Task<JsonObject> TakeQueue(Host host, Session session, LiveSession live) {
    var steering = new JsonArray();
    var followUp = new JsonArray();
    if (live.connection.managedBy != null) {
      var fromPi = await RequireManaged(host, session).Request(new JsonObject { ["type"] = "clearQueue", ["sessionId"] = session.id });
      AddStrings(steering, fromPi, "steering");
      AddStrings(followUp, fromPi, "followUp");
    }
    try {
      AddStrings(followUp, await live.connection.Request(new JsonObject { ["type"] = "queue", ["sessionId"] = session.id, ["op"] = "take" }), "followUp");
    } catch (HttpError) {
      // pi runs a plugin from before the plugin-held queue: nothing of it to take, which must not block a stop.
    }
    return new JsonObject { ["steering"] = steering, ["followUp"] = followUp };
  }

  static void AddStrings(JsonArray to, JsonElement from, string property) {
    if (from.ValueKind == JsonValueKind.Object && from.TryGetProperty(property, out var list)) {
      foreach (var item in list.EnumerateArray()) {
        to.Add(item.GetString());
      }
    }
  }

  public record InboxRequest([Required] string inbox);

  // Whether agents on the owner's machines may message this session (open), or only reply to its own messages.
  [HttpPut("hosts/{hostId}/sessions/{sessionId}/inbox")]
  public async Task<IActionResult> SetInbox(string hostId, string sessionId, [FromBody] InboxRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (req.inbox is not (Session.INBOX_OPEN or Session.INBOX_REPLIES)) {
      return BadRequest(new { error = "inbox is open or replies" });
    }
    await Session.SetInbox(host.userId, session.id, req.inbox);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, $"inbox.{req.inbox}");
    return NoContent();
  }

  public record NotificationsRequest(bool muteSubagents);

  // Whether runs its subagents' results start notify the owner (the notifications are theirs: owner only).
  [HttpPut("hosts/{hostId}/sessions/{sessionId}/notifications")]
  public async Task<IActionResult> SetNotifications(string hostId, string sessionId, [FromBody] NotificationsRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.OWNER);
    await Session.SetMuteSubagents(host.userId, session.id, req.muteSubagents);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, req.muteSubagents ? "notify.mute-subagents" : "notify.all");
    return NoContent();
  }

  public record NameRequest(string? name);

  // Live sessions are renamed in pi itself (like /name), so the terminal shows the same name;
  // offline ones on the server, which hands the name to pi when the session connects again.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/name")]
  public async Task<IActionResult> Rename(string hostId, string sessionId, [FromBody] NameRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var name = string.Join(' ', (req.name ?? "").Split(['\r', '\n'], StringSplitOptions.RemoveEmptyEntries)).Trim();
    if (name.Length > 200) {
      return BadRequest(new { error = "name must be at most 200 characters" });
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "rename");

    var live = HostHub.Get(host.userId, session.id);
    if (live != null && !live.readOnly) {
      try {
        await live.connection.Request(new JsonObject { ["type"] = "setName", ["sessionId"] = session.id, ["name"] = name });
      } catch (HttpError) {
        // pi runs a plugin from before setName: the name stays on the server only.
      }
    }
    var renamed = (live?.info ?? session) with { name = name.Length == 0 ? null : name };
    if (live != null) {
      live.info = renamed;
    }
    await Session.Upsert(host.userId, renamed);
    await Sockets.HostSocket.PublishState(host.userId, session.id);
    return NoContent();
  }

  public record CompactRequest(string? instructions);

  // `instructions`: what the summary should keep, as pi's `/compact <instructions>`.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/compact")]
  public async Task<IActionResult> Compact(string hostId, string sessionId, [FromBody] CompactRequest? req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = await Drivable(host, session);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "compact");
    var message = new JsonObject { ["type"] = "compact", ["sessionId"] = session.id };
    if (req?.instructions is { Length: > 0 } instructions) {
      message["instructions"] = instructions[..Math.Min(instructions.Length, 4000)];
    }
    await live.connection.Request(message);
    return NoContent();
  }

  // The composer's completions: `file` (paths for `@`) or `command` (pi's commands for `/`, as { commands, note }). The
  // session's pi answers; for a pi with an older plugin the host daemon answers files, and commands when it runs that
  // session (pi's own RPC lists them); otherwise `note` says why there are none.
  [HttpGet("hosts/{hostId}/sessions/{sessionId}/complete")]
  public async Task<IActionResult> Complete(string hostId, string sessionId, [FromQuery] string kind, [FromQuery] string? q) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (kind is not ("file" or "command")) {
      return BadRequest(new { error = "kind is file or command" });
    }
    var query = (q ?? "")[..Math.Min((q ?? "").Length, 300)];
    JsonObject Message() => new() { ["type"] = "complete", ["kind"] = kind, ["query"] = query };
    static bool Old(HttpError e) => e.Message.StartsWith("unsupported command") || e.Message.Contains("predates");
    var live = HostHub.Get(host.userId, session.id) is { readOnly: false } l ? l : null;
    if (live != null) {
      try {
        var message = Message();
        message["sessionId"] = session.id;
        var result = await live.connection.Request(message, TimeSpan.FromSeconds(15));
        return kind == "file" ? Content(result.GetRawText(), "application/json") : Commands(result, null, host, session, query);
      } catch (HttpError e) when (Old(e)) {
        // an older plugin in that pi: the daemon below
      }
    }
    var daemon = HostHub.Daemon(host.id);
    if (kind == "file") {
      if (daemon == null) {
        return Content("[]", "application/json");
      }
      var message = Message();
      message["cwd"] = session.cwd;
      try {
        return Content((await daemon.Request(message, TimeSpan.FromSeconds(15))).GetRawText(), "application/json");
      } catch (HttpError e) when (Old(e)) {
        return Content("[]", "application/json");
      }
    }
    if (live?.connection.managedBy != null && daemon != null) {
      try {
        var message = Message();
        message["sessionId"] = session.id;
        return Commands(await daemon.Request(message, TimeSpan.FromSeconds(15)), null, host, session, query);
      } catch (HttpError) {
        // an older daemon, or another one runs it
      }
    }
    // Offline: the list it had when it last ran.
    if (live == null && query == "" && HostHub.LastCommands(host.userId, session.id) is { } kept) {
      return Content(kept, "application/json");
    }
    return Commands(null, live == null
      ? "pi isn't running for this session: its commands show once it runs (send a prompt to start it)"
      : "this session's pi runs an older pimux plugin: /reload it to list its commands here");
  }

  ContentResult Commands(JsonElement? commands, string? note, Host? host = null, Session? session = null, string? query = null) {
    var json = new JsonObject {
      ["commands"] = commands is { ValueKind: JsonValueKind.Array } c ? JsonNode.Parse(c.GetRawText()) : new JsonArray(),
      ["note"] = note,
    }.ToJsonString();
    if (host is { } h && session is { } kept && query == "") {
      HostHub.KeepCommands(h.userId, kept.id, json);
    }
    return Content(json, "application/json");
  }

  [HttpGet("hosts/{hostId}/sessions/{sessionId}/models")]
  public async Task<IActionResult> Models(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = await Drivable(host, session);
    var result = await live.connection.Request(new JsonObject { ["type"] = "listModels", ["sessionId"] = session.id });
    return Content(result.GetRawText(), "application/json");
  }

  public record ModelRequest(string? model, string? thinking);

  [HttpPost("hosts/{hostId}/sessions/{sessionId}/model")]
  public async Task<IActionResult> SetModel(string hostId, string sessionId, [FromBody] ModelRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = await Drivable(host, session);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "model");
    if (req.model != null) {
      await live.connection.Request(new JsonObject { ["type"] = "setModel", ["sessionId"] = session.id, ["model"] = req.model });
    }
    if (req.thinking != null) {
      await live.connection.Request(new JsonObject { ["type"] = "setThinking", ["sessionId"] = session.id, ["level"] = req.thinking });
    }
    return NoContent();
  }

  public record MoveRequest([Required] string cwd);

  // A session to another working directory (its own was moved or deleted): the host daemon rewrites pi's session file
  // for it, and the session lists the new one. A pi the daemon runs is stopped for it and started again there, so only
  // while it is idle; a terminal pi has to be closed. Owner: it changes files on the machine.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/move")]
  public async Task<IActionResult> Move(string hostId, string sessionId, [FromBody] MoveRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.OWNER);
    if (session.parentSessionId != null) {
      return Conflict(new { error = "a subagent session follows its parent" });
    }
    var live = HostHub.Get(host.userId, session.id);
    if (live != null) {
      if (live.readOnly || live.connection.managedBy == null) {
        return Conflict(new { error = "pi runs this session in a terminal: close it there first (it would write on)" });
      }
      if (!IdleStop.Idle(live)) {
        return Conflict(new { error = "pi is working on this session: move it once it is done" });
      }
    }
    var cwd = req.cwd.Trim();
    if (cwd.Length == 0 || cwd.Length > 1000 || cwd.Contains('\0')) {
      return BadRequest(new { error = "a folder path" });
    }
    var daemon = HostHub.Daemon(host.id)
      ?? throw new HttpError(409, $"{host.name} has no host daemon to move it");
    var request = new JsonObject { ["type"] = "moveSession", ["cwd"] = cwd };
    if (live != null) {
      // Its daemon knows the file (closed sessions are the only ones it lists).
      daemon = HostHub.DaemonOf(live.connection) ?? throw new HttpError(409, "the host daemon is not connected");
      request["sessionId"] = session.id;
    } else {
      request["file"] = (await daemon.Request(new JsonObject { ["type"] = "listResumable" })).EnumerateArray()
        .Where(s => s.GetProperty("id").GetString() == session.id)
        .Select(s => s.GetProperty("file").GetString())
        .FirstOrDefault() ?? throw new HttpError(409, $"the session file is no longer on {host.name}");
    }
    var moved = await daemon.Request(request, TimeSpan.FromSeconds(60));
    var to = moved.GetProperty("cwd").GetString()!;
    await Session.Upsert(host.userId, session with { cwd = to });
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, $"move {to}");
    // Open pages show the new folder (a restarted pi reports it again as it connects).
    await HostSocket.PublishState(host.userId, session.id);
    return Ok(new { cwd = to });
  }

  // The session's MCP servers, as pi's /mcp shows them: asked of its running pi.
  [HttpGet("hosts/{hostId}/sessions/{sessionId}/mcp")]
  public async Task<IActionResult> Mcp(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.READ);
    var live = HostHub.Get(host.userId, session.id) is { readOnly: false } l ? l
      : throw new HttpError(409, "pi isn't running for this session: its MCP servers show once it runs");
    return Content((await McpRequest(live, new JsonObject { ["op"] = "status" })).GetRawText(), "application/json");
  }

  public record McpChange([Required] string op, string? server, bool? enabled, string? exposure);

  // reconnect, login, logout: pi's own /mcp in that pi (prompt access). enabled, exposure: the machine's mcp.json (owner),
  // applied by a reload.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/mcp")]
  public async Task<IActionResult> ChangeMcp(string hostId, string sessionId, [FromBody] McpChange req) {
    if (req.op is not ("reconnect" or "login" or "logout" or "enabled" or "exposure")) {
      return BadRequest(new { error = "op is reconnect, login, logout, enabled or exposure" });
    }
    var owner = req.op is "enabled" or "exposure";
    var (host, session) = await Resolve(hostId, sessionId, owner ? Access.OWNER : Access.DRIVE);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, $"mcp.{req.op}{(req.server == null ? "" : $" {req.server}")}");
    var live = HostHub.RequireDrivable(host.userId, session.id);
    var message = new JsonObject { ["op"] = req.op, ["server"] = req.server };
    if (req.enabled != null) {
      message["enabled"] = req.enabled;
    }
    if (req.exposure != null) {
      message["exposure"] = req.exposure;
    }
    return Content((await McpRequest(live, message)).GetRawText(), "application/json");
  }

  // pi's /reload in the session's pi (extensions, skills, prompts, themes, context files), as typed in its terminal. The
  // session drops and comes back while that pi loads again; refused while it works.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/reload")]
  public async Task<IActionResult> Reload(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var live = HostHub.RequireDrivable(host.userId, session.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "reload");
    try {
      await live.connection.Request(new JsonObject { ["type"] = "reload", ["sessionId"] = session.id });
    } catch (HttpError e) when (e.Message.StartsWith("unsupported command")) {
      throw new HttpError(409, "this session's pi runs an older pimux plugin: /reload it once in its terminal (or stop and start it), then the web can");
    }
    return NoContent();
  }

  static async Task<JsonElement> McpRequest(LiveSession live, JsonObject message) {
    message["type"] = "mcp";
    message["sessionId"] = live.info.id;
    try {
      return await live.connection.Request(message, TimeSpan.FromSeconds(45));
    } catch (HttpError e) when (e.Message.StartsWith("unsupported command")) {
      throw new HttpError(409, "this session's pi runs an older pimux plugin: /reload it to see its MCP servers here");
    }
  }

  [HttpPost("hosts/{hostId}/sessions/{sessionId}/stop")]
  public async Task<IActionResult> Stop(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.OWNER);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "stop");
    await RequireManaged(host, session).Request(new JsonObject { ["type"] = "stop", ["sessionId"] = session.id });
    return NoContent();
  }

  public record ForkRequest([Required] string entryId);

  // Edit a sent prompt: pi forks a new session before that message and returns its text for the composer.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/fork")]
  public async Task<IActionResult> Fork(string hostId, string sessionId, [FromBody] ForkRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "fork");
    var result = await RequireManaged(host, session).Request(new JsonObject {
      ["type"] = "fork",
      ["sessionId"] = session.id,
      ["entryId"] = req.entryId,
    }, TimeSpan.FromSeconds(60));
    return Content(result.GetRawText(), "application/json");
  }

  public record AnswerRequest([Required] string askId, [Required] string[][] answers);

  // To the agent's open question (the plugin's ask_user). The session's own pi takes it, in a terminal too.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/answer")]
  public async Task<IActionResult> Answer(string hostId, string sessionId, [FromBody] AnswerRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (req.answers.Any(a => a == null || a.Any(t => t == null))) {
      return BadRequest(new { error = "answers is a list of texts per question" });
    }
    var live = HostHub.RequireDrivable(host.userId, session.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "ask.answer");
    await live.connection.Request(new JsonObject {
      ["type"] = "answer",
      ["sessionId"] = session.id,
      ["askId"] = req.askId,
      ["answers"] = JsonSerializer.SerializeToNode(req.answers),
    });
    return NoContent();
  }

  public record UiAnswerRequest([Required] string requestId, [Required] JsonObject response);

  [HttpPost("hosts/{hostId}/sessions/{sessionId}/ui")]
  public async Task<IActionResult> AnswerUi(string hostId, string sessionId, [FromBody] UiAnswerRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    var response = new JsonObject();
    if (req.response["cancelled"]?.GetValue<bool>() == true) {
      response["cancelled"] = true;
    } else if (req.response["confirmed"] is { } confirmed) {
      response["confirmed"] = confirmed.GetValue<bool>();
    } else if (req.response["value"] is { } value) {
      response["value"] = value.GetValue<string>();
    } else {
      return BadRequest(new { error = "response needs value, confirmed or cancelled" });
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "ui.answer");
    await RequireManaged(host, session).Request(new JsonObject {
      ["type"] = "ui_response",
      ["sessionId"] = session.id,
      ["requestId"] = req.requestId,
      ["response"] = response,
    });
    return NoContent();
  }

  static HostConnection RequireManaged(Host host, Session session) {
    var live = HostHub.Require(host.userId, session.id);
    if (live.connection.managedBy == null) {
      throw new HttpError(409, "only sessions started from the web can do this; this one runs in a terminal");
    }
    return HostHub.DaemonOf(live.connection) ?? throw new HttpError(409, "the host daemon is not connected");
  }

  // Removes the mirror only; the pi session file on the host is untouched, so the session is also
  // hidden: otherwise it would come straight back as "on disk".
  [HttpDelete("hosts/{hostId}/sessions/{sessionId}")]
  public async Task<IActionResult> Delete(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.OWNER);
    await IdleStop.StopFor(host.userId, session.id, "stop.delete");
    await HiddenSession.Add(host.userId, host.id, session.id, session.name ?? session.title);
    Artifact.DeleteFiles(host.userId, await Session.Delete(host.userId, session.id));
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "session.delete");
    Sockets.HostSocket.PublishHost(host.id, "session", session.id);
    return NoContent();
  }

  [HttpGet("hosts/{hostId}/sessions/{sessionId}/artifacts/{artifactId}")]
  public async Task<IActionResult> GetArtifact(string hostId, string sessionId, string artifactId) {
    var (host, session) = await Resolve(hostId, sessionId);
    var artifact = await Artifact.Read(host.userId, artifactId);
    if (artifact == null || artifact.Value.sessionId != session.id) {
      return NotFound();
    }
    Response.Headers.CacheControl = "private, max-age=31536000, immutable";
    // Uploaded/agent files may be HTML or SVG; never render them inline on our origin.
    var inline = artifact.Value.mime.StartsWith("image/") && artifact.Value.mime != "image/svg+xml";
    Response.Headers.ContentSecurityPolicy = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
    Response.Headers.XContentTypeOptions = "nosniff";
    return File(artifact.Value.data, inline ? artifact.Value.mime : "application/octet-stream", inline ? null : artifact.Value.name ?? artifactId);
  }

  [HttpGet("hosts/{hostId}/sessions/{sessionId}/artifacts")]
  public async Task<IActionResult> ListArtifacts(string hostId, string sessionId) {
    var (host, session) = await Resolve(hostId, sessionId);
    return Ok(await Artifact.List(host.userId, session.id));
  }

  public record FileRequest([Required] string path);

  // Copies a file from the host into the session's artifacts. Owner only: it reads anything the pi user can.
  [HttpPost("hosts/{hostId}/sessions/{sessionId}/files")]
  public async Task<IActionResult> FetchFile(string hostId, string sessionId, [FromBody] FileRequest req) {
    var (host, session) = await Resolve(hostId, sessionId, Access.OWNER);
    var live = HostHub.Require(host.userId, session.parentSessionId == null ? session.id : await RootSessionId(host.userId, session));
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "file.read");
    var result = await live.connection.Request(new JsonObject {
      ["type"] = "readFile",
      ["sessionId"] = live.info.id,
      ["path"] = req.path,
    }, TimeSpan.FromSeconds(60));

    var data = Convert.FromBase64String(result.GetProperty("data").GetString() ?? "");
    var mime = result.GetProperty("mimeType").GetString() ?? "application/octet-stream";
    var name = result.TryGetProperty("name", out var n) ? n.GetString() : null;
    var id = await Artifact.Save(host.userId, session.id, data, mime, name);
    return Ok(new { id, mime, name, size = data.Length });
  }

  // Subagent children run on their parent's pi process; file reads go through the root session.
  static async Task<string> RootSessionId(string userId, Session session) {
    var current = session;
    for (var depth = 0; current.parentSessionId != null && depth < 16; depth++) {
      var parent = await Session.Get(userId, current.parentSessionId);
      if (parent == null) {
        break;
      }
      current = parent.Value;
    }
    return current.id;
  }

  const long MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

  [HttpPost("hosts/{hostId}/sessions/{sessionId}/artifacts")]
  [RequestSizeLimit(MAX_UPLOAD_BYTES + 64 * 1024)]
  public async Task<IActionResult> Upload(string hostId, string sessionId, IFormFile file) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    if (file.Length > MAX_UPLOAD_BYTES) {
      return BadRequest(new { error = "file too large" });
    }
    using var buffer = new MemoryStream();
    await file.CopyToAsync(buffer);
    // Images reach the model as images; other files are written on the machine when the prompt is sent.
    var mime = string.IsNullOrEmpty(file.ContentType) ? "application/octet-stream" : file.ContentType;
    // Not in the files tab until a prompt sends it (it may be taken out of the composer first).
    var id = await Artifact.Save(host.userId, session.id, buffer.ToArray(), mime, file.FileName, sent: false);
    return Ok(new { id, mime, size = file.Length });
  }

  // An upload taken out of the composer before it was sent. Sent ones (and what pi produced) stay.
  [HttpDelete("hosts/{hostId}/sessions/{sessionId}/artifacts/{artifactId}")]
  public async Task<IActionResult> DropUpload(string hostId, string sessionId, string artifactId) {
    var (host, session) = await Resolve(hostId, sessionId, Access.DRIVE);
    return await Artifact.DeleteUnsent(host.userId, session.id, artifactId)
      ? NoContent()
      : NotFound(new { error = "no unsent upload with that id" });
  }

  // The session's live pi, started again through the host daemon when it is offline (as a prompt would): changing the
  // model or thinking level, or compacting, works on a session nobody has open.
  async Task<LiveSession> Drivable(Host host, Session session) {
    var live = await Revive.Live(host, session, HttpContext.User.UserId(), false);
    return live.readOnly ? throw new HttpError(409, "subagent sessions are read-only") : live;
  }

  async Task<(Host host, Session session)> Resolve(string hostId, string sessionId, string level = Access.READ) {
    var (host, _) = await Access.Require(HttpContext.User, hostId, level);
    var session = await Session.Get(host.userId, sessionId);
    if (session == null || session.Value.hostId != host.id) {
      throw new HttpError(404, "session not found");
    }
    return (host, session.Value);
  }

  static JsonObject Summary(Host host, Session session, string access, Session.Stats stats) {
    var summary = HostHub.StateJson(host.userId, HostHub.Get(host.userId, session.id), session);
    summary["access"] = access;
    summary["prompts"] = stats.prompts;
    summary["activeMs"] = stats.activeMs;
    summary["id"] = session.id;
    summary["hostId"] = host.id;
    summary["hostName"] = host.name;
    summary["parentSessionId"] = session.parentSessionId;
    summary["runId"] = session.runId;
    summary["status"] = session.status;
    summary["createdAt"] = session.createdAt;
    summary["updatedAt"] = session.updatedAt;
    return summary;
  }

  static string EntriesJson(Entry[] entries) {
    var sb = new StringBuilder("[");
    for (var i = 0; i < entries.Length; i++) {
      if (i > 0) {
        sb.Append(',');
      }
      sb.Append($"{{\"seq\":{entries[i].seq},\"entry\":{entries[i].json}}}");
    }
    return sb.Append(']').ToString();
  }
}
