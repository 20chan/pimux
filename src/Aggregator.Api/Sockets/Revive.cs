using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// A prompt to an offline session starts pi on it again through the host daemon, then waits for the
// new process to connect. Concurrent prompts share one start: two pi on one session file diverge.
// warm: started only because its page is open (IdleStop stops it sooner while nothing is sent).
public static class Revive {
  static readonly ConcurrentDictionary<string, Lazy<Task<LiveSession>>> starting = new();

  public static async Task<LiveSession> Live(Host host, Session session, string actorId, bool force, bool warm = false) {
    if (HostHub.Get(host.userId, session.id) is { } live) {
      return live;
    }
    if (session.parentSessionId != null) {
      throw new HttpError(409, "subagent sessions are read-only");
    }

    var key = $"{host.userId}/{session.id}";
    var start = starting.GetOrAdd(key, _ => new(() => Start(host, session, actorId, force, warm)));
    try {
      return await start.Value;
    } finally {
      starting.TryRemove(new(key, start));
    }
  }

  static async Task<LiveSession> Start(Host host, Session session, string actorId, bool force, bool warm) {
    var daemon = HostHub.Daemon(host.id)
      ?? throw new HttpError(409, $"pi is not running for this session, and {host.name} has no host daemon to start it");

    var resumable = await daemon.Request(new JsonObject { ["type"] = "listResumable" });
    var file = resumable.EnumerateArray()
      .Where(s => s.GetProperty("id").GetString() == session.id)
      .Select(s => s.GetProperty("file").GetString())
      .FirstOrDefault();
    if (file == null) {
      throw new HttpError(409, $"the session file is no longer on {host.name}");
    }

    await Audit.Add(actorId, host.id, session.id, warm ? "resume.warm" : force ? "resume.force" : "resume");
    await daemon.Request(new JsonObject {
      ["type"] = "spawn",
      ["cwd"] = session.cwd,
      ["sessionFile"] = file,
      ["force"] = force,
    }, TimeSpan.FromSeconds(90));

    // spawn returns once pi is up; its plugin connects to us separately, right after.
    for (var i = 0; i < 120; i++) {
      if (HostHub.Get(host.userId, session.id) is { } live) {
        live.warm = warm;
        _ = IdleStop.Cap(host.userId, host.id);
        return live;
      }
      await Task.Delay(250);
    }
    throw new HttpError(504, "pi started on the host but did not connect");
  }
}
