using System.Text.Json.Nodes;
using Aggregator.Plugins;
using Aggregator.Sockets;
using Xunit;

namespace Aggregator.Tests;

public class WidgetTest {
  static JsonObject Apply(string state, string ops) =>
    WidgetState.Apply((JsonObject)JsonNode.Parse(state)!, (JsonArray)JsonNode.Parse(ops)!);

  [Fact]
  public void SetsAndDeletesByPath() {
    var next = Apply("""{"done":{"a":true},"list":[1,2]}""",
      """[["s",["done","b"],true],["d",["done","a"]],["s",["list",2],3],["s",["title"],"x"]]""");
    Assert.Equal("""{"done":{"b":true},"list":[1,2,3],"title":"x"}""", next.ToJsonString());
  }

  [Fact]
  public void DeletingWhatIsGoneIsNoError() {
    Assert.Equal("{}", Apply("{}", """[["d",["nope"]],["d",["a","b"]]]""").ToJsonString());
  }

  [Fact]
  public void APathToNothingRefusesTheWholeChange() {
    var e = Assert.Throws<HttpError>(() => Apply("""{"a":1}""", """[["s",["b"],2],["s",["x","y"],1]]"""));
    Assert.Equal(400, e.status);
  }

  [Fact]
  public void TheRootIsAnObject() {
    Assert.Equal("""{"z":1}""", Apply("""{"a":1}""", """[["s",[],{"z":1}]]""").ToJsonString());
    Assert.Throws<HttpError>(() => Apply("{}", """[["s",[],[1]]]"""));
    Assert.Throws<HttpError>(() => Apply("{}", """[["d",[]]]"""));
  }

  [Fact]
  public void LimitsOpsAndSize() {
    Assert.Throws<HttpError>(() => Apply("{}", "[]"));
    var big = new string('x', WidgetState.MAX_BYTES);
    Assert.Equal(413, Assert.Throws<HttpError>(() => Apply("{}", $$"""[["s",["a"],"{{big}}"]]""")).status);
  }

  [Fact]
  public void TheBridgeRunsBeforeTheWidgetAndAfterItsDoctype() {
    var page = WidgetFrame.Page("<!-- hi -->\n<!DOCTYPE html><html><script>own()</script></html>");
    Assert.StartsWith("<!-- hi -->\n<!DOCTYPE html><script>", page);
    Assert.True(page.IndexOf("pimux-widget", StringComparison.Ordinal) < page.IndexOf("own()", StringComparison.Ordinal));
    Assert.StartsWith("<script>", WidgetFrame.Page("<p>no doctype</p>"));
  }

  [Fact]
  public void TheFramePolicySandboxesWithoutTheSameOrigin() {
    Assert.Contains("sandbox allow-scripts", WidgetFrame.CSP);
    Assert.DoesNotContain("allow-same-origin", WidgetFrame.CSP);
  }

  [Fact]
  public void FrameAddressesAreSealedAndNameOneVersion() {
    Crypto.Init(Convert.ToBase64String(new byte[32]));
    var url = WidgetFrame.Url("user1", "widget1", 3);
    Assert.Equal(("user1", "widget1", 3), WidgetFrame.Open(url["/w/".Length..]));
    var token = url["/w/".Length..];
    Assert.Null(WidgetFrame.Open(token[..^2] + (token[^1] == 'A' ? "BB" : "AA")));
    Assert.Null(WidgetFrame.Open("not-a-token"));
  }
}
