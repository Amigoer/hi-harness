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
