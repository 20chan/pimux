using Microsoft.Data.Sqlite;

namespace Aggregator;

// A mirrored pi session in its owner's db. name/cwd are encrypted; the rest is query metadata.
public record struct Session(
  string id,
  string hostId,
  string? parentSessionId,
  string? runId,
  string status,
  string? model,
  string? thinking,
  string? leafId,
  string? name,
  // First user message (truncated) for lists when the session has no name.
  string? title,
  string cwd,
  DateTime createdAt,
  DateTime updatedAt
) {
  public const string LIVE = "live";
  public const string OFFLINE = "offline";

  record Secret(string? name, string cwd, string? title = null);

  const string COLUMNS = "id, hostId, parentSessionId, runId, status, model, thinking, leafId, enc, createdAt, updatedAt";

  static Session Read(string userId, SqliteDataReader reader) {
    var id = reader.GetString(0);
    var secret = Crypto.OpenJson<Secret>(userId, $"session:{id}", (byte[])reader[8]);
    return new(
      id,
      reader.GetString(1),
      reader.GetStringOrNull(2),
      reader.GetStringOrNull(3),
      reader.GetString(4),
      reader.GetStringOrNull(5),
      reader.GetStringOrNull(6),
      reader.GetStringOrNull(7),
      secret.name,
      secret.title,
      secret.cwd,
      reader.ReadTime(9),
      reader.ReadTime(10)
    );
  }

  // createdAt: the earliest known value wins (rows from before pi reported its header time get corrected).
  // updatedAt is last activity: only new entries (Touch) or an explicit value move it, not reconnects.
  public static async Task Upsert(string userId, Session session, DateTime? updatedAt = null) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $@"INSERT INTO session ({COLUMNS})
      VALUES ($id, $hostId, $parentSessionId, $runId, $status, $model, $thinking, $leafId, $enc, $createdAt, COALESCE($updatedAt, $now))
      ON CONFLICT (id) DO UPDATE SET
        hostId = excluded.hostId, parentSessionId = excluded.parentSessionId, runId = excluded.runId,
        status = excluded.status, model = excluded.model, thinking = excluded.thinking,
        leafId = excluded.leafId, enc = excluded.enc,
        createdAt = MIN(createdAt, excluded.createdAt), updatedAt = COALESCE($updatedAt, updatedAt)";
    command.Parameters.AddWithValue("$id", session.id);
    command.Parameters.AddWithValue("$hostId", session.hostId);
    command.Parameters.AddWithValue("$parentSessionId", (object?)session.parentSessionId ?? DBNull.Value);
    command.Parameters.AddWithValue("$runId", (object?)session.runId ?? DBNull.Value);
    command.Parameters.AddWithValue("$status", session.status);
    command.Parameters.AddWithValue("$model", (object?)session.model ?? DBNull.Value);
    command.Parameters.AddWithValue("$thinking", (object?)session.thinking ?? DBNull.Value);
    command.Parameters.AddWithValue("$leafId", (object?)session.leafId ?? DBNull.Value);
    command.Parameters.AddWithValue("$enc", Crypto.SealJson(userId, $"session:{session.id}", new Secret(session.name, session.cwd, session.title)));
    command.Parameters.AddWithValue("$now", Database.Now());
    command.Parameters.AddWithValue("$createdAt", Database.Time(session.createdAt));
    command.Parameters.AddWithValue("$updatedAt", updatedAt.HasValue ? Database.Time(updatedAt.Value) : DBNull.Value);
    await command.ExecuteNonQueryAsync();
  }

  public const string INBOX_OPEN = "open";
  public const string INBOX_REPLIES = "replies";

  public static async Task<Dictionary<string, string>> Inboxes(string userId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT id, inbox FROM session WHERE inbox IS NOT NULL";
    using var reader = await command.ExecuteReaderAsync();
    var result = new Dictionary<string, string>();
    while (reader.Read()) {
      result[reader.GetString(0)] = reader.GetString(1);
    }
    return result;
  }

  public static async Task<string> Inbox(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT inbox FROM session WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    return await command.ExecuteScalarAsync() as string ?? INBOX_OPEN;
  }

  public static async Task SetInbox(string userId, string id, string inbox) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET inbox = $inbox WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$inbox", inbox == INBOX_REPLIES ? INBOX_REPLIES : DBNull.Value);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task<bool> MutesSubagents(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT muteSubagents FROM session WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    return await command.ExecuteScalarAsync() is long v && v == 1;
  }

  public static async Task SetMuteSubagents(string userId, string id, bool mute) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET muteSubagents = $mute WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$mute", mute ? 1 : 0);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task SetInvokedBy(string userId, string id, string by) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET invokedBy = $by WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$by", by);
    await command.ExecuteNonQueryAsync();
  }

  // Session id → the session whose agent started it (pimux_send).
  public static async Task<Dictionary<string, string>> InvokedBy(string userId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT id, invokedBy FROM session WHERE invokedBy IS NOT NULL";
    using var reader = await command.ExecuteReaderAsync();
    var result = new Dictionary<string, string>();
    while (reader.Read()) {
      result[reader.GetString(0)] = reader.GetString(1);
    }
    return result;
  }

  public static async Task<Session?> Get(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM session WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(userId, reader) : null;
  }

  public static async Task<Session[]> List(string userId, string[] hostIds) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    var names = hostIds.Select((_, i) => $"$h{i}").ToArray();
    command.CommandText = $"SELECT {COLUMNS} FROM session WHERE hostId IN ({string.Join(", ", names)}) ORDER BY updatedAt DESC";
    for (var i = 0; i < hostIds.Length; i++) {
      command.Parameters.AddWithValue(names[i], hostIds[i]);
    }
    using var reader = await command.ExecuteReaderAsync();
    var result = new List<Session>();
    while (reader.Read()) {
      result.Add(Read(userId, reader));
    }
    return result.ToArray();
  }

  // User prompts per session (the "traces" column); role is plaintext metadata, so no decryption.
  // Per session: prompts ("traces") and active time, the sum over prompts of prompt → its last reply
  // or tool result before the next prompt (the run durations in the prompt list). Idle time between
  // prompts doesn't count, nor entries written later outside a run (a system stub on resume, a
  // rename, extension data).
  public record struct Stats(int prompts, long activeMs);

  public static async Task<Dictionary<string, Stats>> PromptStats(string userId, string? sessionId = null) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = @"WITH e AS (
        SELECT sessionId, role, ts,
          SUM(COALESCE(role = 'user', 0)) OVER (PARTITION BY sessionId ORDER BY seq) AS run
        FROM entry WHERE $sessionId IS NULL OR sessionId = $sessionId),
      runs AS (
        SELECT sessionId,
          MAX(0, (julianday(MAX(CASE WHEN role IN ('assistant', 'toolResult') THEN ts END))
            - julianday(MIN(CASE WHEN role = 'user' THEN ts END))) * 86400000) AS ms
        FROM e WHERE run > 0 GROUP BY sessionId, run)
      SELECT sessionId, COUNT(*), CAST(COALESCE(SUM(ms), 0) AS INTEGER) FROM runs GROUP BY sessionId";
    command.Parameters.AddWithValue("$sessionId", (object?)sessionId ?? DBNull.Value);

    using var reader = await command.ExecuteReaderAsync();
    var result = new Dictionary<string, Stats>();
    while (reader.Read()) {
      result[reader.GetString(0)] = new(reader.GetInt32(1), reader.GetInt64(2));
    }
    return result;
  }

  public static async Task SetStatus(string userId, string id, string status) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET status = $status WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$status", status);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task Touch(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET updatedAt = $now WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$now", Database.Now());
    await command.ExecuteNonQueryAsync();
  }

  // Deletes the session and all nested subagent children. Artifact files are not covered by the
  // cascade, so their ids are returned for the caller to delete.
  public static async Task<string[]> Delete(string userId, string id) {
    const string TREE = @"WITH RECURSIVE tree(id) AS (
      SELECT $id UNION SELECT s.id FROM session s JOIN tree t ON s.parentSessionId = t.id)";

    using var conn = Database.User(userId);
    using var tx = conn.BeginTransaction();
    var artifactIds = new List<string>();
    using (var command = conn.CreateCommand()) {
      command.Transaction = tx;
      command.CommandText = $"{TREE} SELECT id FROM artifact WHERE sessionId IN (SELECT id FROM tree)";
      command.Parameters.AddWithValue("$id", id);
      using var reader = await command.ExecuteReaderAsync();
      while (reader.Read()) {
        artifactIds.Add(reader.GetString(0));
      }
    }

    using (var command = conn.CreateCommand()) {
      command.Transaction = tx;
      command.CommandText = $"{TREE} DELETE FROM session WHERE id IN (SELECT id FROM tree)";
      command.Parameters.AddWithValue("$id", id);
      await command.ExecuteNonQueryAsync();
    }
    tx.Commit();
    return artifactIds.ToArray();
  }

  public static async Task<string[]> ListIdsOlderThan(string userId, DateTime cutoff) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT id FROM session WHERE updatedAt < $cutoff AND status <> $live AND parentSessionId IS NULL";
    command.Parameters.AddWithValue("$cutoff", Database.Time(cutoff));
    command.Parameters.AddWithValue("$live", LIVE);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<string>();
    while (reader.Read()) {
      result.Add(reader.GetString(0));
    }
    return result.ToArray();
  }

  public static async Task MarkAllOffline(string userId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE session SET status = $offline WHERE status <> $offline";
    command.Parameters.AddWithValue("$offline", OFFLINE);
    await command.ExecuteNonQueryAsync();
  }
}
