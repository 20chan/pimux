namespace Aggregator;

public static partial class Migrations {
  // HTML widgets the agents write as files on a machine (`~/.pi/agent/widgets/<name>/`, or a project's
  // `.pi/widgets/<name>/`), copied here by the plugin. `key` is a MAC of scope and name, so the folder names and
  // project paths stay encrypted with everything else (`enc`).
  static Migration USER_WIDGETS => new(1797260000, "Widgets", (conn, tx) => {
    Exec(conn, tx, @"CREATE TABLE widget (
      id TEXT PRIMARY KEY,
      hostId TEXT NOT NULL,
      key TEXT NOT NULL,
      enc BLOB NOT NULL,
      latest INTEGER NOT NULL,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL,
      UNIQUE (hostId, key)
    )");
    Exec(conn, tx, @"CREATE TABLE widget_version (
      widgetId TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      hash TEXT NOT NULL,
      enc BLOB NOT NULL,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (widgetId, version)
    )");
    Exec(conn, tx, @"CREATE TABLE widget_state (
      widgetId TEXT PRIMARY KEY REFERENCES widget(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      enc BLOB NOT NULL
    )");
    Exec(conn, tx, @"CREATE TABLE widget_pin (
      sessionId TEXT NOT NULL,
      widgetId TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
      createdAt TEXT NOT NULL,
      PRIMARY KEY (sessionId, widgetId)
    )");
  });
}
