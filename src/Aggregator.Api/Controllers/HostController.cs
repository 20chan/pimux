using System.ComponentModel.DataAnnotations;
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
    var agentHosts = await Host.AgentHosts(HttpContext.User.UserId());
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
        agents = agentHosts.Contains(h.id),
        piVersion = await Host.PiVersion(h.id),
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
  // Folders on the machine for a path being typed (new session, moving a session), from its host daemon. None without
  // one, or from a daemon before this: the field takes any path anyway.
  [HttpGet("{id}/dirs")]
  public async Task<IActionResult> Dirs(string id, [FromQuery] string? path) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    var typed = (path ?? "")[..Math.Min((path ?? "").Length, 1000)];
    if (HostHub.Daemon(host.id) is not { } daemon) {
      return Ok(new { dirs = Array.Empty<string>() });
    }
    try {
      var result = await daemon.Request(new JsonObject { ["type"] = "listDirs", ["path"] = typed }, TimeSpan.FromSeconds(10));
      return Content(result.GetRawText(), "application/json");
    } catch (HttpError e) when (e.Message.StartsWith("unsupported command") || e.Message.Contains("predates")) {
      return Ok(new { dirs = Array.Empty<string>() });
    }
  }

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

  public record AgentsRequest(bool allowed);

  // Owner only: whether agents on the owner's other machines may start and prompt sessions on this one.
  [HttpPut("{id}/agents")]
  public async Task<IActionResult> SetAgents(string id, [FromBody] AgentsRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    await Host.SetAgents(host.id, req.allowed);
    await Audit.Add(HttpContext.User.UserId(), host.id, null, req.allowed ? "agents.on" : "agents.off");
    Sockets.HostSocket.PublishHost(host.id, "host", null);
    return NoContent();
  }

  // The machine's pi packages (owner): what its settings.json loads, through its host daemon.
  [HttpGet("{id}/packages")]
  public async Task<IActionResult> Packages(string id) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    var result = await RequireDaemon(host.id).Request(new JsonObject { ["type"] = "packages", ["op"] = "list" });
    if (result.TryGetProperty("pi", out var pi) && pi.TryGetProperty("version", out var version)) {
      await Host.SetPiVersion(host.id, version.GetString());
    }
    return Content(result.GetRawText(), "application/json");
  }

  // Which of them have a newer version (npm, git), as `pi update` sees it: separate, since it asks the network.
  [HttpGet("{id}/packages/updates")]
  public async Task<IActionResult> PackageUpdates(string id) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    var result = await RequireDaemon(host.id).Request(new JsonObject { ["type"] = "packages", ["op"] = "updates" }, TimeSpan.FromMinutes(1));
    return Content(result.GetRawText(), "application/json");
  }

  public record PackageRequest([Required] string op, string? source);

  // install / remove / update (one source, or all) / updatePi run pi on the machine (an install runs the package's own
  // install steps): owner only.
  [HttpPost("{id}/packages")]
  public async Task<IActionResult> ChangePackages(string id, [FromBody] PackageRequest req) {
    var (host, _) = await Access.Require(HttpContext.User, id, Access.OWNER);
    if (req.op is not ("install" or "remove" or "update" or "updatePi" or "enable" or "disable")) {
      return BadRequest(new { error = "op is install, remove, update, updatePi, enable or disable" });
    }
    await Audit.Add(HttpContext.User.UserId(), host.id, null, $"packages.{req.op}{(req.source == null ? "" : $" {req.source}")}");
    var message = new JsonObject { ["type"] = "packages", ["op"] = req.op };
    if (req.source != null) {
      message["source"] = req.source;
    }
    var result = await RequireDaemon(host.id).Request(message, TimeSpan.FromMinutes(5));
    if (req.op == "updatePi" && result.TryGetProperty("version", out var updated)) {
      await Host.SetPiVersion(host.id, updated.GetString());
    }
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
    var sessionId = await SessionImport.Run(RequireDaemon(host.id), host, req.sessionFile);
    await Audit.Add(HttpContext.User.UserId(), host.id, sessionId, "import");
    HostSocket.PublishHost(host.id, "session", sessionId);
    return Ok(new { sessionId });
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
