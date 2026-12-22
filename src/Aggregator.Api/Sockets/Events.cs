using System.Collections.Concurrent;
using System.Threading.Channels;

namespace Aggregator.Sockets;

public record SseEvent(string name, string data, long? id = null);

// In-process pub/sub feeding the browser SSE streams.
// Topics: Events.SessionTopic(owner, session) for one transcript, Events.HostTopic(host) for overview lists.
public static class Events {
  static readonly ConcurrentDictionary<string, ConcurrentDictionary<Channel<SseEvent>, byte>> topics = new();

  public static string SessionTopic(string userId, string sessionId) => $"session:{userId}/{sessionId}";
  public static string HostTopic(string hostId) => $"host:{hostId}";
  // One person's pages: what is meant for their browser alone (code to run in a widget frame they have open).
  public static string UserTopic(string userId) => $"user:{userId}";

  public static Channel<SseEvent> Subscribe(params string[] topicNames) {
    // Bounded + drop: one slow phone must not grow server memory; it resyncs on reconnect.
    var channel = Channel.CreateBounded<SseEvent>(new BoundedChannelOptions(2048) { FullMode = BoundedChannelFullMode.DropOldest });
    foreach (var topic in topicNames) {
      topics.GetOrAdd(topic, _ => new()).TryAdd(channel, 0);
    }
    return channel;
  }

  public static void Unsubscribe(Channel<SseEvent> channel, params string[] topicNames) {
    foreach (var topic in topicNames) {
      if (topics.TryGetValue(topic, out var subscribers)) {
        subscribers.TryRemove(channel, out _);
        if (subscribers.IsEmpty) {
          topics.TryRemove(topic, out _);
        }
      }
    }
  }

  public static void Publish(string topic, SseEvent e) {
    if (!topics.TryGetValue(topic, out var subscribers)) {
      return;
    }
    foreach (var channel in subscribers.Keys) {
      channel.Writer.TryWrite(e);
    }
  }

  public static bool HasSubscribers(string topic) => topics.TryGetValue(topic, out var s) && !s.IsEmpty;

  // Checked on every heartbeat, so an unshared or disabled user stops receiving within one interval.
  public static async Task Stream(HttpContext context, Channel<SseEvent> channel, Func<SseEvent, bool>? filter = null, Func<Task<bool>>? stillAllowed = null) {
    var ct = context.RequestAborted;
    using var heartbeat = new PeriodicTimer(TimeSpan.FromSeconds(20));
    var reading = channel.Reader.WaitToReadAsync(ct).AsTask();
    var ticking = heartbeat.WaitForNextTickAsync(ct).AsTask();

    while (!ct.IsCancellationRequested) {
      var done = await Task.WhenAny(reading, ticking);
      if (done == ticking) {
        if (!await User.IsActive(context.User.UserId()) || (stillAllowed != null && !await stillAllowed())) {
          return;
        }
        await context.Response.WriteAsync(": ping\n\n", ct);
        await context.Response.Body.FlushAsync(ct);
        ticking = heartbeat.WaitForNextTickAsync(ct).AsTask();
        continue;
      }
      if (!await reading) {
        return;
      }
      while (channel.Reader.TryRead(out var e)) {
        if (filter == null || filter(e)) {
          await Write(context, e);
        }
      }
      await context.Response.Body.FlushAsync(ct);
      reading = channel.Reader.WaitToReadAsync(ct).AsTask();
    }
  }

  public static void Begin(HttpContext context) {
    context.Response.Headers.ContentType = "text/event-stream";
    context.Response.Headers.CacheControl = "no-cache";
    context.Response.Headers["X-Accel-Buffering"] = "no";
  }

  public static async Task Write(HttpContext context, SseEvent e) {
    var id = e.id.HasValue ? $"id: {e.id}\n" : "";
    await context.Response.WriteAsync($"{id}event: {e.name}\ndata: {e.data}\n\n", context.RequestAborted);
  }
}
