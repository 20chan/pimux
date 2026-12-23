using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;
using Aggregator.Sockets;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Aggregator.Controllers;

// HTML widgets on the web (Widget, WidgetFrame). Reading follows the host's read access; changing a widget's state or
// what a session pins needs drive.
[Authorize]
public class WidgetController: Controller {
  // The session's host's global and built-in widgets and its project's (scope = the session's folder), pinned ones flagged.
  [HttpGet("api/hosts/{hostId}/sessions/{sessionId}/widgets")]
  public async Task<IActionResult> ForSession(string hostId, string sessionId) {
    var (host, session) = await ResolveSession(hostId, sessionId, Access.READ);
    var pinned = await Widget.Pinned(host.userId, session.id);
    return Ok((await Widget.List(host.userId, host.id))
      .Where(w => !w.disabled && (w.scope is Widget.GLOBAL or Widget.BUILTIN || w.scope == session.cwd))
      .Select(w => Summary(w, pinned.Contains(w.id))));
  }

  // Every widget of the machine, its project ones with their folder: the machines page.
  [HttpGet("api/hosts/{hostId}/widgets")]
  public async Task<IActionResult> ForHost(string hostId) {
    var (host, _) = await Access.Require(HttpContext.User, hostId, Access.READ);
    return Ok((await Widget.List(host.userId, host.id)).Select(w => Summary(w, false)));
  }

  [HttpGet("api/hosts/{hostId}/widgets/{id}")]
  public async Task<IActionResult> Get(string hostId, string id) {
    var (host, widget) = await Resolve(hostId, id, Access.READ);
    var (state, revision) = await Widget.State(host.userId, widget.id);
    var detail = Summary(widget, false);
    detail["versions"] = new JsonArray((await Widget.Versions(host.userId, widget.id))
      .Select(v => (JsonNode)new JsonObject { ["version"] = v.version, ["createdAt"] = v.createdAt }).ToArray());
    detail["state"] = state;
    detail["revision"] = revision;
    detail["people"] = JsonSerializer.SerializeToNode(WidgetFrames.People(widget.id), JsonSerializerOptions.Web);
    return Content(detail.ToJsonString(), "application/json");
  }

  public record FrameRequest(int? version);

  [HttpPost("api/hosts/{hostId}/widgets/{id}/frame")]
  public async Task<IActionResult> Frame(string hostId, string id, [FromBody] FrameRequest req) {
    var (host, widget) = await Resolve(hostId, id, Access.READ);
    var version = req.version ?? widget.latest;
    if (version < 1 || version > widget.latest) {
      return NotFound(new { error = "no such version" });
    }
    return Ok(new { url = WidgetFrame.Url(host.userId, widget.id, version) });
  }

  public record StateRequest([Required] JsonArray ops);

  [HttpPut("api/hosts/{hostId}/widgets/{id}/state")]
  public async Task<IActionResult> ChangeState(string hostId, string id, [FromBody] StateRequest req) {
    var (host, widget) = await Resolve(hostId, id, Access.DRIVE);
    var (_, revision) = await Widget.Change(host.userId, widget.id, req.ops);
    HostSocket.PublishHost(host.id, "widget", null, widget.id);
    return Ok(new { revision });
  }

  public record EnabledRequest(bool enabled);

  // Owner only (settings): a widget turned off is left out of every session's widgets on the machine.
  [HttpPut("api/hosts/{hostId}/widgets/{id}/enabled")]
  public async Task<IActionResult> SetEnabled(string hostId, string id, [FromBody] EnabledRequest req) {
    var (host, widget) = await Resolve(hostId, id, Access.OWNER);
    await Widget.SetDisabled(host.userId, widget.id, !req.enabled);
    await Audit.Add(HttpContext.User.UserId(), host.id, null, req.enabled ? "widget.on" : "widget.off");
    HostSocket.PublishHost(host.id, "widget", null, widget.id);
    return NoContent();
  }

  public record GitRequest([Required] string op, JsonElement? args);

