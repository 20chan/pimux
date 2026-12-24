namespace Aggregator;

public static partial class Migrations {
  // sent: 0 for a file uploaded to the composer and not sent yet (left out of the files tab, removed when dropped);
  // 1 once a prompt sends it, and for what pi produced. Existing rows were all listed: 1.
  static Migration USER_ARTIFACT_SENT => new(1797340000, "ArtifactSent", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE artifact ADD COLUMN sent INTEGER NOT NULL DEFAULT 1");
  });
}
