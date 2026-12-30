namespace Aggregator;

public static partial class Migrations {
  // muteSubagents: 1 when a run that a subagent's result started (pi-subagents wakes the parent) sends no "done" or
  // error notification.
  static Migration USER_SESSION_MUTE_SUBAGENTS => new(1797350000, "SessionMuteSubagents", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE session ADD COLUMN muteSubagents INTEGER NOT NULL DEFAULT 0");
  });
}
