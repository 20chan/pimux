using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// Stops pi that a host daemon runs once they sit idle, by the owner's limits (settings): warmMinutes after one only
// started by opening its page, idleMinutes after one did work, and at most maxIdle idle ones per machine (the least
// recently used go first). Terminal pi are never touched, nor one that works, has a queue or dialog, has a working
// subagent, or that someone has open. A stopped session starts again on its next prompt or open.
public static class IdleStop {
  static ILogger? logger;

  public static void Init(ILogger log) => logger = log;

  // Every minute.
  public static async Task Sweep() {
    var now = DateTime.UtcNow;
    foreach (var live in HostHub.All.Where(l => !Stoppable(l) && Managed(l))) {
      // Open or working: the idle time counts from when that ends.
      live.usedAt = now;
    }
    foreach (var user in HostHub.All.Where(Stoppable).GroupBy(l => l.userId)) {
      var limits = await User.GetIdle(user.Key);
      foreach (var live in user) {
        var minutes = live.warm ? limits.warmMinutes : limits.idleMinutes;
        if (minutes > 0 && now - live.usedAt > TimeSpan.FromMinutes(minutes)) {
          await Stop(live, live.warm ? "stop.warm" : "stop.idle");
        }
      }
      foreach (var hostId in user.Select(l => l.connection.host.id).Distinct()) {
        await Cap(user.Key, hostId);
      }
    }
  }

  // A machine keeps at most maxIdle idle daemon-run pi: past that, the least recently used that nobody has open stop.
  public static async Task Cap(string userId, string hostId) {
    try {
      var max = (await User.GetIdle(userId)).maxIdle;
      if (max <= 0) {
        return;
      }
      var idle = HostHub.All.Where(l => l.userId == userId && l.connection.host.id == hostId && Managed(l) && Idle(l)).ToList();
      foreach (var live in idle.Where(Stoppable).OrderBy(l => l.usedAt).Take(idle.Count - max)) {
        await Stop(live, "stop.max");
      }
    } catch (Exception e) {
      logger?.LogWarning(e, "idle cap for host {Host}", hostId);
    }
  }

  static bool Managed(LiveSession live) => live.connection.managedBy != null && !live.readOnly;

  public static bool Idle(LiveSession live) =>
    live.state is { busy: false, pending: false, waitingUi: null } && (live.state.queue?.Length ?? 0) == 0 && live.uiRequest == null
    && !HostHub.All.Any(c => c.userId == live.userId && c.info.parentSessionId == live.info.id && c.state.busy);

  static bool Stoppable(LiveSession live) =>
    Managed(live) && Idle(live) && !Events.HasSubscribers(Events.SessionTopic(live.userId, live.info.id));

  // For an action that needs pi closed (hiding, deleting the mirror): a pi its daemon runs is stopped while idle, and
  // this returns once it is gone; a working one or a terminal one is refused. Nothing to do when pi isn't running.
  public static async Task StopFor(string userId, string sessionId, string why) {
    if (HostHub.Get(userId, sessionId) is not { } live) {
      return;
    }
    if (live.readOnly || live.connection.managedBy == null) {
      throw new HttpError(409, "pi runs this session in a terminal: close it there first");
    }
    if (!Idle(live)) {
      throw new HttpError(409, "pi is working on this session: try again once it is done");
    }
    var daemon = HostHub.DaemonOf(live.connection) ?? throw new HttpError(409, "the host daemon is not connected");
    await daemon.Request(new JsonObject { ["type"] = "stop", ["sessionId"] = sessionId });
    await Audit.Add(userId, live.connection.host.id, sessionId, why);
    // Its socket closes as pi exits; acting before would race the session's last state.
    for (var i = 0; i < 100 && HostHub.Get(userId, sessionId) != null; i++) {
      await Task.Delay(100);
    }
  }

  // shortcut: a prompt arriving between this check and the stop goes to a pi that is exiting and fails; it is sent from
  // a page that is open (which keeps pi up) or by an agent, so rare. Upgrade: hold Revive's start lock while stopping.
  static async Task Stop(LiveSession live, string why) {
    if (HostHub.DaemonOf(live.connection) is not { } daemon) {
      return;
    }
    try {
      await daemon.Request(new JsonObject { ["type"] = "stop", ["sessionId"] = live.info.id });
      await Audit.Add(live.userId, live.connection.host.id, live.info.id, why);
      logger?.LogInformation("{Why}: session {Session}", why, live.info.id);
    } catch (Exception e) {
      logger?.LogWarning(e, "stopping idle session {Session}", live.info.id);
    }
  }
}
