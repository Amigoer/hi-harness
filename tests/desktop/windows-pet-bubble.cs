using System;
using System.Linq;
using System.Text.Json;
using HH.Desktop.Windows;

static void Check(bool condition) { if (!condition) throw new Exception("Unexpected pet bubble policy"); }
var previous = JsonSerializer.SerializeToElement(new { items = new[] { new { key = "old" } } });
var items = JsonSerializer.SerializeToElement(new object[] {
    new { key = "old", kind = "result", requiresAction = false },
    new { key = "short", kind = "result", requiresAction = false, systemNotification = false },
    new { key = "read", kind = "result", requiresAction = false, seen = true },
    new { key = "pending", kind = "approval", requiresAction = true, systemNotification = true },
    new { key = "quiet", kind = "approval", requiresAction = true, systemNotification = false },
    new { key = "claimed", kind = "result", requiresAction = false, outputRequestId = "r1", outputChannels = new[] { "companion_bubble" } },
    new { key = "toast", kind = "result", requiresAction = false, outputRequestId = "r2", outputChannels = new[] { "desktop_notification" } },
    new { key = "withdrawn", kind = "result", requiresAction = false, outputChannels = Array.Empty<string>() }
});
var eligible = items.EnumerateArray().Where(PetBubble.Eligible).ToArray();
Check(eligible.Length == 4);
var local = PetBubble.NewLocalItems(previous, eligible);
Check(local.Select(i => i.GetProperty("key").GetString()).SequenceEqual(new[] { "short", "pending" }));

var reply = JsonSerializer.SerializeToElement(new {
    kind = "result", summary = "Line 1\nLine 2",
    presentation = new { source = "side", conversationTitle = "  检查链接\n可访问性  " }
});
Check(PetBubble.ReplyDetails(reply, true, "  New\n text   ", "Result ready") == ("检查链接 可访问性", "New text"));
Check(PetBubble.ReplyDetails(reply, true, null, "Result ready").Summary == "Line 1 Line 2");
Check(PetBubble.ReplyDetails(reply, false, "private", "Result ready") == ("", ""));
Check(PetBubble.ReplyDetails(local.Last(), true, "private", "Approval") == ("", ""));
var main = JsonSerializer.SerializeToElement(new { kind = "result", summary = "   ", presentation = new { source = "main" } });
Check(PetBubble.ReplyDetails(main, true, null, "Reply ready") == ("", ""));
Check(PetBubble.ReplyDetails(main, true, "New text", "Reply ready") == ("", "New text"));
Check(PetBubble.ReplyDetails(main, false, "private", "Reply ready") == ("", ""));
var legacy = JsonSerializer.SerializeToElement(new { kind = "result", summary = "主聊原文" });
Check(PetBubble.ReplyDetails(legacy, true, null, "主聊") == ("", "主聊原文"));
Check(PetBubble.ReplyDetails(legacy, true, null, "Custom title") == ("", "主聊原文"));
var goal = JsonSerializer.SerializeToElement(new { kind = "result", summary = "text", goalId = "goal" });
Check(PetBubble.ReplyDetails(goal, true, null, "Main Chat") == ("Main Chat", "text"));
var side = JsonSerializer.SerializeToElement(new { kind = "result", summary = "text", conversationPurpose = "history" });
Check(PetBubble.ReplyDetails(side, true, null, "Main Chat") == ("Main Chat", "text"));
Check(PetBubble.ReplyDetails(reply, true, new string('x', 200), "Result ready").Summary.Length == 120);
