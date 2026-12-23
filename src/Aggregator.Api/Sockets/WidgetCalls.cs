using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Aggregator.Plugins;

namespace Aggregator.Sockets;

// The plugin's calls about widgets (`call` frames, answered with `reply`): it uploads the widget folders it watches,
// and its agent tools show, read and change them. A host only ever reaches its own widgets.
public static partial class WidgetCalls {
  [GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")]
  private static partial Regex Name();

  public static async Task<JsonNode?> Handle(HostConnection connection, string method, JsonElement args) {
    var host = connection.host;
    var userId = host.userId;
    var scope = Scope(args);
    if (method == "widget.present") {
      // The folders a scope holds now; the others' widgets are marked removed.
      var names = args.TryGetProperty("names", out var list) && list.ValueKind == JsonValueKind.Array
        ? list.EnumerateArray().Select(v => v.GetString()).OfType<string>().Where(n => Name().IsMatch(n)).ToHashSet()
        : throw new HttpError(400, "names is a list");
      foreach (var id in await Widget.Present(userId, host.id, scope, names)) {
        HostSocket.PublishHost(host.id, "widget", null, id);
      }
      return null;
    }
    var name = Str(args, "name") is { } n && Name().IsMatch(n) ? n : throw new HttpError(400, "a widget's name is its folder's: letters, digits, '.', '_', '-'");
    switch (method) {
      case "widget.upload": {
        var html = Str(args, "html") ?? throw new HttpError(400, "html is required");
        if (System.Text.Encoding.UTF8.GetByteCount(html) > Widget.MAX_HTML_BYTES) {
          throw new HttpError(413, "a widget is at most 2 MiB");
        }
        var hash = Str(args, "hash") ?? throw new HttpError(400, "hash is required");
        var (widget, added) = await Widget.Upload(userId, host.id, scope, name, Clip(Str(args, "title"), 200),
          Clip(Str(args, "description"), 1000), html, hash);
        if (added) {
          HostSocket.PublishHost(host.id, "widget", null, widget.id);
        }
        return new JsonObject { ["id"] = widget.id, ["version"] = widget.latest };
      }
      case "widget.show": {
        var widget = await Require(userId, host.id, scope, name);
        if (Str(args, "sessionId") is { } sessionId && args.TryGetProperty("pin", out var pin) && pin.ValueKind == JsonValueKind.True) {
          if ((await Session.Get(userId, sessionId))?.hostId != host.id) {
            throw new HttpError(404, "session not found");
          }
          await Widget.Pin(userId, sessionId, widget.id, true);
          HostSocket.PublishHost(host.id, "widget", sessionId, widget.id);
        }
        return new JsonObject { ["id"] = widget.id, ["version"] = widget.latest };
      }
      case "widget.state": {
        var widget = await Require(userId, host.id, scope, name);
        var (state, revision) = await Widget.State(userId, widget.id);
        return new JsonObject { ["state"] = state, ["revision"] = revision };
      }
      case "widget.change": {
        var widget = await Require(userId, host.id, scope, name);
        var ops = args.TryGetProperty("ops", out var o) && JsonNode.Parse(o.GetRawText()) is JsonArray array
          ? array
          : throw new HttpError(400, "ops is a list of [\"s\", path, value] and [\"d\", path]");
        var (state, revision) = await Widget.Change(userId, widget.id, ops);
        HostSocket.PublishHost(host.id, "widget", null, widget.id);
        return new JsonObject { ["state"] = state, ["revision"] = revision };
      }
      case "widget.frames": {
        var widget = await Require(userId, host.id, scope, name);
        return JsonSerializer.SerializeToNode(WidgetFrames.People(widget.id).Select(p => new {
          p.frame, p.name, p.since, p.visible, p.version, p.value,
        }), JsonSerializerOptions.Web);
      }
      case "widget.run": {
        var widget = await Require(userId, host.id, scope, name);
        var frame = Str(args, "frame") ?? throw new HttpError(400, "frame is required (widget_frames lists them)");
        var code = Str(args, "code") ?? throw new HttpError(400, "code is required");
        var wait = args.TryGetProperty("waitMs", out var w) && w.TryGetInt32(out var ms) ? ms : WidgetFrames.WAIT_DEFAULT_MS;
        return new JsonObject { ["value"] = await WidgetFrames.Run(widget.id, frame, code, wait) };
      }
      case "widget.read": {
        var widget = await Require(userId, host.id, scope, name);
        var version = args.TryGetProperty("version", out var v) && v.TryGetInt32(out var asked) ? asked : widget.latest;
        var html = await Widget.Html(userId, widget.id, version)
          ?? throw new HttpError(404, $"no version {version} (it has 1 to {widget.latest})");
        return new JsonObject { ["version"] = version, ["latest"] = widget.latest, ["html"] = html };
      }
      case "widget.errors": {
        var widget = await Require(userId, host.id, scope, name);
        return new JsonObject {
          ["version"] = widget.latest,
          ["errors"] = JsonSerializer.SerializeToNode(await Widget.Errors(userId, widget.id), JsonSerializerOptions.Web),
        };
      }
      default:
        throw new HttpError(400, $"unknown call {method}");
    }
  }

  static async Task<Widget> Require(string userId, string hostId, string scope, string name) =>
    await Widget.Find(userId, hostId, scope, name)
      ?? throw new HttpError(404, $"no widget {name} on the server yet: its folder has a widget.html, and the plugin is connected?");

  // "global", or a project's absolute folder.
  static string Scope(JsonElement args) {
    var scope = Str(args, "scope");
    if (scope is Widget.GLOBAL or Widget.BUILTIN || (scope is { Length: > 0 and <= 4096 } && (scope.StartsWith('/') || Path.IsPathRooted(scope)))) {
      return scope;
    }
    throw new HttpError(400, "scope is \"global\", \"builtin\" or a project's absolute folder");
  }

  static string? Str(JsonElement args, string key) =>
    args.ValueKind == JsonValueKind.Object && args.TryGetProperty(key, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

  static string? Clip(string? text, int max) => text is { Length: > 0 } t ? t[..Math.Min(t.Length, max)] : null;
}
