using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Aggregator.Sockets;

// /ws/host: pi plugins and host daemons connect here. Protocol: packages/protocol/src/index.ts.
public static class HostSocket {
  public const int CLOSE_UNAUTHORIZED = 4401;
  public const int CLOSE_REVOKED = 4403;
  const int PROTOCOL_VERSION = 1;
  const int MAX_FRAME_BYTES = 32 * 1024 * 1024;

  public static async Task Handle(HttpContext context, ILogger logger) {
    var lifetime = context.RequestServices.GetRequiredService<IHostApplicationLifetime>();
    using var stopping = CancellationTokenSource.CreateLinkedTokenSource(context.RequestAborted, lifetime.ApplicationStopping);
    try {
      await Handle(context, logger, stopping.Token);
    } catch (OperationCanceledException) when (stopping.IsCancellationRequested) {
      // A disconnect or shutdown is not a host failure.
    }
  }

  static async Task Handle(HttpContext context, ILogger logger, CancellationToken ct) {
    if (!context.WebSockets.IsWebSocketRequest) {
      context.Response.StatusCode = StatusCodes.Status400BadRequest;
      return;
    }

    using var socket = await context.WebSockets.AcceptWebSocketAsync();

    using var helloTimeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
    helloTimeout.CancelAfter(TimeSpan.FromSeconds(10));
    using var hello = await Receive(socket, helloTimeout.Token);
    var root = hello?.RootElement;
    if (root?.GetProperty("type").GetString() != "hello" || root.Value.GetProperty("protocol").GetInt32() != PROTOCOL_VERSION) {
      await socket.CloseAsync(WebSocketCloseStatus.ProtocolError, $"expected hello with protocol {PROTOCOL_VERSION}", ct);
      return;
    }

    var host = await Host.GetByToken(root.Value.GetProperty("token").GetString() ?? "");
    if (host == null) {
      await socket.CloseAsync((WebSocketCloseStatus)CLOSE_UNAUTHORIZED, "invalid or revoked host token", ct);
      return;
    }

    var daemon = root.Value.TryGetProperty("daemon", out var d) && d.GetBoolean();
    var managedBy = root.Value.TryGetProperty("managedBy", out var m) ? m.GetString() : null;
    var connection = new HostConnection(socket, host.Value, root.Value.GetProperty("processId").GetString() ?? "", daemon, managedBy, ct);
    HostHub.Add(connection);
    try {
      await Host.Touch(host.Value.id);
      // The daemon's `pi --version` is what new sessions run; a pi's own report counts while no daemon is there.
      if (daemon || HostHub.Daemon(host.Value.id) == null) {
        await Host.SetPiVersion(host.Value.id, root.Value.TryGetProperty("piVersion", out var pv) ? pv.GetString() : null);
      }
      PublishHost(host.Value.id, "host", null);
      await connection.Send(new JsonObject { ["type"] = "welcome", ["hostId"] = host.Value.id, ["hostName"] = host.Value.name, ["asks"] = true });
      while (socket.State == WebSocketState.Open) {
        using var message = await Receive(socket, ct);
        if (message == null) {
          break;
        }
        await Dispatch(connection, message.RootElement, logger);
      }
    } catch (OperationCanceledException) when (ct.IsCancellationRequested) {
      // A disconnect or shutdown is not a host failure.
    } catch (WebSocketException) {
      // peer vanished; cleanup below
    } catch (Exception e) {
      logger.LogError(e, "host socket {HostId} failed", host.Value.id);
      await socket.CloseAsync(WebSocketCloseStatus.InternalServerError, "server error", ct);
    } finally {
      var sessionIds = connection.sessionIds.Keys.ToArray();
      var offline = HostHub.Remove(connection);
      foreach (var sessionId in sessionIds) {
        if (offline.Contains(sessionId)) {
          await Session.SetStatus(connection.userId, sessionId, Session.OFFLINE);
        }
        // Also when another pi took the session over: the web shows its (reset) state.
        await PublishState(connection.userId, sessionId);
      }
      await Host.Touch(host.Value.id);
      PublishHost(host.Value.id, "host", null);
    }
  }