  // A widget's `pi.git`: read-only git in the session's folder, run by the session's pi, or by the host daemon when
  // that pi isn't running. Drive access: it reads the project's code, more than watching a session shows.
  [HttpPost("api/hosts/{hostId}/sessions/{sessionId}/git")]
  public async Task<IActionResult> Git(string hostId, string sessionId, [FromBody] GitRequest req) {
    var (host, session) = await ResolveSession(hostId, sessionId, Access.DRIVE);
    if (req.op is not ("log" or "show" or "status")) {
      return BadRequest(new { error = "op is log, show or status" });
    }
    var args = req.args is { ValueKind: JsonValueKind.Object } a ? JsonNode.Parse(a.GetRawText()) : new JsonObject();
    var message = new JsonObject { ["type"] = "git", ["op"] = req.op, ["args"] = args };
    // The session's pi first (its own folder); the host daemon when it isn't running, or runs a plugin from before git.
    if (HostHub.Get(host.userId, session.id) is { readOnly: false } live) {
      try {
        message["sessionId"] = session.id;
        return Content((await live.connection.Request(message, TimeSpan.FromSeconds(30))).GetRawText(), "application/json");
      } catch (HttpError e) when (e.Message.StartsWith("unsupported command")) {
        message.Remove("sessionId");
        message.Remove("reqId");
      }
    }
    var daemon = HostHub.Daemon(host.id)
      ?? throw new HttpError(409, $"this session's pi can't read git (an older pimux plugin: /reload it), and {host.name} has no host daemon to do it");
    message["cwd"] = session.cwd;
    JsonElement result;
    try {
      result = await daemon.Request(message, TimeSpan.FromSeconds(30));
    } catch (HttpError e) when (e.Message.StartsWith("unsupported command") || e.Message.Contains("predates")) {
      throw new HttpError(409, $"pimux on {host.name} is older than git for widgets: /reload the session's pi, or update and restart the host daemon");
    }
    return Content(result.GetRawText(), "application/json");
  }

  public record FrameReport(int version, bool visible, string? value, string? sessionId);

  // A page's frame of the widget is open (sent at its load, every 15 s, and when it changes): presence.
  [HttpPut("api/hosts/{hostId}/widgets/{id}/frames/{frame}")]
  public async Task<IActionResult> ReportFrame(string hostId, string id, string frame, [FromBody] FrameReport req) {
    var (host, widget) = await Resolve(hostId, id, Access.READ);
    var me = await Aggregator.User.Get(HttpContext.User.UserId()) ?? throw new HttpError(401, "no such user");
    return Ok(WidgetFrames.Report(host, widget.id, frame, me.id, me.name, req.version, req.visible, req.value, req.sessionId));
  }

  [HttpDelete("api/hosts/{hostId}/widgets/{id}/frames/{frame}")]
  public IActionResult CloseFrame(string hostId, string id, string frame) {
    WidgetFrames.Close(id, frame, HttpContext.User.UserId());
    return NoContent();
  }

  public record FrameAnswer([Required] string askId, bool ok, string? json, string? error);

  // What code the agent ran in this frame (widget_run) answered.
  [HttpPost("api/hosts/{hostId}/widgets/{id}/frames/{frame}/answer")]
  public IActionResult Answer(string hostId, string id, string frame, [FromBody] FrameAnswer req) {
    WidgetFrames.Answer(id, frame, HttpContext.User.UserId(), req.askId, req.ok, req.json, req.error?[..Math.Min(req.error.Length, 2000)]);
    return NoContent();
  }

  public record ErrorsReport(int version, string? sessionId, [Required] string[] texts);

