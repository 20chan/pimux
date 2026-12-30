using System.Text.Json;
using Aggregator.Plugins;
using Xunit;

namespace Aggregator.Tests;

public class NotifierTest {
  static JsonElement Message(string json) => JsonDocument.Parse(json).RootElement;

  [Fact]
  public void ReplyTextJoinsTextBlocksOnly() {
    var m = Message("""{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"Done.\n\nAll  tests pass."},{"type":"toolCall","id":"x","name":"bash","arguments":{}}]}""");
    Assert.Equal("Done. All tests pass.", Notifier.ReplyText(m));
  }

  [Fact]
  public void ReplyTextIgnoresOtherRolesAndEmptyReplies() {
    Assert.Null(Notifier.ReplyText(Message("""{"role":"user","content":[{"type":"text","text":"hi"}]}""")));
    Assert.Null(Notifier.ReplyText(Message("""{"role":"assistant","content":[{"type":"toolCall","id":"x","name":"bash","arguments":{}}]}""")));
  }

  [Fact]
  public void RunTriggerTellsSubagentResultsFromPrompts() {
    Assert.True(Notifier.RunTrigger(Message("""{"type":"custom_message","customType":"subagent-notify","content":"Background task completed","display":false}""")));
    Assert.True(Notifier.RunTrigger(Message("""{"type":"custom_message","customType":"subagent-incremental-child-notify","content":"x","display":false}""")));
    Assert.False(Notifier.RunTrigger(Message("""{"type":"message","message":{"role":"user","content":"hi"}}""")));
    Assert.Null(Notifier.RunTrigger(Message("""{"type":"custom","customType":"subagent-notify-pending","data":{}}""")));
    Assert.Null(Notifier.RunTrigger(Message("""{"type":"custom_message","customType":"web-search-results","content":"x"}""")));
    Assert.Null(Notifier.RunTrigger(Message("""{"type":"message","message":{"role":"assistant","content":[]}}""")));
  }
}
