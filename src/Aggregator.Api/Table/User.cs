using Microsoft.Data.Sqlite;

namespace Aggregator;

public record struct User(
  string id,
  string sub,
  string email,
  string name,
  string role,
  DateTime? disabledAt,
  DateTime createdAt
) {
  public const string ADMIN = "admin";
  public const string MEMBER = "member";

  const string COLUMNS = "id, sub, email, name, role, disabledAt, createdAt";

  static User Read(SqliteDataReader reader) => new(
    reader.GetString(0),
    reader.GetString(1),
    reader.GetString(2),
    reader.GetString(3),
    reader.GetString(4),
    reader.ReadTimeOrNull(5),
    reader.ReadTime(6)
  );

  // How the account logs in, from the sub prefix.
  public string kind => sub.StartsWith("password:") ? "password" : sub.StartsWith("dev:") ? "dev" : "oauth";

  // The DEK is only created for new users; on conflict the existing row (and its DEK) wins.
  public static async Task<User> Upsert(string sub, string email, string name) {
    var id = Database.NewId();

    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $@"INSERT INTO user (id, sub, email, name, wrappedDek, createdAt)
      VALUES ($id, $sub, $email, $name, $wrappedDek, $createdAt)
      ON CONFLICT (sub) DO UPDATE SET email = excluded.email, name = excluded.name
      RETURNING {COLUMNS}";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$sub", sub);
    command.Parameters.AddWithValue("$email", email);
    command.Parameters.AddWithValue("$name", name);
    command.Parameters.AddWithValue("$wrappedDek", Crypto.WrapDek(id, Crypto.NewDek()));
    command.Parameters.AddWithValue("$createdAt", Database.Now());

    using var reader = await command.ExecuteReaderAsync();
    reader.Read();
    return Read(reader);
  }

  public static async Task<User?> Get(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM user WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(reader) : null;
  }

  // warmMinutes: for a pi only started by opening its page; idleMinutes: after it did work. 0: never stopped.
  public record struct IdleLimits(int warmMinutes, int idleMinutes, int maxIdle);

  public static async Task<IdleLimits> GetIdle(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT warmMinutes, idleMinutes, maxIdle FROM user WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? new(reader.GetInt32(0), reader.GetInt32(1), reader.GetInt32(2)) : new(5, 30, 6);
  }

  public static async Task SetIdle(string id, IdleLimits limits) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE user SET warmMinutes = $warm, idleMinutes = $idle, maxIdle = $max WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$warm", limits.warmMinutes);
    command.Parameters.AddWithValue("$idle", limits.idleMinutes);
    command.Parameters.AddWithValue("$max", limits.maxIdle);
    await command.ExecuteNonQueryAsync();
  }

  // Password users have no email; teammates find them by username.
  public static async Task<User?> GetByEmailOrUsername(string query) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM user WHERE (email <> '' AND email = $query COLLATE NOCASE) OR sub = $sub";
    command.Parameters.AddWithValue("$query", query);
    command.Parameters.AddWithValue("$sub", Password.Sub(query));

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? Read(reader) : null;
  }

  public static async Task<User[]> List() {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS} FROM user ORDER BY createdAt";

    using var reader = await command.ExecuteReaderAsync();
    var result = new List<User>();
    while (reader.Read()) {
      result.Add(Read(reader));
    }
    return result.ToArray();
  }

  public static async Task<bool> IsActive(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT 1 FROM user WHERE id = $id AND disabledAt IS NULL";
    command.Parameters.AddWithValue("$id", id);
    return await command.ExecuteScalarAsync() != null;
  }

  public static async Task SetRole(string id, string role) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE user SET role = $role WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$role", role);
    await command.ExecuteNonQueryAsync();
  }

  // A fresh install (or one whose admins are all gone) gets its admin from the next login.
  public static async Task PromoteIfNoAdmin(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = @"UPDATE user SET role = 'admin' WHERE id = $id
      AND NOT EXISTS (SELECT 1 FROM user WHERE role = 'admin' AND disabledAt IS NULL)";
    command.Parameters.AddWithValue("$id", id);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task SetDisabled(string id, bool disabled) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE user SET disabledAt = $at WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$at", disabled ? Database.Now() : DBNull.Value);
    await command.ExecuteNonQueryAsync();
  }

  public static async Task<(User user, string? hash)?> GetWithPasswordHash(string sub) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = $"SELECT {COLUMNS}, passwordHash FROM user WHERE sub = $sub";
    command.Parameters.AddWithValue("$sub", sub);

    using var reader = await command.ExecuteReaderAsync();
    return reader.Read() ? (Read(reader), reader.IsDBNull(7) ? null : reader.GetString(7)) : null;
  }

  public static async Task<string?> GetPasswordHash(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT passwordHash FROM user WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    return await command.ExecuteScalarAsync() as string;
  }

  public static async Task SetPasswordHash(string id, string hash) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "UPDATE user SET passwordHash = $hash WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);
    command.Parameters.AddWithValue("$hash", hash);
    await command.ExecuteNonQueryAsync();
  }

  // Sync: called from Crypto, which is sync.
  public static byte[] GetWrappedDek(string id) {
    using var conn = Database.Root();
    using var command = conn.CreateCommand();
    command.CommandText = "SELECT wrappedDek FROM user WHERE id = $id";
    command.Parameters.AddWithValue("$id", id);

    return command.ExecuteScalar() as byte[] ?? throw new InvalidOperationException($"no DEK for user {id}");
  }
}
