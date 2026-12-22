namespace Aggregator;

public static partial class Migrations {
  // invokedBy: the session whose agent started this one with pimux_send; lists nest it there (display only: unlike a
  // subagent child it stays drivable).
  static Migration USER_INVOKED_BY => new(1797290000, "InvokedBy", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE session ADD COLUMN invokedBy TEXT NULL");
  });
}
