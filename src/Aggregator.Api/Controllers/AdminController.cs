using System.ComponentModel.DataAnnotations;
using Aggregator.Plugins;
using Aggregator.Sockets;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Aggregator.Controllers;

[Authorize]
[Route("api/admin")]
public class AdminController: Controller {
  // The role is read from the db on every call, not the cookie, so a demotion applies at once.
  async Task<User> RequireAdmin() {
    var user = await Aggregator.User.Get(HttpContext.User.UserId());
    return user?.role == Aggregator.User.ADMIN ? user.Value : throw new HttpError(403, "admins only");
  }

  // The target, unless it is the caller (no locking yourself out) or the env-managed admin.
  async Task<(User admin, User target)> RequireTarget(string id) {
    var admin = await RequireAdmin();
    var target = await Aggregator.User.Get(id) ?? throw new HttpError(404, "no such user");
    if (target.id == admin.id) {
      throw new HttpError(409, "not on your own account");
    }
    if (Auth.IsEnvUser(target)) {
      throw new HttpError(409, "this account is set by AUTH_USERNAME / AUTH_PASSWORD on the server");
    }
    return (admin, target);
  }

  [HttpGet("users")]
  public async Task<IActionResult> Users() {
    var admin = await RequireAdmin();
    return Ok((await Aggregator.User.List()).Select(u => new {
      u.id,
      u.name,
      u.email,
      u.kind,
      u.role,
      roleSource = Auth.RoleSource(u),
      disabled = u.disabledAt != null,
      self = u.id == admin.id,
      u.createdAt,
      bytes = Usage.OfUser(u.id),
    }));
  }

  public record InviteRequest([Required] string username, [Required] string password);

  [HttpPost("users")]
  public async Task<IActionResult> Invite([FromBody] InviteRequest req) {
    var admin = await RequireAdmin();
    if (!Env.ENABLE_AUTH_PASSWORD) {
      return NotFound(new { error = "password login is off (ENABLE_AUTH_PASSWORD)" });
    }
    var username = req.username.Trim();
    if (!Password.ValidUsername(username)) {
      return BadRequest(new { error = "username: 1-64 of a-z, 0-9, '.', '_', '-'" });
    }
    if (Password.Problem(req.password) is { } problem) {
      return BadRequest(new { error = $"password: {problem}" });
    }
    if (await Aggregator.User.GetWithPasswordHash(Password.Sub(username)) != null) {
      return Conflict(new { error = $"{username} already exists" });
    }

    var user = await Aggregator.User.Upsert(Password.Sub(username), "", username);
    await Aggregator.User.SetPasswordHash(user.id, Password.Hash(req.password));
    await Audit.Add(admin.id, null, null, $"user.invite {username}");
    return Ok(new { user.id });
  }

  public record PasswordRequest([Required] string password);

  [HttpPut("users/{id}/password")]
  public async Task<IActionResult> SetPassword(string id, [FromBody] PasswordRequest req) {
    var (admin, target) = await RequireTarget(id);
    if (target.kind != "password") {
      return Conflict(new { error = "this account logs in with OAuth" });
    }
    if (Password.Problem(req.password) is { } problem) {
      return BadRequest(new { error = $"password: {problem}" });
    }

    await Aggregator.User.SetPasswordHash(target.id, Password.Hash(req.password));
    await Audit.Add(admin.id, null, null, $"user.password {target.name}");
    return NoContent();
  }

  public record RoleRequest([Required] string role);

  [HttpPut("users/{id}/role")]
  public async Task<IActionResult> SetRole(string id, [FromBody] RoleRequest req) {
    var (admin, target) = await RequireTarget(id);
    if (req.role is not (Aggregator.User.ADMIN or Aggregator.User.MEMBER)) {
      return BadRequest(new { error = "role: admin or member" });
    }
    if (Auth.RoleSource(target) == "claim") {
      return Conflict(new { error = "this role comes from OAUTH_ROLE_CLAIM at login" });
    }

    await Aggregator.User.SetRole(target.id, req.role);
    await Audit.Add(admin.id, null, null, $"user.role {target.name} {req.role}");
    return NoContent();
  }

  public record DisabledRequest(bool disabled);

  [HttpPut("users/{id}/disabled")]
  public async Task<IActionResult> SetDisabled(string id, [FromBody] DisabledRequest req) {
    var (admin, target) = await RequireTarget(id);
    await Aggregator.User.SetDisabled(target.id, req.disabled);
    if (req.disabled) {
      // Their machines stay paired but cannot reconnect (Host.GetByToken skips disabled owners).
      foreach (var host in await Host.List(target.id)) {
        HostHub.CloseHost(host.id);
      }
    }
    await Audit.Add(admin.id, null, null, $"user.{(req.disabled ? "disable" : "enable")} {target.name}");
    return NoContent();
  }

  [HttpGet("retention")]
  public async Task<IActionResult> Retention() {
    await RequireAdmin();
    return Ok(new { days = await RetentionJob.GetDays() });
  }

  // null = keep forever (the default).
  public record RetentionRequest(int? days);

  [HttpPut("retention")]
  public async Task<IActionResult> SetRetention([FromBody] RetentionRequest req) {
    var admin = await RequireAdmin();
    if (req.days is < 1 or > 36500) {
      return BadRequest(new { error = "days must be 1-36500, or null for forever" });
    }
    await RetentionJob.SetDays(req.days);
    await Audit.Add(admin.id, null, null, req.days == null ? "retention.forever" : $"retention.{req.days}d");
    return NoContent();
  }
}
