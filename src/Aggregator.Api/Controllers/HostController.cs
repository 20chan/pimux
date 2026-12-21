using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using System.Text.Json.Nodes;
using Aggregator.Plugins;
using Aggregator.Sockets;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;

namespace Aggregator.Controllers;

[Authorize]
[Route("api/hosts")]
public class HostController: Controller {
  [HttpGet("")]
  public async Task<IActionResult> List() {
    var result = new List<object>();
    foreach (var (h, access) in await Host.ListVisible(HttpContext.User.UserId())) {
      var owner = access == Access.OWNER ? null : await Aggregator.User.Get(h.userId);
      result.Add(new {
        h.id,
        h.name,
        h.lastSeenAt,
        h.revokedAt,
        h.createdAt,
        access,
        ownerName = owner?.name,
        online = HostHub.IsOnline(h.id),
        daemon = HostHub.Daemon(h.id) != null,
      });
    }
    return Ok(result);
  }

  [HttpPost("pairing-codes")]
  public async Task<IActionResult> CreatePairingCode() {
    var userId = HttpContext.User.UserId();
    var (code, expiresAt) = await PairingCode.Create(userId);
    await Audit.Add(userId, null, null, "pairing-code.create");
    return Ok(new { code, expiresAt });
  }

  public record PairRequest([Required] string code, [Required] string hostName);

  [AllowAnonymous]
  [EnableRateLimiting("pair")]
  [HttpPost("pair")]
  public async Task<IActionResult> Pair([FromBody] PairRequest req) {
    var hostName = req.hostName.Trim();
    if (hostName.Length is 0 or > 64) {
      return BadRequest(new { error = "hostName must be 1-64 characters" });
    }

    var userId = await PairingCode.Consume(req.code);
    if (userId == null) {
      return BadRequest(new { error = "invalid or expired pairing code" });
    }

    var (host, existed, token) = await Host.Pair(userId, hostName);
    await Audit.Add(userId, host.id, null, existed ? "host.repair" : "host.pair");
    return Ok(new { hostId = host.id, hostName = host.name, token });
  }

