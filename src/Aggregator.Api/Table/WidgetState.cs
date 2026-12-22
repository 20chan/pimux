using Aggregator.Plugins;
using System.Text.Json.Nodes;

namespace Aggregator;

// A widget's state: one JSON object, changed by ops that address paths from its root, so two people changing
// different keys never collide (the last change wins per key). The plugin's bridge diffs a change into the same ops.
//   ["s", path, value]  set: the parent must exist (an object, or an array with the index in range or one past its end)
//   ["d", path]         delete: a key or index that isn't there is no error
// A path is a list of object keys (strings) and array indexes (integers); an empty one is the root, which only a set
// of an object may replace.
public static class WidgetState {
  public const int MAX_BYTES = 1024 * 1024;
  public const int MAX_OPS = 200;

  public static JsonObject Apply(JsonObject state, JsonArray ops) {
    if (ops.Count is 0 or > MAX_OPS) {
      throw new HttpError(400, $"a change has 1-{MAX_OPS} ops");
    }
    var next = (JsonObject)state.DeepClone();
    foreach (var op in ops) {
      if (op is not JsonArray { Count: >= 2 } parts || parts[0]?.GetValueKind() != System.Text.Json.JsonValueKind.String
          || parts[1] is not JsonArray path) {
        throw new HttpError(400, "an op is [\"s\", path, value] or [\"d\", path]");
      }
      var kind = parts[0]!.GetValue<string>();
      if (kind == "s" && parts.Count == 3) {
        next = Set(next, path, parts[2]?.DeepClone());
      } else if (kind == "d" && parts.Count == 2) {
        Delete(next, path);
      } else {
        throw new HttpError(400, "an op is [\"s\", path, value] or [\"d\", path]");
      }
    }
    if (System.Text.Encoding.UTF8.GetByteCount(next.ToJsonString()) > MAX_BYTES) {
      throw new HttpError(413, $"the state would be larger than {MAX_BYTES / 1024 / 1024} MiB");
    }
    return next;
  }

  static JsonObject Set(JsonObject root, JsonArray path, JsonNode? value) {
    if (path.Count == 0) {
      return value as JsonObject ?? throw new HttpError(400, "the state's root is an object");
    }
    var parent = Walk(root, path, path.Count - 1) ?? throw new HttpError(400, $"no such path: {path.ToJsonString()}");
    var last = path[^1];
    if (parent is JsonObject obj && Key(last) is { } key) {
      obj[key] = value;
    } else if (parent is JsonArray arr && Index(last) is { } index && index <= arr.Count) {
      if (index == arr.Count) {
        arr.Add(value);
      } else {
        arr[index] = value;
      }
    } else {
      throw new HttpError(400, $"no such path: {path.ToJsonString()}");
    }
    return root;
  }

  static void Delete(JsonObject root, JsonArray path) {
    if (path.Count == 0) {
      throw new HttpError(400, "the state's root can't be deleted");
    }
    var parent = Walk(root, path, path.Count - 1);
    if (parent is JsonObject obj && Key(path[^1]) is { } key) {
      obj.Remove(key);
    } else if (parent is JsonArray arr && Index(path[^1]) is { } index && index < arr.Count) {
      arr.RemoveAt(index);
    }
  }

  // The node the first `count` steps of `path` lead to, or null.
  static JsonNode? Walk(JsonNode node, JsonArray path, int count) {
    JsonNode? current = node;
    for (var i = 0; i < count && current != null; i++) {
      current = current switch {
        JsonObject obj when Key(path[i]) is { } key => obj[key],
        JsonArray arr when Index(path[i]) is { } index && index < arr.Count => arr[index],
        _ => null,
      };
    }
    return current;
  }

  static string? Key(JsonNode? step) =>
    step?.GetValueKind() == System.Text.Json.JsonValueKind.String ? step.GetValue<string>() : null;

  static int? Index(JsonNode? step) =>
    step?.GetValueKind() == System.Text.Json.JsonValueKind.Number && step.AsValue().TryGetValue<int>(out var i) && i >= 0 ? i : null;
}
