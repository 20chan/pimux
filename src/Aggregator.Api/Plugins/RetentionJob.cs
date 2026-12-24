using System.Text;
using Aggregator.Sockets;

namespace Aggregator.Plugins;

// One server-wide policy, set by admins. null = keep forever (the default).
public static class RetentionJob {
  public static async Task<int?> GetDays() =>
    await Kv.Get(Migrations.RETENTION_KEY) is { } value ? int.Parse(Encoding.UTF8.GetString(value)) : null;

  public static Task SetDays(int? days) =>
    Kv.Set(Migrations.RETENTION_KEY, days == null ? null : Encoding.UTF8.GetBytes(days.Value.ToString()));

  // Hourly, whatever the retention: uploads a composer never sent, after a day.
  public static async Task CleanUnsentUploads() {
    var before = DateTime.UtcNow.AddDays(-1);
    foreach (var user in await User.List()) {
      await Artifact.DeleteStaleUnsent(user.id, before);
    }
  }

  public static async Task Run() {
    if (await GetDays() is not { } days) {
      return;
    }

    var cutoff = DateTime.UtcNow.AddDays(-days);
    foreach (var user in await User.List()) {
      foreach (var sessionId in await Session.ListIdsOlderThan(user.id, cutoff)) {
        if (HostHub.Get(user.id, sessionId) != null) {
          continue;
        }
        Artifact.DeleteFiles(user.id, await Session.Delete(user.id, sessionId));
      }
    }
  }
}