  // Hands a session from the daemon's pi to the terminal pi that asked: once that pi has nothing left
  // to do (run, queued follow-ups, dialog), the daemon stops it and the terminal reloads the file.
  static async Task Attach(HostConnection connection, string sessionId, ILogger logger) {
    string? error = null;
    try {
      var stopped = false;
      while (HostHub.Get(connection.userId, sessionId) is { } live && live.connection != connection && live.connection.managedBy != null) {
        var s = live.state;
        if (!stopped && !s.busy && !s.pending && s.waitingUi == null && (s.queue?.Length ?? 0) == 0) {
          var daemon = HostHub.DaemonOf(live.connection) ?? throw new InvalidOperationException("the host daemon that started it is gone");
          await daemon.Request(new JsonObject { ["type"] = "stop", ["sessionId"] = sessionId });
          stopped = true;
        }
        await Task.Delay(250);
      }
    } catch (Exception e) {
      logger.LogWarning(e, "attach {SessionId} failed", sessionId);
      error = e.Message;
    }
    await connection.Send(new JsonObject { ["type"] = "attached", ["sessionId"] = sessionId, ["error"] = error });
  }

  static async Task Call(HostConnection connection, JsonElement message, ILogger logger) {
    var reqId = message.GetProperty("reqId").GetString();
    var reply = new JsonObject { ["type"] = "reply", ["reqId"] = reqId };
    try {
      var method = message.GetProperty("method").GetString() ?? "";
      var args = message.TryGetProperty("params", out var p) ? p : default;
      reply["ok"] = true;
      reply["data"] = method.StartsWith("widget.") ? await WidgetCalls.Handle(connection, method, args)
        : method.StartsWith("agent.") ? await AgentCalls.Handle(connection, method, args)
        : throw new Plugins.HttpError(400, $"unknown call {method}");
    } catch (Plugins.HttpError e) {
      reply["ok"] = false;
      reply["error"] = e.Message;
    } catch (Exception e) {
      logger.LogError(e, "call from host {HostId} failed", connection.host.id);
      reply["ok"] = false;
      reply["error"] = "server error";
    }
    try {
      await connection.Send(reply);
    } catch (Exception) {
      // the host is gone; it fails its waiting call itself
    }
  }

