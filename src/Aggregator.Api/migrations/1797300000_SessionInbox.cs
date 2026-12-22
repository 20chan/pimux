namespace Aggregator;

public static partial class Migrations {
  // inbox: "replies" when the session takes agents' messages only as replies to its own; NULL: from any agent allowed
  // on its machine.
  static Migration USER_SESSION_INBOX => new(1797300000, "SessionInbox", (conn, tx) => {
    Exec(conn, tx, "ALTER TABLE session ADD COLUMN inbox TEXT NULL");
  });
}
