using System.Text.Json;
using Microsoft.AspNetCore.Diagnostics;

namespace Aggregator.Plugins;

public class GlobalExceptionHandler(ILogger<GlobalExceptionHandler> logger): IExceptionHandler {
  public async ValueTask<bool> TryHandleAsync(
    HttpContext context,
    Exception exception,
    CancellationToken cancellationToken
  ) {
    var status = exception switch {
      UnauthorizedAccessException => 401,
      HttpError e => e.status,
      // Kestrel's own refusals, e.g. 413 for a body over the upload limit.
      BadHttpRequestException e => e.StatusCode,
      _ => 500,
    };
    if (status == 500) {
      logger.LogError(exception, "unhandled {Method} {Path}", context.Request.Method, context.Request.Path);
    }

    context.Response.StatusCode = status;
    context.Response.ContentType = "application/json";

    var message = status switch {
      500 => "internal error",
      413 => "too large: files are 20 MB at most",
      _ => exception.Message,
    };
    var result = JsonSerializer.Serialize(new { error = message });
    await context.Response.WriteAsync(result, cancellationToken);

    return true;
  }
}

public class HttpError(int status, string message): Exception(message) {
  public readonly int status = status;
}