  static async Task Dispatch(HostConnection connection, JsonElement message, ILogger logger) {
    var userId = connection.userId;
    switch (message.GetProperty("type").GetString()) {
      case "session": {
        var info = message.GetProperty("session");
        var readOnly = info.TryGetProperty("readOnly", out var ro) && ro.GetBoolean();
        var session = ToSession(connection.host.id, info);
        // A terminal pi opened on a session the daemon's pi is running: pi read the file once and won't
        // see that pi's later writes. Web prompts stay with the daemon's pi until /pimux attach.
        if (connection.managedBy == null && HostHub.Get(userId, session.id) is { } running
            && running.connection != connection && running.connection.managedBy != null) {
          await connection.Send(new JsonObject { ["type"] = "background", ["sessionId"] = session.id });
          break;
        }
        // A name given on the web while pi was closed: keep it and hand it to pi (pi's own name wins).
        var adoptName = session.name == null ? (await Session.Get(userId, session.id))?.name : null;
        if (adoptName != null) {
          session = session with { name = adoptName };
        }
        await Session.Upsert(userId, session);
        // Opened again in pi: a hidden session is back in the lists.
        if (await HiddenSession.Remove(userId, session.id)) {
          PublishHost(connection.host.id, "session", session.id);
        }
        var live = HostHub.Attach(connection, session, readOnly);
        if (message.TryGetProperty("state", out var state)) {
          live.state = state.Deserialize<LiveState>(JsonSerializerOptions.Web)!;
        }
        // Sent before `known`, so the plugin's first state report already carries the name.
        // Fire and forget: awaiting the result here would block this receive loop.
        if (adoptName != null && !readOnly) {
          await connection.Send(new JsonObject {
            ["type"] = "setName",
            ["reqId"] = Database.NewId(),
            ["sessionId"] = session.id,
            ["name"] = adoptName,
          });
        }

        var known = new JsonArray((await Entry.ListIds(userId, session.id)).Select(id => (JsonNode?)id).ToArray());
        await connection.Send(new JsonObject { ["type"] = "known", ["sessionId"] = session.id, ["entryIds"] = known });
        await PublishState(userId, session.id);
        break;
      }
      case "entries": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        if (!connection.sessionIds.ContainsKey(sessionId)) {
          break;
        }
        var topic = Events.SessionTopic(userId, sessionId);
        var any = false;
        foreach (var entry in message.GetProperty("entries").EnumerateArray()) {
          var stored = await Artifact.ExtractImages(userId, sessionId, entry);
          var seq = await Entry.Insert(userId, sessionId, stored);
          if (seq != null) {
            any = true;
            HostHub.Get(userId, sessionId)?.Used();
            if (HostHub.Get(userId, sessionId) is { } started && started.connection == connection) {
              if (Plugins.Notifier.RunTrigger(stored) is { } bySubagent) {
                started.subagentRun = bySubagent;
              }
            }
            if (stored.TryGetProperty("message", out var m) && HostHub.Get(userId, sessionId) is { } owner && owner.connection == connection) {
              if (m.TryGetProperty("stopReason", out var stop) && stop.GetString() == "error") {
                Plugins.Notifier.OnError(owner, m.TryGetProperty("errorMessage", out var em) ? em.GetString() : null, logger);
              }
              if (Plugins.Notifier.ReplyText(m) is { } reply) {
                owner.lastReply = reply;
              }
            }
            Events.Publish(topic, new SseEvent("entry", $"{{\"seq\":{seq},\"entry\":{stored.GetRawText()}}}", seq));
          }
        }
        if (any) {
          await Session.Touch(userId, sessionId);
          PublishHost(connection.host.id, "session", sessionId);
        }
        break;
      }
      case "state": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        var live = HostHub.Get(userId, sessionId);
        if (live == null || live.connection != connection) {
          break;
        }
        var previous = live.state;
        var reported = message.GetProperty("state").Deserialize<LiveState>(JsonSerializerOptions.Web)!;
        live.state = reported with {
          statuses = HostHub.ClipStatuses(reported.statuses),
          branch = reported.branch?[..Math.Min(reported.branch.Length, 200)],
        };
        Plugins.Notifier.OnState(live, previous, logger);
        HostHub.KeepBranch(userId, sessionId, live.state.branch);
        if (live.state.busy || previous.busy) {
          live.Used();
        }
        if (previous.waitingUi != null && live.state.waitingUi == null) {
          live.uiRequest = null;
        }

        var info = live.info with {
          leafId = message.TryGetProperty("leafId", out var leaf) ? leaf.GetString() : live.info.leafId,
          model = message.TryGetProperty("model", out var model) ? model.GetString() : live.info.model,
          thinking = message.TryGetProperty("thinking", out var thinking) ? thinking.GetString() : live.info.thinking,
          name = message.TryGetProperty("name", out var name) ? name.GetString() : live.info.name,
          title = message.TryGetProperty("title", out var title) ? title.GetString() : live.info.title,
        };
        if (info != live.info) {
          live.info = info;
          await Session.Upsert(userId, info);
        }
        await PublishState(userId, sessionId);
        break;
      }
      case "delta": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        if (connection.sessionIds.ContainsKey(sessionId)) {
          Events.Publish(Events.SessionTopic(userId, sessionId), new SseEvent("delta", message.GetRawText()));
        }
        break;
      }
      case "call": {
        // Off the receive loop (D17): a call may take a while (an upload of a large widget).
        _ = Call(connection, message.Clone(), logger);
        break;
      }
      case "sync": {
        // A long pass of host requests: never on this receive loop (D17).
        if (connection.daemon) {
          _ = DiskSync.Run(connection, logger);
        }
        break;
      }
      case "attach": {
        // It waits for a run to end: never on this receive loop (D17).
        _ = Attach(connection, message.GetProperty("sessionId").GetString()!, logger);
        break;
      }
      case "ended": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        if (HostHub.Detach(connection, sessionId)) {
          await Session.SetStatus(userId, sessionId, Session.OFFLINE);
          await PublishState(userId, sessionId);
        }
        break;
      }
      case "ui_request": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        var request = message.GetProperty("request").Clone();
        var live = HostHub.Get(userId, sessionId);
        if (live != null && IsDaemonOf(connection, live)) {
          live.uiRequest = request;
          await PublishState(userId, sessionId);
        } else if (live == null && connection.daemon) {
          HostHub.HoldUiRequest(userId, sessionId, request);
        }
        break;
      }
      case "ui_closed": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        var live = HostHub.Get(userId, sessionId);
        if (live == null && connection.daemon) {
          HostHub.ReleaseUiRequest(userId, sessionId);
        } else if (live != null && IsDaemonOf(connection, live)
          && live.uiRequest?.GetProperty("id").GetString() == message.GetProperty("requestId").GetString()) {
          live.uiRequest = null;
          await PublishState(userId, live.info.id);
        }
        break;
      }
      case "statuses": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        // Only a daemon. Kept even before the session's pi has connected (its first statuses come early); a running
        // session someone else's daemon runs is not this one's to describe.
        var live = HostHub.Get(userId, sessionId);
        if (!connection.daemon || (live != null && !IsDaemonOf(connection, live))) {
          break;
        }
        var statuses = message.GetProperty("statuses").Deserialize<Dictionary<string, string>>() ?? [];
        HostHub.SetRpcStatuses(userId, sessionId, HostHub.ClipStatuses(statuses)!);
        await PublishState(userId, sessionId);
        break;
      }
      // An extension's ctx.ui.notify: to whoever has the session open, not stored (pi keeps it out of the session too).
      case "notify": {
        var sessionId = message.GetProperty("sessionId").GetString()!;
        if (HostHub.Get(userId, sessionId) is not { } live || live.connection != connection) {
          break;
        }
        var text = message.TryGetProperty("message", out var m) ? m.GetString() ?? "" : "";
        var level = message.TryGetProperty("level", out var l) && l.GetString() is "warning" or "error" ? l.GetString() : "info";
        Events.Publish(Events.SessionTopic(userId, sessionId), new SseEvent("notify", new JsonObject {
          ["message"] = text[..Math.Min(text.Length, 2000)],
          ["level"] = level,
        }.ToJsonString()));
        break;
      }
      case "result":
        connection.Resolve(message);
        break;
    }
  }

  static bool IsDaemonOf(HostConnection connection, LiveSession live) =>
    connection.daemon && live.connection.managedBy == connection.processId && live.connection.host.id == connection.host.id;

  public static Session ToSession(string hostId, JsonElement info) {
    string? Str(string name) => info.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
    return new Session(
      Str("id") ?? throw new InvalidDataException("session without id"),
      hostId,
      Str("parentSessionId"),
      Str("runId"),
      Session.LIVE,
      Str("model"),
      Str("thinking"),
      Str("leafId"),
      Str("name"),
      Str("title"),
      Str("cwd") ?? "",
      info.TryGetProperty("createdAt", out var c) && c.TryGetDateTime(out var created) ? created.ToUniversalTime() : DateTime.UtcNow,
      DateTime.UtcNow
    );
  }

  public static async Task PublishState(string userId, string sessionId) {
    var live = HostHub.Get(userId, sessionId);
    var session = live?.info ?? await Session.Get(userId, sessionId);
    if (session == null) {
      return;
    }
    Events.Publish(Events.SessionTopic(userId, sessionId), new SseEvent("state", HostHub.StateJson(userId, live, session.Value).ToJsonString()));
    PublishHost(session.Value.hostId, "session", sessionId);
  }

  // Overview lists only need a nudge to refetch.
  public static void PublishHost(string hostId, string kind, string? sessionId, string? widgetId = null) {
    Events.Publish(Events.HostTopic(hostId), new SseEvent("changed", JsonSerializer.Serialize(new { kind, hostId, sessionId, widgetId })));
  }

  static async Task<JsonDocument?> Receive(WebSocket socket, CancellationToken ct) {
    using var buffer = new MemoryStream();
    var chunk = new byte[64 * 1024];
    while (true) {
      var result = await socket.ReceiveAsync(chunk, ct);
      if (result.MessageType == WebSocketMessageType.Close) {
        return null;
      }
      buffer.Write(chunk, 0, result.Count);
      if (buffer.Length > MAX_FRAME_BYTES) {
        await socket.CloseAsync(WebSocketCloseStatus.MessageTooBig, "frame too large", ct);
        return null;
      }
      if (result.EndOfMessage) {
        buffer.Position = 0;
        return await JsonDocument.ParseAsync(buffer, cancellationToken: ct);
      }
    }
  }
}
