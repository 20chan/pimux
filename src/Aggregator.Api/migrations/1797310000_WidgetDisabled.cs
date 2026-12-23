namespace Aggregator;

public static partial class Migrations {
  // disabled: the owner turned the widget off (settings): it is left out of every session's widgets.
  static Migration USER_WIDGET_DISABLED => new(1797310000, "WidgetDisabled", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE widget ADD COLUMN disabled INTEGER NOT NULL DEFAULT 0");
  });
}
