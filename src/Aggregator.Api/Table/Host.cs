using Microsoft.Data.Sqlite;

namespace Aggregator;

public record struct Host(
  string id,
  string userId,
  string name,
  DateTime? lastSeenAt,
  DateTime? revokedAt,
  DateTime createdAt
) {
  const string COLUMNS = "id, userId, name, lastSeenAt, revokedAt, createdAt";

  static Host Read(SqliteDataReader reader) => new(
    reader.GetString(0),
    reader.GetString(1),
    reader.GetString(2),
    reader.ReadTimeOrNull(3),
    reader.ReadTimeOrNull(4),
    reader.ReadTime(5)
  );

  // One host per machine: pairing it again (after a revoke, or with a lost config) gives its host a
  // new token and un-revokes it, so its sessions stay with it instead of being duplicated. The old
  // token stops working; pi processes still using it re-read the saved config (Connection).
  public static async Task<(Host host, bool existed, string token)> Pair(string userId, string machine) {
    var token = Crypto.NewToken();

    using var conn = Database.Root();
    using (var update = conn.CreateCommand()) {
      update.CommandText = $@"UPDATE host SET tokenHash = $tokenHash, revokedAt = NULL
        WHERE id = (SELECT id FROM host WHERE userId = $userId AND machine = $machine ORDER BY createdAt LIMIT 1)
        RETURNING {COLUMNS}";
      update.Parameters.AddWithValue("$userId", userId);
      update.Parameters.AddWithValue("$machine", machine);
      update.Parameters.AddWithValue("$tokenHash", Crypto.Hash(token));
      using var existing = await update.ExecuteReaderAsync();
      if (existing.Read()) {
        return (Read(existing), true, token);
      }
    }

    using var command = conn.CreateCommand();
    command.CommandText = $@"INSERT INTO host (id, userId, name, machine, tokenHash, createdAt)
      VALUES ($id, $userId, $name, $name, $tokenHash, $createdAt)
      RETURNING {COLUMNS}";
    command.Parameters.AddWithValue("$id", Database.NewId());
    command.Parameters.AddWithValue("$userId", userId);
    command.Parameters.AddWithValue("$name", machine);
    command.Parameters.AddWithValue("$tokenHash", Crypto.Hash(token));
    command.Parameters.AddWithValue("$createdAt", Database.Now());

    using var reader = await command.ExecuteReaderAsync();
    reader.Read();
    return (Read(reader), false, token);
  }

  public static async Task<Host?> GetByToken(string token) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $@"SELECT {COLUMNS} FROM host WHERE tokenHash = $tokenHash AND revokedAt IS NULL
      AND userId IN (SELECT id FROM user WHERE disabledAt IS NULL)";
    command.Parameters.AddWithValue("$tokenHash", Crypto.Hash(token));

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(reader) : null;
  }

  public static async Task<Host?> Get(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM host WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(reader) : null;
  }

  public static async Task<Host[]> List(string userId) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM host WHERE userId = $userId AND revokedAt IS NULL ORDER BY createdAt";
    command.Parameters.AddWithValue("$userId", userId);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<Host>();
    while (reader.Read()) {
      result.Add(Read(reader));
    }
    return result.ToArray();
  }

  // Own hosts and hosts shared with the user, with the user's access level. Revoked ones are gone
  // from the app (with their sessions) until the machine pairs again.
  // The owner's hosts whose sessions agents on the owner's other machines may start and prompt.
  public static async Task<HashSet<string>> AgentHosts(string userId) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT id FROM host WHERE userId = $userId AND agents = 1 AND revokedAt IS NULL";
    command.Parameters.AddWithValue("$userId", userId);
    using var reader = await command.ExecuteReaderAsync();
    var result = new HashSet<string>();
    while (reader.Read()) {
      result.Add(reader.GetString(0));
    }
    return result;
  }

  public static async Task SetAgents(string id, bool allowed) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE host SET agents = $agents WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$agents", allowed ? 1 : 0);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task<(Host host, string level)[]> ListVisible(string userId) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $@"SELECT {COLUMNS}, 'owner' FROM host WHERE userId = $userId AND revokedAt IS NULL
      UNION ALL
      SELECT h.id, h.userId, h.name, h.lastSeenAt, h.revokedAt, h.createdAt, a.level
      FROM host h JOIN host_acl a ON a.hostId = h.id
      WHERE a.userId = $userId AND h.revokedAt IS NULL
      ORDER BY createdAt";
    command.Parameters.AddWithValue("$userId", userId);

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<(Host, string)>();
    while (reader.Read()) {
      result.Add((Read(reader), reader.GetString(6)));
    }
    return result.ToArray();
  }

  public static async Task<bool> Rename(string userId, string id, string name) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE host SET name = $name WHERE id = $id AND userId = $userId";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$userId", userId);
    command.Parameters.AddWithValue("$name", name);
    return await command.ExecuteNonQueryAsync() > 0;
  }

  // The row stays, hidden, so pairing the machine again brings it back with its sessions.
  public static async Task<bool> Revoke(string userId, string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE host SET tokenHash = NULL, revokedAt = $now WHERE id = $id AND userId = $userId AND revokedAt IS NULL";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$userId", userId);
    command.Parameters.AddWithValue("$now", Database.Now());
    return await command.ExecuteNonQueryAsync() > 0;
  }

  public static async Task<string?> PiVersion(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT piVersion FROM host WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    return await command.ExecuteScalarAsync() as string;
  }

  // A version as pi prints it ("1.11.0"); anything else (the old daemon's "daemon") is not kept.
  public static async Task SetPiVersion(string id, string? version) {
    if (version is not { Length: <= 40 } || !System.Text.RegularExpressions.Regex.IsMatch(version, @"^\d+\.\d+[\w.+-]*$")) {
      return;
    }
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE host SET piVersion = $version WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$version", version);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task Touch(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE host SET lastSeenAt = $now WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$now", Database.Now());
    await command.ExecuteNonQueryAsync();
  }
}
