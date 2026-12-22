namespace Aggregator;

public static partial class Migrations {
  // agents: the owner lets agents on their other machines start and prompt sessions on this one (off by default).
  static Migration ROOT_HOST_AGENTS => new(1797280000, "HostAgents", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE host ADD COLUMN agents INTEGER NOT NULL DEFAULT 0");
  });
}
