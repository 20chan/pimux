using System.Text.Json;
using Aggregator.Sockets;

namespace Aggregator.Plugins;

// Phone notifications: titled with the session, so a list of them reads like the session list.
public static class Notifier {
  const int BODY_CHARS = 160;

  public static void OnState(LiveSession live, LiveState previous, ILogger logger) {
    if (live.readOnly) {
      return;
    }
    if (previous.waitingUi == null && live.state.waitingUi != null) {
      Send(live, "needs input", live.state.waitingUi.title ?? "pi is waiting for an answer", logger);
    } else if (previous.busy && !live.state.busy && !live.state.pending) {
      Send(live, "done", live.lastReply ?? "finished", logger, live.subagentRun);
    }
  }

  public static void OnError(LiveSession live, string? error, ILogger logger) {
    // pi compacts and goes on by itself after the provider's "prompt is too long".
    if (!live.readOnly && error?.Contains("prompt is too long", StringComparison.OrdinalIgnoreCase) != true) {
      Send(live, "error", error ?? "the run failed", logger, live.subagentRun);
    }
  }

  /// <summary>
  /// What starts a run, from an entry: true for a pi-subagents result waking the session (its custom message), false
  /// for a prompt; null for anything else.
  /// </summary>
  public static bool? RunTrigger(JsonElement entry) {
    var type = entry.TryGetProperty("type", out var t) ? t.GetString() : null;
    if (type == "custom_message") {
      return entry.TryGetProperty("customType", out var c) && c.GetString() is { } custom
        && custom.StartsWith("subagent-") && custom.EndsWith("notify") ? true : null;
    }
    return type == "message" && entry.TryGetProperty("message", out var m)
      && m.TryGetProperty("role", out var r) && r.GetString() == "user" ? false : null;
  }

  /// <summary>Text of an assistant message, whitespace collapsed; null for anything else.</summary>
  public static string? ReplyText(JsonElement message) {
    if (!message.TryGetProperty("role", out var role) || role.GetString() != "assistant"
      || !message.TryGetProperty("content", out var content) || content.ValueKind != JsonValueKind.Array) {
      return null;
    }
    var text = string.Join(' ', content.EnumerateArray()
      .Where(b => b.TryGetProperty("type", out var t) && t.GetString() == "text")
      .Select(b => b.GetProperty("text").GetString()));
    text = string.Join(' ', text.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
    return text.Length == 0 ? null : text;
  }

  static void Send(LiveSession live, string what, string body, ILogger logger, bool bySubagent = false) {
    var host = live.connection.host;
    var label = live.info.name ?? live.info.title ?? live.info.cwd;
    var payload = new WebPush.Payload(
      $"{what}: {Clip(label, 60)}",
      $"{host.name}: {Clip(body, BODY_CHARS)}",
      $"/s/{host.id}/{live.info.id}",
      live.info.id);
    _ = Task.Run(async () => {
      if (bySubagent && await Session.MutesSubagents(live.userId, live.info.id)) {
        return;
      }
      await WebPush.SendToUser(live.userId, payload, logger);
    });
  }

  static string Clip(string text, int max) => text.Length > max ? text[..max] + "…" : text;
}
