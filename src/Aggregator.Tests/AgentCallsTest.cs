using Aggregator.Plugins;
using Aggregator.Sockets;
using Xunit;

namespace Aggregator.Tests;

public class AgentCallsTest {
  static readonly Host HOST = new("h1", "u1", "cindy", null, null, DateTime.UtcNow);
  static readonly Session SESSION = new("s1", "h1", null, null, Session.LIVE, null, null, null, "release \"prep\" <now>", null, "/w",
    DateTime.UtcNow, DateTime.UtcNow);

  [Fact]
  public async Task ARetriedRequestDeliversOnce() {
    var delivered = 0;
    Task<AgentCalls.Delivered> Deliver() {
      delivered++;
      return Task.FromResult(new AgentCalls.Delivered(HOST, SESSION, 7, false));
    }
    var requestId = Guid.NewGuid().ToString();
    var first = await AgentCalls.Once("u1", requestId, Deliver);
    var again = await AgentCalls.Once("u1", requestId, Deliver);
    Assert.Equal(1, delivered);
    Assert.Equal(first, again);
    await AgentCalls.Once("u2", requestId, Deliver);
    await AgentCalls.Once("u1", null, Deliver);
    Assert.Equal(3, delivered);
  }

  [Fact]
  public async Task AFailedDeliveryMayBeTriedAgain() {
    var requestId = Guid.NewGuid().ToString();
    await Assert.ThrowsAsync<HttpError>(() => AgentCalls.Once("u1", requestId, () => throw new HttpError(409, "busy")));
    var ok = await AgentCalls.Once("u1", requestId, () => Task.FromResult(new AgentCalls.Delivered(HOST, SESSION, 1, false)));
    Assert.Equal(1, ok.after);
  }

  [Fact]
  public void TheSenderBlockNamesTheSenderWithItsAttributesEscaped() {
    Assert.Equal(
      "<agent-message from-host=\"cindy\" from-session=\"s1\" from-title=\"release &quot;prep&quot; &lt;now&gt;\" reply=\"true\">\nhi\n</agent-message>",
      AgentCalls.SenderBlock("cindy", SESSION, true, "hi"));
    Assert.Equal("<agent-message from-host=\"cindy\" from-session=\"\">\nhi\n</agent-message>",
      AgentCalls.SenderBlock("cindy", null, false, "hi"));
  }
}
