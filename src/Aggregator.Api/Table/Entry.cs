using System.Text.Json;

namespace Aggregator;

// pi session entries, stored as encrypted raw JSON. seq orders them per user db and doubles as the SSE event id.
public record struct Entry(long seq, string json) {
  public static async Task<long?> Insert(string userId, string sessionId, JsonElement entry) {
    var entryId = entry.GetProperty("id").GetString()!;
    var role = entry.TryGetProperty("message", out var message) && message.TryGetProperty("role", out var r) ? r.GetString() : null;

    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = @"INSERT OR IGNORE INTO entry (sessionId, entryId, parentEntryId, type, role, ts, enc)
      VALUES ($sessionId, $entryId, $parentEntryId, $type, $role, $ts, $enc)
      RETURNING seq";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    command.Parameters.AddWithValue("$entryId", entryId);
    command.Parameters.AddWithValue("$parentEntryId", entry.TryGetProperty("parentId", out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : DBNull.Value);
    command.Parameters.AddWithValue("$type", entry.GetProperty("type").GetString());
    command.Parameters.AddWithValue("$role", (object?)role ?? DBNull.Value);
    command.Parameters.AddWithValue("$ts", entry.TryGetProperty("timestamp", out var ts) ? ts.GetString() : Database.Now());
    command.Parameters.AddWithValue("$enc", Crypto.SealText(userId, Aad(sessionId, entryId), entry.GetRawText()));

    var seq = await command.ExecuteScalarAsync();
    return seq == null ? null : (long)seq;
  }

  public static Task<Entry[]> List(string userId, string sessionId, long afterSeq) =>
    List(userId, sessionId, afterSeq, null, null, false, null);

  // Entries with after < seq < before, oldest first. With a limit, the newest `limit` of them (the
  // web loads a session from its end), or with `first` the oldest. role: only messages with that
  // role (the prompt index).
  public static async Task<Entry[]> List(string userId, string sessionId, long after, long? before, int? limit, bool first, string? role) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $@"SELECT seq, entryId, enc FROM entry
      WHERE sessionId = $sessionId AND seq > $after AND ($before IS NULL OR seq < $before) AND ($role IS NULL OR role = $role)
      ORDER BY seq {(limit.HasValue ? first ? "LIMIT $limit" : "DESC LIMIT $limit" : "")}";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    command.Parameters.AddWithValue("$after", after);
    command.Parameters.AddWithValue("$before", (object?)before ?? DBNull.Value);
    command.Parameters.AddWithValue("$role", (object?)role ?? DBNull.Value);
    command.Parameters.AddWithValue("$limit", limit ?? 0);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<Entry>();
    while (reader.Read()) {
      result.Add(new(reader.GetInt64(0), Crypto.OpenText(userId, Aad(sessionId, reader.GetString(1)), (byte[])reader[2])));
    }
    if (limit.HasValue && !first) {
      result.Reverse();
    }
    return result.ToArray();
  }

  public static async Task<long> LastSeq(string userId, string sessionId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT COALESCE(MAX(seq), 0) FROM entry WHERE sessionId = $sessionId";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    return (long)(await command.ExecuteScalarAsync())!;
  }

  public static async Task<bool> Has(string userId, string sessionId, string entryId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT 1 FROM entry WHERE sessionId = $sessionId AND entryId = $entryId";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    command.Parameters.AddWithValue("$entryId", entryId);
    return await command.ExecuteScalarAsync() != null;
  }

  public static async Task<string[]> ListIds(string userId, string sessionId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT entryId FROM entry WHERE sessionId = $sessionId";
    command.Parameters.AddWithValue("$sessionId", sessionId);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<string>();
    while (reader.Read()) {
      result.Add(reader.GetString(0));
    }
    return result.ToArray();
  }

  static string Aad(string sessionId, string entryId) => $"entry:{sessionId}:{entryId}";
}
