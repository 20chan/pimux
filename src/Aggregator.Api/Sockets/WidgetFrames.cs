using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// The widget frames open in browsers right now, in memory only (a restart forgets them; pages report again within a
// heartbeat). Each loaded frame has an id the page makes; its first report claims it for that person and widget, and
// only they report on it again. From the frames: presence (who has a widget open, each with a live value; published
// to the host's viewers), the agents' `widget_frames`, and `widget_run`: code sent to one frame's page alone (the
// viewer's own topic), answered through `Answer`.
public static class WidgetFrames {
  public const int VALUE_MAX = 4096;
  public const int CODE_MAX = 64 * 1024;
  public const int ANSWER_MAX = 1024 * 1024;
  public const int WAIT_DEFAULT_MS = 10_000;
  public const int WAIT_MAX_MS = 60_000;
  // A page reports every 15 s; a frame not heard from for this long is closed (a tab gone without saying so).
  static readonly TimeSpan STALE = TimeSpan.FromSeconds(45);

  class Frame {
    public required string id, widgetId, hostId, userId, name;
    public required DateTime since;
    public DateTime seen;
    public int version;
    public bool visible;
    public string? value;
    public string? sessionId;
    public readonly ConcurrentDictionary<string, TaskCompletionSource<JsonNode?>> asks = new();
  }

  static readonly ConcurrentDictionary<string, Frame> frames = new();
  // person/frame → when it closed. A tab going away sends its last report and its close together; a report arriving
  // after the close must not open it again (frame ids are never reused: a page makes a new one each load).
  static readonly ConcurrentDictionary<string, DateTime> closed = new();
  static readonly Timer sweeper = new(_ => Sweep(), null, TimeSpan.FromSeconds(15), TimeSpan.FromSeconds(15));

  public record struct Person(string frame, string person, string name, DateTime since, bool visible, int version,
    JsonNode? value);

  public static Person[] People(string widgetId) => frames.Values
    .Where(f => f.widgetId == widgetId)
    .OrderBy(f => f.since)
    .Select(f => new Person(f.id, f.userId, f.name, f.since, f.visible, f.version,
      f.value == null ? null : JsonNode.Parse(f.value)))
    .ToArray();

  // A frame says it is open (again): its version, whether it is in front, its live value, the session it is shown in.
  public static Person[] Report(Host host, string widgetId, string frameId, string userId, string name, int version,
      bool visible, string? value, string? sessionId) {
    if (frameId.Length is 0 or > 64) {
      throw new HttpError(400, "frame ids are 1-64 characters");
    }
    if (value != null) {
      if (value.Length > VALUE_MAX) {
        throw new HttpError(413, $"a live value is at most {VALUE_MAX} characters of JSON");
      }
      try {
        JsonNode.Parse(value);
      } catch (JsonException) {
        throw new HttpError(400, "the live value is not JSON");
      }
    }
    if (closed.ContainsKey($"{userId}/{frameId}")) {
      throw new HttpError(410, "that frame closed");
    }
    var now = DateTime.UtcNow;
    var frame = frames.GetOrAdd(frameId, id => new Frame {
      id = id, widgetId = widgetId, hostId = host.id, userId = userId, name = name, since = now, seen = now,
    });
    if (frame.userId != userId || frame.widgetId != widgetId) {
      throw new HttpError(409, "that frame id is someone else's");
    }
    var changed = frame.version != version || frame.visible != visible || frame.value != value || frame.seen == frame.since;
    frame.seen = now;
    frame.version = version;
    frame.visible = visible;
    frame.value = value;
    frame.sessionId = sessionId;
    if (changed) {
      Publish(frame.hostId, widgetId);
    }
    return People(widgetId);
  }

  public static void Close(string widgetId, string frameId, string userId) {
    closed[$"{userId}/{frameId}"] = DateTime.UtcNow;
    if (frames.TryGetValue(frameId, out var frame) && frame.userId == userId && frame.widgetId == widgetId) {
      Remove(frame);
    }
  }

  // Runs `code` (the body of an async function) in one open frame of the widget, on that person's screen only.
  public static async Task<JsonNode?> Run(string widgetId, string frameId, string code, int waitMs) {
    if (!frames.TryGetValue(frameId, out var frame) || frame.widgetId != widgetId) {
      throw new HttpError(404, "no such open frame of this widget (widget_frames lists them)");
    }
    if (code.Length is 0 or > CODE_MAX) {
      throw new HttpError(400, $"code is 1-{CODE_MAX} characters");
    }
    var askId = Database.NewId();
    var answer = new TaskCompletionSource<JsonNode?>(TaskCreationOptions.RunContinuationsAsynchronously);
    frame.asks[askId] = answer;
    try {
      Events.Publish(Events.UserTopic(frame.userId), new SseEvent("widget-run",
        JsonSerializer.Serialize(new { widgetId, frame = frameId, askId, code })));
      return await answer.Task.WaitAsync(TimeSpan.FromMilliseconds(Math.Clamp(waitMs, 1, WAIT_MAX_MS)));
    } catch (TimeoutException) {
      throw new HttpError(504, "the frame didn't answer in time (a tab asleep or in the background)");
    } finally {
      frame.asks.TryRemove(askId, out _);
    }
  }

  public static void Answer(string widgetId, string frameId, string userId, string askId, bool ok, string? json,
      string? error) {
    if (!frames.TryGetValue(frameId, out var frame) || frame.userId != userId || frame.widgetId != widgetId
        || !frame.asks.TryGetValue(askId, out var answer)) {
      return;
    }
    if (!ok) {
      answer.TrySetException(new HttpError(422, $"the code threw: {error}"));
    } else if (json != null && json.Length > ANSWER_MAX) {
      answer.TrySetException(new HttpError(413, $"the answer is more than {ANSWER_MAX} characters of JSON"));
    } else {
      try {
        answer.TrySetResult(json == null ? null : JsonNode.Parse(json));
      } catch (JsonException) {
        answer.TrySetException(new HttpError(422, "the answer is not JSON"));
      }
    }
  }

  static void Remove(Frame frame) {
    if (!frames.TryRemove(frame.id, out _)) {
      return;
    }
    foreach (var ask in frame.asks.Values) {
      ask.TrySetException(new HttpError(410, "the frame closed"));
    }
    Publish(frame.hostId, frame.widgetId);
  }

  static void Sweep() {
    var cutoff = DateTime.UtcNow - STALE;
    foreach (var frame in frames.Values.Where(f => f.seen < cutoff).ToArray()) {
      Remove(frame);
    }
    foreach (var (key, at) in closed) {
      if (at < cutoff) {
        closed.TryRemove(key, out _);
      }
    }
  }

  // To everyone who sees the host: who has the widget open now.
  static void Publish(string hostId, string widgetId) =>
    Events.Publish(Events.HostTopic(hostId), new SseEvent("presence",
      JsonSerializer.Serialize(new { hostId, widgetId, people = People(widgetId) }, JsonSerializerOptions.Web)));
}
