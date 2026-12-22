using System.ComponentModel.DataAnnotations;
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
  // The session's host's global widgets and its project's (scope = the session's folder), pinned ones flagged.
  [HttpGet("api/hosts/{hostId}/sessions/{sessionId}/widgets")]
  public async Task<IActionResult> ForSession(string hostId, string sessionId) {
    var (host, session) = await ResolveSession(hostId, sessionId, Access.READ);
    var pinned = await Widget.Pinned(host.userId, session.id);
    return Ok((await Widget.List(host.userId, host.id))
      .Where(w => w.scope == Widget.GLOBAL || w.scope == session.cwd)
      .Select(w => Summary(w, pinned.Contains(w.id))));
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
    ["scope"] = w.scope == Widget.GLOBAL ? "global" : "project",
    ["title"] = w.title,
    ["description"] = w.description,
    ["latest"] = w.latest,
    ["updatedAt"] = w.updatedAt,
    ["pinned"] = pinned,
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
