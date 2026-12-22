namespace Aggregator;

public static partial class Migrations {
  // removedAt: the widget's folder is gone from its machine; hidden from lists, kept (it comes back with its folder).
  // widget_error: what frames of a widget's newest version hit, each text once (hash: MAC of it).
  static Migration USER_WIDGET_ERRORS => new(1797270000, "WidgetErrors", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE widget ADD COLUMN removedAt TEXT NULL");
    Exec(conn, tx, @"CREATE TABLE widget_error (
      widgetId TEXT NOT NULL REFERENCES widget(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      hash TEXT NOT NULL,
      enc BLOB NOT NULL,
      at TEXT NOT NULL,
      PRIMARY KEY (widgetId, version, hash)
    )");
  });
}
