namespace Aggregator;

public static partial class Migrations {
  public static readonly Migration[] Root = [
    ROOT_HOST_PI_VERSION,
    ROOT_IDLE_STOP,
    ROOT_HOST_AGENTS,
    ROOT_HOST_MACHINE,
    ROOT_ROLES,
    ROOT_PASSWORD,
    ROOT_PUSH,
    new(1797178331, "Init", (conn, tx) => {
      Exec(conn, tx, @"CREATE TABLE user (
        id TEXT PRIMARY KEY,
        sub TEXT NOT NULL UNIQUE,
        email TEXT NOT NULL,
        name TEXT NOT NULL,
        wrappedDek BLOB NOT NULL,
        retentionDays INTEGER NULL,
        createdAt TEXT NOT NULL
      )");
      Exec(conn, tx, @"CREATE TABLE host (
        id TEXT PRIMARY KEY,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        tokenHash BLOB NULL UNIQUE,
        lastSeenAt TEXT NULL,
        revokedAt TEXT NULL,
        createdAt TEXT NOT NULL
      )");
      Exec(conn, tx, "CREATE INDEX host_user ON host (userId)");
      Exec(conn, tx, @"CREATE TABLE pairing_code (
        codeHash BLOB PRIMARY KEY,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        expiresAt TEXT NOT NULL,
        usedAt TEXT NULL
      )");
      Exec(conn, tx, @"CREATE TABLE host_acl (
        hostId TEXT NOT NULL REFERENCES host(id) ON DELETE CASCADE,
        userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
        level TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        PRIMARY KEY (hostId, userId)
      )");
      Exec(conn, tx, @"CREATE TABLE audit (
        id INTEGER PRIMARY KEY,
        userId TEXT NOT NULL,
        hostId TEXT NULL,
        sessionId TEXT NULL,
        action TEXT NOT NULL,
        ts TEXT NOT NULL
      )");
      Exec(conn, tx, "CREATE INDEX audit_host ON audit (hostId, id)");
    }),
  ];

  public static readonly Migration[] User = [
    USER_SESSION_MUTE_SUBAGENTS,
    USER_ARTIFACT_SENT,
    USER_WIDGET_DISABLED,
    USER_SESSION_INBOX,
    USER_INVOKED_BY,
    USER_WIDGET_ERRORS,
    USER_WIDGETS,
    USER_HIDDEN_SESSIONS,
    USER_DROP_QUEUE,
    new(1797178331, "Init", (conn, tx) => {
      Exec(conn, tx, @"CREATE TABLE session (
        id TEXT PRIMARY KEY,
        hostId TEXT NOT NULL,
        parentSessionId TEXT NULL,
        runId TEXT NULL,
        status TEXT NOT NULL,
        model TEXT NULL,
        thinking TEXT NULL,
        leafId TEXT NULL,
        enc BLOB NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )");
      Exec(conn, tx, "CREATE INDEX session_host ON session (hostId, updatedAt)");
      Exec(conn, tx, "CREATE INDEX session_parent ON session (parentSessionId)");
      Exec(conn, tx, @"CREATE TABLE entry (
        seq INTEGER PRIMARY KEY,
        sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        entryId TEXT NOT NULL,
        parentEntryId TEXT NULL,
        type TEXT NOT NULL,
        role TEXT NULL,
        ts TEXT NOT NULL,
        enc BLOB NOT NULL,
        UNIQUE (sessionId, entryId)
      )");
      Exec(conn, tx, @"CREATE TABLE queue_item (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        pos REAL NOT NULL,
        enc BLOB NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )");
      Exec(conn, tx, "CREATE INDEX queue_session ON queue_item (sessionId, pos)");
      Exec(conn, tx, @"CREATE TABLE artifact (
        id TEXT PRIMARY KEY,
        sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
        mime TEXT NOT NULL,
        size INTEGER NOT NULL,
        enc BLOB NOT NULL,
        createdAt TEXT NOT NULL
      )");
    }),
  ];
}
