using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace Aggregator.Controllers;

[Route("api")]
public class AuthController(IWebHostEnvironment environment): Controller {
  bool DevLogin => Env.DEV_LOGIN && environment.IsDevelopment();

  // Login methods for the login page, and the public URL for the pairing instructions.
  [HttpGet("auth/config")]
  public IActionResult Config() =>
    Ok(new { oidc = Env.ENABLE_AUTH_OAUTH, password = Env.ENABLE_AUTH_PASSWORD, dev = DevLogin, baseUrl = Env.BASE_URL });

  // Where a 401 sends the browser: straight to the provider when OIDC is the only way in.
  [HttpGet("auth/login")]
  public IActionResult Login([FromQuery] string? redirect) {
    var target = LocalOnly(redirect);
    if (Env.ENABLE_AUTH_OAUTH && !Env.ENABLE_AUTH_PASSWORD && !DevLogin) {
      return Challenge(new AuthenticationProperties { RedirectUri = target }, Auth.OidcScheme);
    }
    if (!Env.ENABLE_AUTH_OAUTH && !Env.ENABLE_AUTH_PASSWORD) {
      return Redirect($"/api/auth/dev-login?redirect={Uri.EscapeDataString(target)}");
    }
    return Redirect($"/login?redirect={Uri.EscapeDataString(target)}");
  }

  [HttpGet("auth/oidc")]
  public IActionResult Oidc([FromQuery] string? redirect) {
    if (!Env.ENABLE_AUTH_OAUTH) {
      return NotFound();
    }
    return Challenge(new AuthenticationProperties { RedirectUri = LocalOnly(redirect) }, Auth.OidcScheme);
  }

  public record PasswordLogin([Required] string username, [Required] string password);

  [HttpPost("auth/password")]
  public async Task<IActionResult> PasswordLoginPost([FromBody] PasswordLogin req) {
    if (!Env.ENABLE_AUTH_PASSWORD) {
      return NotFound();
    }

    var throttle = $"ip:{HttpContext.Connection.RemoteIpAddress}";
    if (LoginThrottle.Blocked(throttle)) {
      return StatusCode(429, new { error = "too many attempts, wait a minute" });
    }

    var username = req.username.Trim();
    var found = Password.ValidUsername(username) && req.password.Length <= Password.MAX_LENGTH
      ? await Aggregator.User.GetWithPasswordHash(Password.Sub(username))
      : null;
    if (!Password.Verify(req.password, found?.hash) || found == null) {
      LoginThrottle.Fail(throttle);
      return Unauthorized(new { error = "wrong username or password" });
    }

    if (found.Value.user.disabledAt != null) {
      return StatusCode(403, new { error = "this account is disabled" });
    }

    await Aggregator.User.PromoteIfNoAdmin(found.Value.user.id);
    await Auth.SignIn(HttpContext, found.Value.user);
    return NoContent();
  }

  [HttpGet("auth/dev-login")]
  public async Task<IActionResult> DevLoginGet([FromQuery] string name = "dev", [FromQuery] string? redirect = null) {
    if (!DevLogin) {
      return NotFound();
    }

    var user = await Aggregator.User.Upsert($"dev:{name}", $"{name}@dev.local", name);
    if (user.disabledAt != null) {
      return StatusCode(403, new { error = "this account is disabled" });
    }

    await Aggregator.User.PromoteIfNoAdmin(user.id);
    await Auth.SignIn(HttpContext, user);
    return Redirect(LocalOnly(redirect));
  }

  [HttpPost("auth/logout")]
  public async Task<IActionResult> Logout() {
    await HttpContext.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return NoContent();
  }

  // The caller's storage on the server, per machine (revoked ones too: their sessions are kept).
  [Authorize]
  [HttpGet("me/usage")]
  public async Task<IActionResult> MyUsage() {
    var userId = HttpContext.User.UserId();
    var byHost = (await Usage.ByHost(userId)).ToDictionary(u => u.hostId);
    var hosts = new List<object>();
    foreach (var id in byHost.Keys.Union((await Host.List(userId)).Select(h => h.id))) {
      var host = await Host.Get(id);
      var used = byHost.GetValueOrDefault(id);
      hosts.Add(new {
        id,
        name = host?.name ?? "(deleted machine)",
        revoked = host?.revokedAt != null,
        used.sessions,
        used.bytes,
      });
    }
    return Ok(new { hosts, total = Usage.OfUser(userId) });
  }

  [Authorize]
  [HttpGet("me")]
  public async Task<IActionResult> Me() {
    var user = await Aggregator.User.Get(HttpContext.User.UserId());
    if (user == null) {
      return Unauthorized();
    }

    var u = user.Value;
    // Whether the settings page offers a password change.
    var password = await Aggregator.User.GetPasswordHash(u.id) != null && !Auth.IsEnvUser(u);
    return Ok(new { u.id, u.name, u.email, u.role, password, idle = await Aggregator.User.GetIdle(u.id) });
  }

  public record IdleRequest(int warmMinutes, int idleMinutes, int maxIdle);

  // When pi that the host daemon runs for this account are stopped once idle (IdleStop).
  [Authorize]
  [HttpPut("me/idle")]
  public async Task<IActionResult> SetIdle([FromBody] IdleRequest req) {
    if (req.warmMinutes is < 0 or > 1440 || req.idleMinutes is < 0 or > 1440 || req.maxIdle is < 0 or > 50) {
      return BadRequest(new { error = "minutes are 0 to 1440, idle sessions 0 to 50" });
    }
    await Aggregator.User.SetIdle(HttpContext.User.UserId(), new(req.warmMinutes, req.idleMinutes, req.maxIdle));
    return NoContent();
  }

  public record PasswordChange([Required] string current, [Required] string next);

  [Authorize]
  [HttpPut("me/password")]
  public async Task<IActionResult> ChangePassword([FromBody] PasswordChange req) {
    var id = HttpContext.User.UserId();
    var hash = await Aggregator.User.GetPasswordHash(id);
    if (hash == null) {
      return NotFound(new { error = "this account logs in with OIDC" });
    }
    if (await Aggregator.User.Get(id) is { } user && Auth.IsEnvUser(user)) {
      return Conflict(new { error = "this password is set by AUTH_PASSWORD on the server" });
    }
    if (LoginThrottle.Blocked($"user:{id}")) {
      return StatusCode(429, new { error = "too many attempts, wait a minute" });
    }
    if (req.current.Length > Password.MAX_LENGTH || !Password.Verify(req.current, hash)) {
      LoginThrottle.Fail($"user:{id}");
      return BadRequest(new { error = "current password is wrong" });
    }
    if (Password.Problem(req.next) is { } problem) {
      return BadRequest(new { error = $"new password: {problem}" });
    }

    await Aggregator.User.SetPasswordHash(id, Password.Hash(req.next));
    return NoContent();
  }

  // Open redirects are a phishing tool; only same-site paths.
  static string LocalOnly(string? redirect) =>
    redirect != null && redirect.StartsWith('/') && !redirect.StartsWith("//") && !redirect.StartsWith("/\\") ? redirect : "/";
}
