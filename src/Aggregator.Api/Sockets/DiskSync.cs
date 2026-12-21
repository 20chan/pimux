using System.Collections.Concurrent;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// Copies the sessions only on a machine's disk into the server, so they stay readable while it is
// off. The host daemon asks for a pass after connecting and every few minutes (PI_AGG_SYNC=0 off).
public static class DiskSync {
  static readonly ConcurrentDictionary<string, byte> running = new();

  public static async Task Run(HostConnection daemon, ILogger logger) {
    var host = daemon.host;
    if (!running.TryAdd(host.id, 0)) {
      return;
    }
    try {
      var list = await daemon.Request(new JsonObject { ["type"] = "listResumable" }, TimeSpan.FromMinutes(2));
      var hidden = await HiddenSession.Ids(host.userId);
      var cutoff = await RetentionJob.GetDays() is { } days ? DateTime.UtcNow.AddDays(-days) : DateTime.MinValue;
      var synced = 0;
      foreach (var s in list.EnumerateArray()) {
        if (HostHub.Daemon(host.id) != daemon) {
          break;
        }
        var id = s.GetProperty("id").GetString()!;
        var lastEntryId = s.TryGetProperty("lastEntryId", out var l) ? l.GetString() : null;
        // Running sessions are mirrored live; old ones would be deleted again by retention.
        if (lastEntryId == null || hidden.Contains(id) || HostHub.Get(host.userId, id) != null
            || (s.GetProperty("modifiedAt").TryGetDateTime(out var modified) && modified.ToUniversalTime() < cutoff)) {
          continue;
        }
        // pi only appends to a session file: with its last entry stored, nothing is missing.
        if (await Entry.Has(host.userId, id, lastEntryId)) {
          continue;
        }
        try {
          await SessionImport.Run(daemon, host, s.GetProperty("file").GetString()!);
          HostSocket.PublishHost(host.id, "session", id);
          synced++;
        } catch (Exception e) {
          logger.LogWarning("disk sync of {SessionId} on {Host} failed: {Error}", id, host.name, e.Message);
        }
      }
      if (synced > 0) {
        logger.LogInformation("disk sync on {Host}: {Count} sessions copied or caught up", host.name, synced);
      }
    } catch (Exception e) {
      logger.LogWarning("disk sync on {Host} failed: {Error}", host.name, e.Message);
    } finally {
      running.TryRemove(host.id, out _);
    }
  }
}