  // Errors a frame hit (console errors, uncaught errors, blocked resources): kept for the newest version, and new ones
  // go to the session the frame is shown in, for its agent, when the reporter could prompt it anyway.
  [HttpPost("api/hosts/{hostId}/widgets/{id}/errors")]
  public async Task<IActionResult> Errors(string hostId, string id, [FromBody] ErrorsReport req) {
    var (host, widget) = await Resolve(hostId, id, Access.READ);
    var me = await Aggregator.User.Get(HttpContext.User.UserId()) ?? throw new HttpError(401, "no such user");
    var texts = req.texts.Where(t => !string.IsNullOrWhiteSpace(t)).Take(Widget.MAX_ERRORS)
      .Select(t => t[..Math.Min(t.Length, 2000)]);
    var added = await Widget.AddErrors(host.userId, widget.id, req.version, texts, me.name);
    if (added.Length > 0 && req.sessionId != null && await Access.LevelOf(host, me.id) != Access.READ
        && HostHub.Get(host.userId, req.sessionId) is { } live
        && live.info.hostId == host.id) {
      await live.connection.Send(new JsonObject {
        ["type"] = "widget_errors",
        ["sessionId"] = req.sessionId,
        ["name"] = widget.name,
        ["scope"] = widget.scope,
        ["version"] = req.version,
        ["errors"] = new JsonArray(added.Select(e => (JsonNode)new JsonObject { ["text"] = e.text, ["by"] = e.by }).ToArray()),
      });
    }
    return NoContent();
  }

  public record PinRequest(bool pinned);

  [HttpPut("api/hosts/{hostId}/sessions/{sessionId}/widgets/{id}/pin")]
  public async Task<IActionResult> Pin(string hostId, string sessionId, string id, [FromBody] PinRequest req) {
    var (host, session) = await ResolveSession(hostId, sessionId, Access.DRIVE);
    var widget = await Widget.Get(host.userId, id);
    if (widget?.hostId != host.id) {
      return NotFound(new { error = "widget not found" });
    }
    await Widget.Pin(host.userId, session.id, id, req.pinned);
    HostSocket.PublishHost(host.id, "widget", session.id, id);
    return NoContent();
  }

  // The frame's page. No sign-in: the sealed token in the address is the permission, and it names one version.
  [AllowAnonymous]
  [HttpGet("w/{token}")]
  public async Task<IActionResult> FramePage(string token) {
    if (WidgetFrame.Open(token) is not var (userId, widgetId, version)) {
      return NotFound();
    }
    var html = await Widget.Html(userId, widgetId, version);
    if (html == null) {
      return NotFound();
    }
    Response.Headers.ContentSecurityPolicy = WidgetFrame.CSP;
    Response.Headers.XFrameOptions = "SAMEORIGIN";
    Response.Headers.CacheControl = "no-store";
    Response.Headers["X-Content-Type-Options"] = "nosniff";
    Response.Headers["Referrer-Policy"] = "no-referrer";
    return Content(WidgetFrame.Page(html), "text/html; charset=utf-8");
  }

  public static JsonObject Summary(Widget w, bool pinned) => new() {
    ["id"] = w.id,
    ["name"] = w.name,
    ["scope"] = w.scope is Widget.GLOBAL or Widget.BUILTIN ? w.scope : "project",
    ["title"] = w.title,
    ["description"] = w.description,
    ["latest"] = w.latest,
    ["updatedAt"] = w.updatedAt,
    ["pinned"] = pinned,
    // A project widget's folder: on the machines page, where widgets of several projects show together.
    ["folder"] = w.scope is Widget.GLOBAL or Widget.BUILTIN ? null : w.scope,
    ["removed"] = w.removedAt != null,
    ["enabled"] = !w.disabled,
  };

  async Task<(Host host, Widget widget)> Resolve(string hostId, string id, string level) {
    var (host, _) = await Access.Require(HttpContext.User, hostId, level);
    var widget = await Widget.Get(host.userId, id);
    if (widget?.hostId != host.id) {
      throw new HttpError(404, "widget not found");
    }
    return (host, widget.Value);
  }

  async Task<(Host host, Session session)> ResolveSession(string hostId, string sessionId, string level) {
    var (host, _) = await Access.Require(HttpContext.User, hostId, level);
    var session = await Session.Get(host.userId, sessionId);
    if (session?.hostId != host.id) {
      throw new HttpError(404, "session not found");
    }
    return (host, session.Value);
  }
}
