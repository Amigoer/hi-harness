using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using HH.Desktop.Windows;

static void Check(bool condition) { if (!condition) throw new Exception("Unexpected pet delivery"); }
static JsonElement Snapshot(params string[] ids) => JsonSerializer.SerializeToElement(new {
    items = ids.Select(id => new {
        outputRequestId = id,
        outputChannels = new[] { id == "toast" ? "desktop_notification" : "companion_bubble" }
    })
});

var claims = new List<string>();
var receipts = new List<string>();
var shown = new List<string?>();
var cancelled = new CancellationTokenSource();
Task<JsonElement> Post(string path, object payload)
{
    var body = JsonSerializer.SerializeToElement(payload);
    var id = path.Split('/')[3];
    if (path.EndsWith("/claim")) {
        Check(body.GetProperty("channelId").GetString() == "companion_bubble");
        claims.Add(id);
        if (id == "switched") cancelled.Cancel();
        if (id == "denied") return Task.FromResult(JsonSerializer.SerializeToElement(new { }));
        return Task.FromResult(JsonSerializer.SerializeToElement(new { deliveryId = id, preview = "preview " + id }));
    }
    Check(path.EndsWith("/receipt") && body.GetProperty("deliveryId").GetString() == id);
    receipts.Add(id + ":" + body.GetProperty("state").GetString());
    return Task.FromResult(JsonSerializer.SerializeToElement(new { }));
}
PetOutputs.Target? Select(JsonElement item) =>
    item.GetProperty("outputRequestId").GetString() == "muted" ? null :
    new("companion_bubble", preview => { shown.Add(preview); return preview != "preview closed"; });

var initial = Snapshot("history");
await PetOutputs.Deliver(null, initial, Select, Post, default);
var connected = Snapshot("history", "first", "first", "toast", "denied", "muted");
await PetOutputs.Deliver(initial, connected, Select, Post, default);
await PetOutputs.Deliver(connected, connected, Select, Post, default);
Check(claims.SequenceEqual(new[] { "first", "denied" }));
Check(receipts.SequenceEqual(new[] { "first:accepted" }));
Check(shown.SequenceEqual(new[] { "preview first" }));

var restored = Snapshot("history", "offline");
await PetOutputs.Deliver(null, restored, Select, Post, default);
await PetOutputs.Deliver(restored, Snapshot("offline", "closed", "fresh"), Select, Post, default);
Check(claims.SequenceEqual(new[] { "first", "denied", "closed", "fresh" }));
Check(receipts.SequenceEqual(new[] { "first:accepted", "closed:failed", "fresh:accepted" }));
try {
    await PetOutputs.Deliver(restored, Snapshot("switched"), Select, Post, cancelled.Token);
    throw new Exception("Expected cancellation");
} catch (OperationCanceledException) when (cancelled.IsCancellationRequested) { }
Check(receipts.Count == 3 && shown.Count == 3);
