namespace Aggregator;

public static partial class Migrations {
  // When daemon-run pi left idle are stopped (IdleStop), in minutes (0: never), and how many idle ones a machine keeps.
  static Migration ROOT_IDLE_STOP => new(1797320000, "IdleStop", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE user ADD COLUMN warmMinutes INTEGER NOT NULL DEFAULT 5");
    Exec(conn, tx, "ALTER TABLE user ADD COLUMN idleMinutes INTEGER NOT NULL DEFAULT 30");
    Exec(conn, tx, "ALTER TABLE user ADD COLUMN maxIdle INTEGER NOT NULL DEFAULT 6");
  });
}
