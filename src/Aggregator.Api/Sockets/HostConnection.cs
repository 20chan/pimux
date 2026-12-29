using System.Collections.Concurrent;
using System.Net.WebSockets;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// One pi process (or host daemon) connected over /ws/host.
public class HostConnection(WebSocket socket, Host host, string processId, bool daemon, string? managedBy, CancellationToken ct) {
  public readonly WebSocket socket = socket;
  public readonly Host host = host;
  public readonly string processId = processId;
  public readonly bool daemon = daemon;
  // processId of the daemon that started this pi process; its dialogs come in through that daemon.
  public readonly string? managedBy = managedBy;
  public readonly ConcurrentDictionary<string, byte> sessionIds = new();

  readonly SemaphoreSlim sendLock = new(1, 1);
  readonly ConcurrentDictionary<string, TaskCompletionSource<JsonElement>> pending = new();

  public string userId => host.userId;

  public async Task Send(JsonObject message) {
    var bytes = JsonSerializer.SerializeToUtf8Bytes(message);
    await sendLock.WaitAsync(ct);
    try {
      await socket.SendAsync(bytes, WebSocketMessageType.Text, true, ct);
    } finally {
      sendLock.Release();
    }
  }

  // Sends a command and waits for its `result` frame. Throws HttpError(502) on host-side failure.
  public async Task<JsonElement> Request(JsonObject message, TimeSpan? timeout = null) {
    var reqId = Database.NewId();
    message["reqId"] = reqId;
    var tcs = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
    pending[reqId] = tcs;
    try {
      await Send(message);
      var result = await tcs.Task.WaitAsync(timeout ?? TimeSpan.FromSeconds(30));
      if (!result.GetProperty("ok").GetBoolean()) {
        var error = result.TryGetProperty("error", out var e) ? e.GetString() : "host error";
        throw new HttpError(502, error ?? "host error");
      }
      return result.TryGetProperty("data", out var data) ? data.Clone() : default;
    } catch (TimeoutException) {
      throw new HttpError(504, "host did not answer");
    } finally {
      pending.TryRemove(reqId, out _);
    }
  }

  public void Resolve(JsonElement result) {
    var reqId = result.GetProperty("reqId").GetString();
    if (reqId != null && pending.TryRemove(reqId, out var tcs)) {
      tcs.TrySetResult(result.Clone());
    }
  }

  public void FailPending() {
    foreach (var (_, tcs) in pending) {
      tcs.TrySetException(new HttpError(503, "host disconnected"));
    }
    pending.Clear();
  }
}
