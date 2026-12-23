using System.Text.Json.Nodes;

namespace Aggregator;

// An HTML widget an agent wrote as files on a machine (Migrations.USER_WIDGETS). Versions are written once; a new
// upload with the same content as the newest is no version. `scope` is "global" (`~/.pi/agent/widgets`) or the
// project folder whose `.pi/widgets` holds it.
public record struct Widget(string id, string hostId, string scope, string name, string? title, string? description,
    int latest, DateTime createdAt, DateTime updatedAt, DateTime? removedAt, bool disabled) {
  public const string GLOBAL = "global";
  // The plugin's own widgets (its `widgets` folder): listed in every session of the host, like global ones.
  public const string BUILTIN = "builtin";
  public const int MAX_HTML_BYTES = 2 * 1024 * 1024;

  record Meta(string scope, string name, string? title, string? description);

  public const int MAX_ERRORS = 20;

  const string COLUMNS = "id, hostId, enc, latest, createdAt, updatedAt, removedAt, disabled";

  static Widget Read(string userId, Microsoft.Data.Sqlite.SqliteDataReader reader) {
    var id = reader.GetString(0);
    var meta = Crypto.OpenJson<Meta>(userId, $"widget:{id}", (byte[])reader[2]);
    return new(id, reader.GetString(1), meta.scope, meta.name, meta.title, meta.description, reader.GetInt32(3),
      reader.ReadTime(4), reader.ReadTime(5), reader.ReadTimeOrNull(6), reader.GetInt64(7) != 0);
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
          ON CONFLICT (id) DO UPDATE SET enc = excluded.enc, latest = excluded.latest, removedAt = NULL,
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
        // Errors are the newest version's: a new one starts clean.
        using var clear = conn.CreateCommand();
        clear.Transaction = tx;
        clear.CommandText = "DELETE FROM widget_error WHERE widgetId = $id";
        clear.Parameters.AddWithValue("$id", id);
        clear.ExecuteNonQuery();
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

  // Removed ones too with `removed`: the folder check compares against every widget of the machine.
  public static async Task<Widget[]> List(string userId, string hostId, bool removed = false) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM widget WHERE hostId = $hostId {(removed ? "" : "AND removedAt IS NULL")} ORDER BY updatedAt DESC";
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

  /**
   * The machine says which widget folders `scope` holds now: the others are marked removed (hidden, kept: a folder that
   * comes back brings its widget back). Answers the widgets whose state changed.
   */
  public static async Task<string[]> Present(string userId, string hostId, string scope, IReadOnlySet<string> names) {
    var changed = new List<string>();
    using var conn = Database.User(userId);
    foreach (var widget in (await List(userId, hostId, removed: true)).Where(w => w.scope == scope)) {
      var gone = !names.Contains(widget.name);
      if (gone == (widget.removedAt != null)) {
        continue;
      }
      using var command = conn.CreateCommand();
      command.CommandText = "UPDATE widget SET removedAt = $at WHERE id = $id";
      command.Parameters.AddWithValue("$id", widget.id);
      command.Parameters.AddWithValue("$at", gone ? Database.Now() : DBNull.Value);
      await command.ExecuteNonQueryAsync();
      changed.Add(widget.id);
    }
    return changed.ToArray();
  }

  record ErrorSecret(string text, string by);

  public record struct ErrorReport(string text, string by, DateTime at);

  // Keeps each text of the newest version once, the first MAX_ERRORS. Answers the ones new here.
  public static async Task<ErrorReport[]> AddErrors(string userId, string id, int version, IEnumerable<string> texts, string by) {
    using var conn = Database.User(userId);
    var added = new List<ErrorReport>();
    foreach (var text in texts.Distinct()) {
      using var command = conn.CreateCommand();
      command.CommandText = @"INSERT OR IGNORE INTO widget_error (widgetId, version, hash, enc, at)
        SELECT $id, $version, $hash, $enc, $at
        WHERE $version = (SELECT latest FROM widget WHERE id = $id)
          AND (SELECT COUNT(*) FROM widget_error WHERE widgetId = $id AND version = $version) < $max";
      var now = DateTime.UtcNow;
      command.Parameters.AddWithValue("$id", id);
      command.Parameters.AddWithValue("$version", version);
      command.Parameters.AddWithValue("$hash", Crypto.Mac(userId, System.Text.Encoding.UTF8.GetBytes($"{id}\0{version}\0{text}")));
      command.Parameters.AddWithValue("$enc", Crypto.SealJson(userId, $"widget-error:{id}", new ErrorSecret(text, by)));
      command.Parameters.AddWithValue("$at", Database.Time(now));
      command.Parameters.AddWithValue("$max", MAX_ERRORS);
      if (await command.ExecuteNonQueryAsync() > 0) {
        added.Add(new(text, by, now));
      }
    }
    return added.ToArray();
  }

  public static async Task<ErrorReport[]> Errors(string userId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = @"SELECT e.enc, e.at FROM widget_error e JOIN widget w ON w.id = e.widgetId
      WHERE e.widgetId = $id AND e.version = w.latest ORDER BY e.at";
    command.Parameters.AddWithValue("$id", id);
    using var reader = await command.ExecuteReaderAsync();
    var result = new List<ErrorReport>();
    while (reader.Read()) {
      var secret = Crypto.OpenJson<ErrorSecret>(userId, $"widget-error:{id}", (byte[])reader[0]);
      result.Add(new(secret.text, secret.by, reader.ReadTime(1)));
    }
    return result.ToArray();
  }

  public static async Task SetDisabled(string userId, string id, bool disabled) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE widget SET disabled = $disabled WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$disabled", disabled ? 1 : 0);
    await command.ExecuteNonQueryAsync();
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
