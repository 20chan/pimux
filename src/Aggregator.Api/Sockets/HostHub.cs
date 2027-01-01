using System.Collections.Concurrent;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

public record UiWait(string kind, string? title);
public record QueuedPrompt(string mode, string text, string? id = null, int? images = null);
public record LiveContext(int? tokens, int window);
// ask: the agent's open question (protocol `Ask`), passed on as it came.
// fast: the fast-mode extension applies to the model. branch, statuses: pi's footer (git branch; extensions' `setStatus` texts with ANSI colors), for the web's subtitle and status line.
public record LiveState(bool busy, bool pending, UiWait? waitingUi, QueuedPrompt[]? queue = null, bool? queuePaused = null, LiveContext? context = null,
  string? branch = null, Dictionary<string, string>? statuses = null, bool? fast = null, JsonElement? ask = null);

// What is connected right now. Nothing here is persisted; a restart starts empty and hosts reconnect.
public class LiveSession(string userId, Session info, HostConnection connection, bool readOnly) {
  public readonly string userId = userId;
  public Session info = info;
  public HostConnection connection = connection;
  public readonly bool readOnly = readOnly;
  public LiveState state = new(false, false, null);
  public JsonElement? uiRequest;
  // Start of the latest assistant reply: the body of the "done" notification.
  public string? lastReply;
  // The run under way was started by a subagent's result (pi-subagents' notify message), not by a prompt.
  public bool subagentRun;
  // For IdleStop: last work, prompt or open page; warm: only started by opening its page, nothing sent since.
  public DateTime usedAt = DateTime.UtcNow;
  public bool warm;

  public void Used() {
    usedAt = DateTime.UtcNow;
    warm = false;
  }
}

public static class HostHub {
  static readonly ConcurrentDictionary<HostConnection, byte> connections = new();
  static readonly ConcurrentDictionary<string, LiveSession> sessions = new();
  // A daemon can report a dialog before the pi process it started has announced its session.
  static readonly ConcurrentDictionary<string, JsonElement> heldUiRequests = new();

  static string Key(string userId, string sessionId) => $"{userId}/{sessionId}";

  public static void Add(HostConnection connection) => connections.TryAdd(connection, 0);

  public static string[] Remove(HostConnection connection) {
    connections.TryRemove(connection, out _);
    connection.FailPending();
    var removed = new List<string>();
    foreach (var sessionId in connection.sessionIds.Keys) {
      if (Detach(connection, sessionId)) {
        removed.Add(sessionId);
      }
    }
    return removed.ToArray();
  }

  public static LiveSession Attach(HostConnection connection, Session info, bool readOnly) {
    connection.sessionIds.TryAdd(info.id, 0);
    var live = sessions.AddOrUpdate(
      Key(connection.userId, info.id),
      _ => new LiveSession(connection.userId, info, connection, readOnly),
      (_, existing) => {
        existing.info = info;
        existing.connection = connection;
        return existing;
      });
    if (connection.managedBy != null && heldUiRequests.TryRemove(Key(connection.userId, info.id), out var request)) {
      live.uiRequest = request;
    }
    return live;
  }

  // Only the connection that currently owns the session may detach it (a newer one may have taken over).
  // With two pi on one session (a terminal opened while the daemon ran it), the other one takes over
  // instead of the session going offline. Its next state report replaces the stale state.
  public static bool Detach(HostConnection connection, string sessionId) {
    connection.sessionIds.TryRemove(sessionId, out _);
    var key = Key(connection.userId, sessionId);
    if (!sessions.TryGetValue(key, out var live) || live.connection != connection) {
      return false;
    }
    var other = connections.Keys.FirstOrDefault(c => c != connection && c.userId == connection.userId && c.sessionIds.ContainsKey(sessionId));
    if (other != null) {
      live.connection = other;
      live.state = new(false, false, null);
      live.uiRequest = null;
      return false;
    }
    return sessions.TryRemove(new KeyValuePair<string, LiveSession>(key, live));
  }

