using System.Text.Json.Nodes;

namespace Aggregator;

// An HTML widget an agent wrote as files on a machine (Migrations.USER_WIDGETS). Versions are written once; a new
// upload with the same content as the newest is no version. `scope` is "global" (`~/.pi/agent/widgets`) or the
// project folder whose `.pi/widgets` holds it.
public record struct Widget(string id, string hostId, string scope, string name, string? title, string? description,
    int latest, DateTime createdAt, DateTime updatedAt) {
  public const string GLOBAL = "global";
  public const int MAX_HTML_BYTES = 2 * 1024 * 1024;

  record Meta(string scope, string name, string? title, string? description);

  const string COLUMNS = "id, hostId, enc, latest, createdAt, updatedAt";

  static Widget Read(string userId, Microsoft.Data.Sqlite.SqliteDataReader reader) {
    var id = reader.GetString(0);
    var meta = Crypto.OpenJson<Meta>(userId, $"widget:{id}", (byte[])reader[2]);
    return new(id, reader.GetString(1), meta.scope, meta.name, meta.title, meta.description, reader.GetInt32(3),
      reader.ReadTime(4), reader.ReadTime(5));
  }

  static string Key(string userId, string scope, string name) =>
    Crypto.Mac(userId, System.Text.Encoding.UTF8.GetBytes($"{scope}\0{name}"));

  // Every machine's pi writes its uploads here at once (each watches the same folder): one at a time, so two of the
  // same content make one version.
  static readonly SemaphoreSlim uploads = new(1, 1);

  // Stores `html` as the widget's next version unless the newest has this `hash`; title and description follow.
  public static async Task<(Widget widget, bool added)> Upload(string userId, string hostId, string scope, string name,
      string? title, string? description, string html, string hash) {
    await uploads.WaitAsync();
    try {
      using var conn = Database.User(userId);
      using var tx = conn.BeginTransaction();
      var key = Key(userId, scope, name);
      string? id = null;
      var latest = 0;
      string? latestHash = null;
      using (var find = conn.CreateCommand()) {
        find.Transaction = tx;
        find.CommandText = @"SELECT w.id, w.latest, v.hash FROM widget w
          LEFT JOIN widget_version v ON v.widgetId = w.id AND v.version = w.latest
          WHERE w.hostId = $hostId AND w.key = $key";
        find.Parameters.AddWithValue("$hostId", hostId);
        find.Parameters.AddWithValue("$key", key);
        using var reader = find.ExecuteReader();
        if (reader.Read()) {
          id = reader.GetString(0);
          latest = reader.GetInt32(1);
          latestHash = reader.IsDBNull(2) ? null : reader.GetString(2);
        }
      }

      var now = Database.Now();
      id ??= Database.NewId();
      var added = latestHash != hash;
      var version = added ? latest + 1 : latest;
      using (var upsert = conn.CreateCommand()) {
        upsert.Transaction = tx;
        upsert.CommandText = @"INSERT INTO widget (id, hostId, key, enc, latest, createdAt, updatedAt)
          VALUES ($id, $hostId, $key, $enc, $latest, $now, $now)
          ON CONFLICT (id) DO UPDATE SET enc = excluded.enc, latest = excluded.latest,
            updatedAt = CASE WHEN $added THEN excluded.updatedAt ELSE updatedAt END";
        upsert.Parameters.AddWithValue("$id", id);
        upsert.Parameters.AddWithValue("$hostId", hostId);
        upsert.Parameters.AddWithValue("$key", key);
        upsert.Parameters.AddWithValue("$enc", Crypto.SealJson(userId, $"widget:{id}", new Meta(scope, name, title, description)));
        upsert.Parameters.AddWithValue("$latest", version);
        upsert.Parameters.AddWithValue("$now", now);
        upsert.Parameters.AddWithValue("$added", added);
        upsert.ExecuteNonQuery();
      }
      if (added) {
        using var insert = conn.CreateCommand();
        insert.Transaction = tx;
        insert.CommandText = @"INSERT INTO widget_version (widgetId, version, hash, enc, createdAt)
          VALUES ($id, $version, $hash, $enc, $now)";
        insert.Parameters.AddWithValue("$id", id);
        insert.Parameters.AddWithValue("$version", version);
        insert.Parameters.AddWithValue("$hash", hash);
        insert.Parameters.AddWithValue("$enc", Crypto.SealText(userId, $"widget-version:{id}:{version}", html));
        insert.Parameters.AddWithValue("$now", now);
        insert.ExecuteNonQuery();
      }
      tx.Commit();
      return ((await Get(userId, id))!.Value, added);
    } finally {
      uploads.Release();
    }
  }

  public static async Task<Widget?> Get(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM widget WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(userId, reader) : null;
  }

  public static async Task<Widget?> Find(string userId, string hostId, string scope, string name) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM widget WHERE hostId = $hostId AND key = $key";
    command.Parameters.AddWithValue("$hostId", hostId);
    command.Parameters.AddWithValue("$key", Key(userId, scope, name));
    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(userId, reader) : null;
  }

  public static async Task<Widget[]> List(string userId, string hostId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM widget WHERE hostId = $hostId ORDER BY updatedAt DESC";
    command.Parameters.AddWithValue("$hostId", hostId);
    using var reader = await command.ExecuteReaderAsync();
    var result = new List<Widget>();
    while (reader.Read()) {
      result.Add(Read(userId, reader));
    }
    return result.ToArray();
  }

  public record struct VersionInfo(int version, DateTime createdAt);

  public static async Task<VersionInfo[]> Versions(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT version, createdAt FROM widget_version WHERE widgetId = $id ORDER BY version";
    command.Parameters.AddWithValue("$id", id);
    using var reader = await command.ExecuteReaderAsync();
    var result = new List<VersionInfo>();
    while (reader.Read()) {
      result.Add(new(reader.GetInt32(0), reader.ReadTime(1)));
    }
    return result.ToArray();
  }

  public static async Task<string?> Html(string userId, string id, int version) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT enc FROM widget_version WHERE widgetId = $id AND version = $version";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$version", version);
    return await command.ExecuteScalarAsync() is byte[] enc ? Crypto.OpenText(userId, $"widget-version:{id}:{version}", enc) : null;
  }

  public static async Task<(JsonObject state, long revision)> State(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT revision, enc FROM widget_state WHERE widgetId = $id";
    command.Parameters.AddWithValue("$id", id);
    using var reader = await command.ExecuteReaderAsync();
    if (!reader.Read()) {
      return (new JsonObject(), 0);
    }
    var json = Crypto.OpenText(userId, $"widget-state:{id}", (byte[])reader[1]);
    return ((JsonObject)JsonNode.Parse(json)!, reader.GetInt64(0));
  }

  static readonly SemaphoreSlim changes = new(1, 1);

  // Applies ops to the stored state in one step: all or none. Returns the new revision.
  public static async Task<(JsonObject state, long revision)> Change(string userId, string id, JsonArray ops) {
    await changes.WaitAsync();
    try {
      var (state, revision) = await State(userId, id);
      var next = WidgetState.Apply(state, ops);
      using var conn = Database.User(userId);
      using var command = conn.CreateCommand();
      command.CommandText = @"INSERT INTO widget_state (widgetId, revision, enc) VALUES ($id, $revision, $enc)
        ON CONFLICT (widgetId) DO UPDATE SET revision = excluded.revision, enc = excluded.enc";
      command.Parameters.AddWithValue("$id", id);
      command.Parameters.AddWithValue("$revision", revision + 1);
      command.Parameters.AddWithValue("$enc", Crypto.SealText(userId, $"widget-state:{id}", next.ToJsonString()));
      await command.ExecuteNonQueryAsync();
      return (next, revision + 1);
    } finally {
      changes.Release();
    }
  }

  public static async Task<HashSet<string>> Pinned(string userId, string sessionId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT widgetId FROM widget_pin WHERE sessionId = $sessionId";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    using var reader = await command.ExecuteReaderAsync();
    var result = new HashSet<string>();
    while (reader.Read()) {
      result.Add(reader.GetString(0));
    }
    return result;
  }

  public static async Task Pin(string userId, string sessionId, string id, bool pinned) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = pinned
      ? "INSERT OR IGNORE INTO widget_pin (sessionId, widgetId, createdAt) VALUES ($sessionId, $id, $now)"
      : "DELETE FROM widget_pin WHERE sessionId = $sessionId AND widgetId = $id";
    command.Parameters.AddWithValue("$sessionId", sessionId);
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$now", Database.Now());
    await command.ExecuteNonQueryAsync();
  }
}
