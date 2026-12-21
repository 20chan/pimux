using System.Text.Json;
using System.Text.Json.Nodes;

namespace Aggregator.Sockets;

// Copies a session file from the host daemon into the server without starting pi (it shows as
// offline). Pages keep each frame small; entries already stored are skipped (INSERT OR IGNORE), so
// importing a session again only adds what is new on disk.
public static class SessionImport {
  public static async Task<string> Run(HostConnection daemon, Host host, string file) {
    Task<JsonElement> ReadPage(long start) => daemon.Request(new JsonObject {
      ["type"] = "readSession",
      ["file"] = file,
      ["start"] = start,
    }, TimeSpan.FromSeconds(60));

    var page = await ReadPage(0);
    var session = HostSocket.ToSession(host.id, page.GetProperty("session")) with { status = Session.OFFLINE };
    if (HostHub.Get(host.userId, session.id) != null) {
      return session.id;
    }

    var existing = await Session.Get(host.userId, session.id);
    // A name given on the web while pi was closed isn't in the file.
    session = session with { name = session.name ?? existing?.name };
    try {
      await Session.Upsert(host.userId, session);
      JsonElement? last = null;
      while (true) {
        foreach (var entry in page.GetProperty("entries").EnumerateArray()) {
          await Entry.Insert(host.userId, session.id, await Artifact.ExtractImages(host.userId, session.id, entry));
          last = entry;
        }
        // No `next`: the last page, or a daemon from before paging that sent everything at once.
        if (!page.TryGetProperty("next", out var next) || next.ValueKind != JsonValueKind.Number) {
          break;
        }
        page = await ReadPage(next.GetInt64());
      }
      var lastActivity = last is { } l && l.TryGetProperty("timestamp", out var ts) && ts.TryGetDateTime(out var t)
        ? t.ToUniversalTime()
        : DateTime.UtcNow;
      await Session.Upsert(host.userId, session, lastActivity);
    } catch when (existing == null) {
      // A half-imported session would look complete in the lists; the next try starts over.
      Artifact.DeleteFiles(host.userId, await Session.Delete(host.userId, session.id));
      throw;
    }
    return session.id;
  }
}
