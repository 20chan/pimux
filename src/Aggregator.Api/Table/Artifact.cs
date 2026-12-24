using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Aggregator;

// Images and files of a session. Bytes live encrypted in db/artifacts/{userId}/{id}; the row is metadata.
// id = HMAC(DEK, sessionId | bytes): dedupes within a session and leaks no plain content hash.
public record struct Artifact(string id, string sessionId, string mime, long size, string? name, byte[] data) {
  record Secret(string? name);

  // sent: false for a composer upload, until a prompt sends it (MarkSent). The same bytes again keep the row, sent once
  // either was.
  public static async Task<string> Save(string userId, string sessionId, byte[] data, string mime, string? name, bool sent = true) {
    var id = Crypto.Mac(userId, [.. Encoding.UTF8.GetBytes(sessionId + "|"), .. data]);
    var path = FilePath(userId, id);
    if (!File.Exists(path)) {
      Directory.CreateDirectory(Path.GetDirectoryName(path)!);
      var tmp = $"{path}.{Guid.NewGuid():N}.tmp";
      await File.WriteAllBytesAsync(tmp, Crypto.Seal(userId, $"artifact:{id}", data));
      File.Move(tmp, path, true);
    }

    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = @"INSERT INTO artifact (id, sessionId, mime, size, enc, createdAt, sent)
      VALUES ($id, $sessionId, $mime, $size, $enc, $now, $sent)
      ON CONFLICT (id) DO UPDATE SET sent = MAX(sent, excluded.sent)";
    command.Parameters.AddWithValue("$sent", sent ? 1 : 0);
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$sessionId", sessionId);
    command.Parameters.AddWithValue("$mime", mime);
    command.Parameters.AddWithValue("$size", data.Length);
    command.Parameters.AddWithValue("$enc", Crypto.SealJson(userId, $"artifact-meta:{id}", new Secret(name)));
    command.Parameters.AddWithValue("$now", Database.Now());
    await command.ExecuteNonQueryAsync();
    return id;
  }

  public static async Task<Artifact?> Read(string userId, string id) {
    if (!IsId(id)) {
      return null;
    }

    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT sessionId, mime, size, enc FROM artifact WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    using var reader = await command.ExecuteReaderAsync();
    if (!reader.Read()) {
      return null;
    }
    var path = FilePath(userId, id);
    if (!File.Exists(path)) {
      return null;
    }
    var secret = Crypto.OpenJson<Secret>(userId, $"artifact-meta:{id}", (byte[])reader[3]);
    var data = Crypto.Open(userId, $"artifact:{id}", await File.ReadAllBytesAsync(path));
    return new(id, reader.GetString(0), reader.GetString(1), reader.GetInt64(2), secret.name, data);
  }

  public record Info(string id, string mime, long size, string? name, DateTime createdAt);

  public static async Task<Info[]> List(string userId, string sessionId) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT id, mime, size, enc, createdAt FROM artifact WHERE sessionId = $sessionId AND sent = 1 ORDER BY createdAt DESC";
    command.Parameters.AddWithValue("$sessionId", sessionId);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<Info>();
    while (reader.Read()) {
      var id = reader.GetString(0);
      var secret = Crypto.OpenJson<Secret>(userId, $"artifact-meta:{id}", (byte[])reader[3]);
      result.Add(new(id, reader.GetString(1), reader.GetInt64(2), secret.name, reader.ReadTime(4)));
    }
    return result.ToArray();
  }

  public static async Task MarkSent(string userId, string sessionId, IEnumerable<string> ids) {
    using var conn = Database.User(userId);
    foreach (var id in ids) {
      using var command = conn.CreateCommand();
      command.CommandText = "UPDATE artifact SET sent = 1 WHERE id = $id AND sessionId = $sessionId";
      command.Parameters.AddWithValue("$id", id);
      command.Parameters.AddWithValue("$sessionId", sessionId);
      await command.ExecuteNonQueryAsync();
    }
  }

  // An upload taken out of the composer before it was sent: gone, row and file. A sent one stays.
  public static async Task<bool> DeleteUnsent(string userId, string sessionId, string id) {
    using var conn = Database.User(userId);
    using var command = conn.CreateCommand();
    command.CommandText = "DELETE FROM artifact WHERE id = $id AND sessionId = $sessionId AND sent = 0";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$sessionId", sessionId);
    var deleted = await command.ExecuteNonQueryAsync() > 0;
    if (deleted) {
      DeleteFiles(userId, [id]);
    }
    return deleted;
  }

  // Uploads left in a composer that never sent them (a closed tab, a reload): gone after a day.
  public static async Task DeleteStaleUnsent(string userId, DateTime before) {
    var ids = new List<string>();
    using (var conn = Database.User(userId))
    using (var command = conn.CreateCommand()) {
      command.CommandText = "DELETE FROM artifact WHERE sent = 0 AND createdAt < $before RETURNING id";
      command.Parameters.AddWithValue("$before", Database.Time(before));
      using var reader = await command.ExecuteReaderAsync();
      while (reader.Read()) {
        ids.Add(reader.GetString(0));
      }
    }
    DeleteFiles(userId, ids);
  }

  public static void DeleteFiles(string userId, IEnumerable<string> ids) {
    foreach (var id in ids.Where(IsId)) {
      File.Delete(FilePath(userId, id));
    }
  }

  // Inline base64 image blocks become { type: "image", mimeType, artifactId } so entries stay small.
  public static async Task<JsonElement> ExtractImages(string userId, string sessionId, JsonElement entry) {
    var raw = entry.GetRawText();
    if (!raw.Contains("\"image\"")) {
      return entry;
    }
    var node = JsonNode.Parse(raw)!;
    if (!await Replace(userId, sessionId, node)) {
      return entry;
    }
    return JsonSerializer.SerializeToElement(node);
  }

  static async Task<bool> Replace(string userId, string sessionId, JsonNode? node) {
    var changed = false;
    switch (node) {
      case JsonObject obj:
        if (obj["type"]?.GetValueKind() == JsonValueKind.String && (string?)obj["type"] == "image"
          && obj["data"]?.GetValueKind() == JsonValueKind.String && ((string?)obj["data"])!.Length > 0) {
          var mime = (string?)obj["mimeType"] ?? "application/octet-stream";
          byte[] bytes;
          try {
            bytes = Convert.FromBase64String((string)obj["data"]!);
          } catch (FormatException) {
            return false;
          }
          obj["artifactId"] = await Save(userId, sessionId, bytes, mime, null);
          obj.Remove("data");
          return true;
        }
        foreach (var (_, child) in obj.ToArray()) {
          changed |= await Replace(userId, sessionId, child);
        }
        break;
      case JsonArray array:
        foreach (var child in array.ToArray()) {
          changed |= await Replace(userId, sessionId, child);
        }
        break;
    }
    return changed;
  }

  static string FilePath(string userId, string id) => Path.Combine(Database.ArtifactDir(userId), id[..2], id);

  static bool IsId(string id) => id.Length == 64 && id.All(Uri.IsHexDigit);
}