  public static void HoldUiRequest(string userId, string sessionId, JsonElement request) =>
    heldUiRequests[Key(userId, sessionId)] = request;

  public static void ReleaseUiRequest(string userId, string sessionId) =>
    heldUiRequests.TryRemove(Key(userId, sessionId), out _);

  // Footer statuses a host daemon reports for the sessions it runs (their pi is in RPC mode: no footer to read).
  static readonly ConcurrentDictionary<string, Dictionary<string, string>> rpcStatuses = new();

  public static void SetRpcStatuses(string userId, string sessionId, Dictionary<string, string> statuses) =>
    rpcStatuses[Key(userId, sessionId)] = statuses;

  /** At most 20, each key 60 and text 300 characters: they come from the machine and go to every viewer. */
  public static Dictionary<string, string>? ClipStatuses(Dictionary<string, string>? statuses) =>
    statuses?.Take(20).ToDictionary(p => p.Key[..Math.Min(p.Key.Length, 60)], p => p.Value[..Math.Min(p.Value.Length, 300)]);

  public static LiveSession? Get(string userId, string sessionId) => sessions.GetValueOrDefault(Key(userId, sessionId));

  public static ICollection<LiveSession> All => sessions.Values;

  // Last known of a session whose pi stopped, shown until it runs again: its branch, and its commands (the complete
  // endpoint's list for an empty query). Memory only: lost on restart, then known again once it runs.
  static readonly ConcurrentDictionary<string, string?> lastBranch = new();
  static readonly ConcurrentDictionary<string, string> lastCommands = new();

  public static void KeepBranch(string userId, string sessionId, string? branch) => lastBranch[Key(userId, sessionId)] = branch;

  public static void KeepCommands(string userId, string sessionId, string json) => lastCommands[Key(userId, sessionId)] = json;

  public static string? LastCommands(string userId, string sessionId) => lastCommands.GetValueOrDefault(Key(userId, sessionId));

  public static LiveSession Require(string userId, string sessionId) =>
    Get(userId, sessionId) ?? throw new HttpError(409, "session is not connected");

  public static LiveSession RequireDrivable(string userId, string sessionId) {
    var live = Require(userId, sessionId);
    if (live.readOnly) {
      throw new HttpError(409, "subagent sessions are read-only");
    }
    return live;
  }

  public static bool IsOnline(string hostId) => connections.Keys.Any(c => c.host.id == hostId);

  public static HostConnection? Daemon(string hostId) => connections.Keys.FirstOrDefault(c => c.host.id == hostId && c.daemon);

  public static HostConnection? DaemonOf(HostConnection managed) =>
    connections.Keys.FirstOrDefault(c => c.daemon && c.host.id == managed.host.id && c.processId == managed.managedBy);

  public static void CloseHost(string hostId) {
    foreach (var connection in connections.Keys.Where(c => c.host.id == hostId)) {
      _ = connection.socket.CloseOutputAsync((System.Net.WebSockets.WebSocketCloseStatus)HostSocket.CLOSE_REVOKED, "revoked", CancellationToken.None);
    }
  }

  public static JsonObject StateJson(string userId, LiveSession? live, Session session) => new() {
    ["connected"] = live != null,
    ["readOnly"] = live?.readOnly ?? session.parentSessionId != null,
    ["live"] = live == null ? null : JsonSerializer.SerializeToNode(live.state),
    ["name"] = session.name,
    ["title"] = session.title,
    ["cwd"] = session.cwd,
    ["model"] = session.model,
    ["thinking"] = session.thinking,
    ["leafId"] = session.leafId,
    ["daemon"] = live?.connection.managedBy != null,
    ["uiRequest"] = live?.uiRequest == null ? null : JsonNode.Parse(live.uiRequest.Value.GetRawText()),
    ["branch"] = live != null ? live.state.branch : lastBranch.GetValueOrDefault(Key(userId, session.id)),
    ["statuses"] = live == null ? null
      : JsonSerializer.SerializeToNode(live.state.statuses ?? rpcStatuses.GetValueOrDefault(Key(live.userId, session.id))),
  };
}
