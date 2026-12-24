namespace Aggregator;

public static partial class Migrations {
  // piVersion: the pi the machine's daemon runs (`pi --version`), else what its pi last reported; shown while offline.
  static Migration ROOT_HOST_PI_VERSION => new(1797330000, "HostPiVersion", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE host ADD COLUMN piVersion TEXT NULL");
  });
}
