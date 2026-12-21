namespace Aggregator;

// Storage used on the server. Hosts and sessions: the stored transcript (encrypted entries) plus
// images and files. A whole account: its database and file directory as they sit on disk, which
// also counts indexes and free pages, so it is more than the sum of its hosts.
public static class Usage {
  public record struct HostUsage(string hostId, long sessions, long bytes);

  // Hidden sessions count: they are still stored.
  public static async Task<HostUsage[]> ByHost(string userId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    // length() of a blob reads its size from the record header, not the blob itself.
    command.CommandText = @"SELECT s.hostId, COUNT(*),
        COALESCE(SUM((SELECT SUM(length(e.enc)) FROM entry e WHERE e.sessionId = s.id)), 0)
          + COALESCE(SUM((SELECT SUM(a.size) FROM artifact a WHERE a.sessionId = s.id)), 0)
      FROM session s GROUP BY s.hostId";

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<HostUsage>();
    while (reader.Read()) {
      result.Add(new(reader.GetString(0), reader.GetInt64(1), reader.GetInt64(2)));
    }
    return result.ToArray();
  }

  // A session with its subagent children, which are stored and deleted with it.
  public static async Task<long> OfSession(string userId, string sessionId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = @"WITH RECURSIVE tree(id) AS (
        SELECT $id UNION SELECT s.id FROM session s JOIN tree t ON s.parentSessionId = t.id)
      SELECT COALESCE((SELECT SUM(length(enc)) FROM entry WHERE sessionId IN tree), 0)
        + COALESCE((SELECT SUM(size) FROM artifact WHERE sessionId IN tree), 0)";
    command.Parameters.AddWithValue("$id", sessionId);
    return (long)(await command.ExecuteScalarAsync() ?? 0L);
  }

  public static long OfUser(string userId) {
    var db = Database.UserPath(userId);
    var files = new[] { db, $"{db}-wal", $"{db}-shm" }.Where(File.Exists).Sum(f => new FileInfo(f).Length);
    var dir = new DirectoryInfo(Database.ArtifactDir(userId));
    return files + (dir.Exists ? dir.EnumerateFiles("*", SearchOption.AllDirectories).Sum(f => f.Length) : 0);
  }
}