  [HttpGet("{id}/resumable")]
  public async Task<IActionResult> Resumable(string id) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    var result = await RequireDaemon(host.id).Request(new JsonObject { ["type"] = "listResumable" });
    var hidden = await HiddenSession.Ids(host.userId);
    var visible = new JsonArray(result.EnumerateArray()
      .Where(s => !hidden.Contains(s.GetProperty("id").GetString() ?? ""))
      .Select(s => JsonNode.Parse(s.GetRawText()))
      .ToArray());
    return Content(visible.ToJsonString(), "application/json");
  }

  // Hidden sessions of the caller's machines, for the unhide list.
  [HttpGet("hidden")]
  public async Task<IActionResult> Hidden() {
    var userId = HttpContext.User.UserId();
    var own = (await Host.List(userId)).ToDictionary(h => h.id);
    return Ok((await HiddenSession.List(userId))
      .Where(h => own.ContainsKey(h.hostId))
      .Select(h => new { h.id, h.hostId, hostName = own[h.hostId].name, h.title, h.hiddenAt }));
  }

  public record HiddenRequest(bool hidden, string? title);

  // Hides a session (mirrored or only on disk) from the lists, or shows it again. It also comes back
  // by itself when a pi opens it again.
  [HttpPut("{id}/sessions/{sessionId}/hidden")]
  public async Task<IActionResult> SetHidden(string id, string sessionId, [FromBody] HiddenRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    if (req.hidden) {
      if (HostHub.Get(host.userId, sessionId) != null) {
        return Conflict(new { error = "session is running; close it in pi first" });
      }
      await HiddenSession.Add(host.userId, host.id, sessionId, req.title?.Trim() is { Length: > 0 } t ? t[..Math.Min(t.Length, 200)] : null);
    } else {
      await HiddenSession.Remove(host.userId, sessionId);
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, sessionId, req.hidden ? "session.hide" : "session.unhide");
    Sockets.HostSocket.PublishHost(host.id, "session", sessionId);
    return NoContent();
  }

  public record SpawnRequest([Required] string cwd, string? sessionFile, string? sessionId, bool force = false);

  // Starts a headless pi on the host (new session in cwd, or resumes sessionFile). A session that is
  // already running somewhere (a terminal pi with the plugin) is returned as is: a second pi on the
  // same session file would diverge from the first.
  [HttpPost("{id}/spawn")]
  public async Task<IActionResult> Spawn(string id, [FromBody] SpawnRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    if (req.sessionId != null && HostHub.Get(host.userId, req.sessionId) != null) {
      return Ok(new { sessionId = req.sessionId });
    }
    var daemon = RequireDaemon(host.id);
    await Audit.Add(HttpContext.User.UserId(), host.id, req.sessionId, req.sessionFile == null ? "spawn" : req.force ? "resume.force" : "resume");
    var cmd = new JsonObject { ["type"] = "spawn", ["cwd"] = req.cwd, ["force"] = req.force };
    if (req.sessionFile != null) {
      cmd["sessionFile"] = req.sessionFile;
    }
    var result = await daemon.Request(cmd, TimeSpan.FromSeconds(90));
    return Content(result.GetRawText(), "application/json");
  }

  [HttpGet("{id}/shares")]
  public async Task<IActionResult> Shares(string id) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    return Ok(await HostAcl.List(host.id));
  }

  public record ShareRequest([Required] string email, [Required] string level);

  [HttpPut("{id}/shares")]
  public async Task<IActionResult> Share(string id, [FromBody] ShareRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    if (req.level is not (Access.READ or Access.DRIVE)) {
      return BadRequest(new { error = "level must be read or drive" });
    }
    var user = await Aggregator.User.GetByEmailOrUsername(req.email.Trim());
    if (user == null) {
      return NotFound(new { error = "no user with that email or username; OIDC users need to log in once first" });
    }
    if (user.Value.id == host.userId) {
      return BadRequest(new { error = "that's you" });
    }
    await HostAcl.Set(host.id, user.Value.id, req.level);
    await Audit.Add(HttpContext.User.UserId(), host.id, null, $"share.{req.level} {user.Value.email}");
    HostSocket.PublishHost(host.id, "host", null);
    return NoContent();
  }

  [HttpDelete("{id}/shares/{userId}")]
  public async Task<IActionResult> Unshare(string id, string userId) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    if (!await HostAcl.Remove(host.id, userId)) {
      return NotFound();
    }
    var removed = await Aggregator.User.Get(userId);
    await Audit.Add(HttpContext.User.UserId(), host.id, null, $"unshare {removed?.email ?? userId}");
    return NoContent();
  }

  [HttpGet("{id}/audit")]
  public async Task<IActionResult> AuditLog(string id) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    return Ok(await Audit.ListForHost(host.id, 200));
  }

  public record ImportRequest([Required] string sessionFile);

  // Mirrors a closed session file read-only, without starting pi (it shows as offline).
  [HttpPost("{id}/import")]
  public async Task<IActionResult> Import(string id, [FromBody] ImportRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    var daemon = RequireDaemon(host.id);
    Task<JsonElement> ReadPage(long start) => daemon.Request(new JsonObject {
      ["type"] = "readSession",
      ["file"] = req.sessionFile,
      ["start"] = start,
    }, TimeSpan.FromSeconds(60));

    // The file comes in pages (each frame stays small), stored as they arrive.
    var page = await ReadPage(0);
    var session = HostSocket.ToSession(host.id, page.GetProperty("session")) with { status = Session.OFFLINE };
    if (HostHub.Get(host.userId, session.id) != null) {
      return Ok(new { sessionId = session.id });
    }

    var existed = await Session.Get(host.userId, session.id) != null;
    try {
      await Session.Upsert(host.userId, session);
      JsonElement? last = null;
      while (true) {
        foreach (var entry in page.GetProperty("entries").EnumerateArray()) {
          await Entry.Insert(host.userId, session.id, await Artifact.ExtractImages(host.userId, session.id, entry));
          last = entry;
        }
        // No `next`: the last page, or a daemon from before paging that sent everything at once.
        if (!page.TryGetProperty("next", out var next) || next.ValueKind != JsonValueKind.Number) {
          break;
        }
        page = await ReadPage(next.GetInt64());
      }
      var lastActivity = last is { } l && l.TryGetProperty("timestamp", out var ts) && ts.TryGetDateTime(out var t)
        ? t.ToUniversalTime()
        : DateTime.UtcNow;
      await Session.Upsert(host.userId, session, lastActivity);
    } catch when (!existed) {
      // A half-imported session would look complete in the lists; the next open starts over.
      Artifact.DeleteFiles(host.userId, await Session.Delete(host.userId, session.id));
      throw;
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, session.id, "import");
    HostSocket.PublishHost(host.id, "session", session.id);
    return Ok(new { sessionId = session.id });
  }

  static HostConnection RequireDaemon(string hostId) =>
    HostHub.Daemon(hostId) ?? throw new HttpError(409, "no pi-agg host daemon is running on this machine");

  public record RenameRequest([Required] string name);

  [HttpPatch("{id}")]
  public async Task<IActionResult> Rename(string id, [FromBody] RenameRequest req) {
    var name = req.name.Trim();
    if (name.Length is 0 or > 64) {
      return BadRequest(new { error = "name must be 1-64 characters" });
    }
    return await Host.Rename(HttpContext.User.UserId(), id, name) ? NoContent() : NotFound();
  }

  [HttpDelete("{id}")]
  public async Task<IActionResult> Revoke(string id) {
    var userId = HttpContext.User.UserId();
    if (!await Host.Revoke(userId, id)) {
      return NotFound();
    }
    HostHub.CloseHost(id);
    await Audit.Add(userId, id, null, "host.revoke");
    return NoContent();
  }
}
