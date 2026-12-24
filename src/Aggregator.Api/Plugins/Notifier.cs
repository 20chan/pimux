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
      Send(live, "done", live.lastReply ?? "finished", logger);
    }
  }

  public static void OnError(LiveSession live, string? error, ILogger logger) {
    if (!live.readOnly) {
      Send(live, "error", error ?? "the run failed", logger);
    }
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

  static void Send(LiveSession live, string what, string body, ILogger logger) {
    var host = live.connection.host;
    var label = live.info.name ?? live.info.title ?? live.info.cwd;
    var payload = new WebPush.Payload(
      $"{what}: {Clip(label, 60)}",
      $"{host.name}: {Clip(body, BODY_CHARS)}",
      $"/s/{host.id}/{live.info.id}",
      live.info.id);
    _ = Task.Run(() => WebPush.SendToUser(live.userId, payload, logger));
  }

  static string Clip(string text, int max) => text.Length > max ? text[..max] + "…" : text;
}
