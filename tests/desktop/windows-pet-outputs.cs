using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using HH.Desktop.Windows;

static void Check(bool condition) { if (!condition) throw new Exception("Unexpected pet delivery"); }
var names = new Dictionary<string, string>();
string Id(string name)
{
    var id = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(name)));
    names[id] = name;
    return id;
}
object Item(string key, string[]? channels = null, bool seen = false, string summary = "", string? date = null) =>
    new {
        key, kind = "result", title = "Title", summary, conversationId = "chat", seen, requiresAction = false,
        createdAt = date ?? "2026-12-01T00:00:00Z", outputRequestId = Id(key),
        outputChannels = channels ?? new[] { key == "toast" ? "desktop_notification" : "companion_bubble" },
        systemNotification = channels == null
    };
static JsonElement Frame(params object[] items) => JsonSerializer.SerializeToElement(new {
    cursor = "same", activeWork = Array.Empty<object>(), runningCount = 0, queuedCount = 0, items
});
JsonElement Snapshot(params string[] ids) => Frame(ids.Select(id => Item(id)).ToArray());

var outputs = new PetOutputs();
var claims = new List<string>();
var receipts = new List<string>();
var shown = new List<string?>();
var cancelled = new CancellationTokenSource();
Task<JsonElement> Post(string path, object? payload, CancellationToken token)
{
    var body = JsonSerializer.SerializeToElement(payload);
    var id = names[path.Split('/')[3]];
    if (path.EndsWith("/claim")) {
        Check(body.GetProperty("channelId").GetString() == "companion_bubble");
        claims.Add(id);
        if (id == "timeout") throw new TaskCanceledException();
        if (id == "unavailable") throw new System.Net.Http.HttpRequestException();
        if (id == "switched") cancelled.Cancel();
        if (id == "denied") return Task.FromResult(JsonSerializer.SerializeToElement(new { }));
        if (id == "bad-preview" || id == "bad-delivery-id") {
            var response = JsonSerializer.Serialize(new { deliveryId = id == "bad-preview" ? id : "broken",
                preview = id == "bad-preview" ? new string('x', 159) + "broken" : "valid" });
            return Task.FromResult(JsonSerializer.Deserialize<JsonElement>(response.Replace("broken", @"\uD83D")));
        }
        return Task.FromResult(JsonSerializer.SerializeToElement(new { deliveryId = id, preview = "preview " + id }));
    }
    Check(path.EndsWith("/receipt") && body.GetProperty("deliveryId").GetString() == id);
    if (id == "lost") throw new System.Net.Http.HttpRequestException();
    receipts.Add(id + ":" + body.GetProperty("state").GetString());
    return Task.FromResult(JsonSerializer.SerializeToElement(new { }));
}
PetOutputs.Target? Select(JsonElement item) =>
    item.GetProperty("key").GetString() == "muted" ? null :
    new("companion_bubble", (current, preview) => {
        shown.Add(preview);
        return preview != "preview closed";
    });

var initial = Snapshot("history");
await outputs.Deliver(initial, false, Select, Post, default);
var connected = Snapshot("history", "first", "first", "toast", "denied", "muted");
await outputs.Deliver(connected, true, Select, Post, default);
await outputs.Deliver(connected, true, Select, Post, default);
Check(claims.SequenceEqual(new[] { "first", "denied" }));
Check(receipts.SequenceEqual(new[] { "first:accepted" }));
Check(shown.SequenceEqual(new[] { "preview first" }));

var restored = Snapshot("history", "offline");
await outputs.Deliver(restored, false, Select, Post, default);
await outputs.Deliver(Snapshot("offline", "closed", "fresh"), true, Select, Post, default);
Check(claims.SequenceEqual(new[] { "first", "denied", "closed", "fresh" }));
Check(receipts.SequenceEqual(new[] { "first:accepted", "closed:failed", "fresh:accepted" }));
try {
    await outputs.Deliver(Snapshot("switched"), true, Select, Post, cancelled.Token);
    throw new Exception("Expected cancellation");
} catch (OperationCanceledException) when (cancelled.IsCancellationRequested) { }
Check(receipts.Count == 3 && shown.Count == 3);

var frames = new Queue<JsonElement?>(new JsonElement?[] {
    Snapshot("history"), Snapshot("lost", "timeout", "unavailable", "last"), null,
    Snapshot("offline"), Snapshot("offline", "restored")
});
var updates = 0;
Task<JsonElement> Feed(string path, object? body, CancellationToken token) =>
    path == "/windows-host/attention"
        ? Task.FromResult(frames.Dequeue() ?? throw new System.Net.Http.HttpRequestException())
        : Post(path, body, token);
static Task UnexpectedSessionCheck(CancellationToken _) => throw new Exception("Unexpected session check");
var attention = new PetAttention(Feed, Select, () => true, _ => updates++, default, UnexpectedSessionCheck);
await attention.Refresh();
await attention.Refresh();
Check(updates == 2 && attention.Snapshot != null && receipts.Last() == "last:accepted");
Check(claims.TakeLast(4).SequenceEqual(new[] { "lost", "timeout", "unavailable", "last" }));
await attention.Refresh();
Check(attention.Snapshot == null);
await attention.Refresh();
await attention.Refresh();
Check(updates == 5 && !claims.Contains("offline") && claims.Last() == "restored");

var slow = new TaskCompletionSource<JsonElement>();
var frame = Snapshot();
Task<JsonElement> Slow(string path, object? body, CancellationToken token) =>
    path == "/windows-host/attention" ? Task.FromResult(frame) :
        path == "/windows-host/outputs/" + Id("slow") + "/claim" ? slow.Task : Post(path, body, token);
var live = new PetAttention(Slow, Select, () => true, _ => updates++, default, UnexpectedSessionCheck);
await live.Refresh();
frame = Snapshot("slow");
var pending = live.Refresh();
Check(!pending.IsCompleted);
frame = Snapshot("next");
await live.Refresh();
Check(live.Snapshot!.Value.GetRawText() == frame.GetRawText());
slow.SetResult(JsonSerializer.SerializeToElement(new { deliveryId = "slow", preview = "obsolete" }));
await pending;
Check(!shown.Contains("obsolete") && receipts.TakeLast(2).SequenceEqual(new[] { "slow:failed", "next:accepted" }));

// A claim publishes an empty offer before its response. The same key stays live, and
// queued items must respect any intervening reads or channel changes.
var held = new TaskCompletionSource<JsonElement>();
var presented = new List<string>();
var heldClaims = 0;
Task<JsonElement> Hold(string path, object? body, CancellationToken token)
{
    if (path == "/windows-host/attention") return Task.FromResult(frame);
    if (path == "/windows-host/outputs/" + Id("hold") + "/claim") {
        heldClaims++;
        return held.Task;
    }
    return Post(path, body, token);
}
frame = Snapshot();
var worker = new PetAttention(Hold, _ => new("companion_bubble", (current, _) => {
    presented.Add(current.GetProperty("summary").GetString()!);
    return true;
}), () => true, _ => updates++, default, UnexpectedSessionCheck);
await worker.Refresh();
frame = Snapshot("hold", "read", "withdrawn", "updated");
var first = worker.Refresh();
Check(!first.IsCompleted);
frame = Frame(Item("hold", [], summary: "claimed"), Item("read", seen: true),
    Item("withdrawn", []), Item("updated", summary: "latest"));
await worker.Refresh();
held.SetResult(JsonSerializer.SerializeToElement(new { deliveryId = "hold" }));
await first;
Check(presented.SequenceEqual(new[] { "claimed", "latest" }));
Check(!claims.Contains("read") && !claims.Contains("withdrawn"));
Check(receipts.TakeLast(2).SequenceEqual(new[] { "hold:accepted", "updated:accepted" }));
frame = Frame(Item("hold", ["companion_bubble"]));
await worker.Refresh();
Check(heldClaims == 1 && presented.Count == 2);

held = new();
frame = Snapshot();
await worker.Refresh();
frame = Snapshot("hold");
var second = worker.Refresh();
Check(!second.IsCompleted);
var unread = frame;
frame = Frame(Item("hold", seen: true));
Check(PetSnapshot.Changed(unread, frame) && !PetSnapshot.Changed(frame, frame));
await worker.Refresh();
held.SetResult(JsonSerializer.SerializeToElement(new { deliveryId = "hold" }));
await second;
Check(presented.Count == 2 && receipts.Last() == "hold:failed");

// Invalid data never reaches UI observers and recovery establishes a new baseline.
frame = Frame(Item("bad", date: "not a timestamp"));
var beforeFailure = updates;
await worker.Refresh();
Check(worker.Snapshot == null && updates == beforeFailure + 1);
frame = JsonSerializer.SerializeToElement(new { items = new[] { new { key = "incomplete" } } });
await worker.Refresh();
Check(worker.Snapshot == null && updates == beforeFailure + 1);
frame = Snapshot("recovered");
await worker.Refresh();
Check(worker.Snapshot != null && !claims.Contains("recovered"));

// A JSON string can parse into a JsonElement but contain half of an emoji.
// Exercise a scoped failure, a fresh baseline and a valid pair at the same boundary.
var boundary = new string('x', 239);
frame = JsonSerializer.Deserialize<JsonElement>(Frame(Item("bad-text", summary: boundary + "broken"))
    .GetRawText().Replace("broken", @"\uD83D"));
await worker.Refresh();
Check(worker.Snapshot == null && !claims.Contains("bad-text"));
frame = JsonSerializer.Deserialize<JsonElement>(Frame(Item("bad-channel", ["broken"]))
    .GetRawText().Replace("broken", @"\uDC00"));
await worker.Refresh();
Check(worker.Snapshot == null && !claims.Contains("bad-channel"));
frame = Frame(Item("valid-text", summary: boundary + "😀"));
await worker.Refresh();
Check(worker.Snapshot!.Value.GetProperty("items")[0].GetProperty("summary").GetString() == boundary + "😀");
Check(!claims.Contains("valid-text"));

// A usable delivery ID still requires a receipt when the preview is unreadable.
// An invalid ID cannot be echoed. Neither failure blocks the next valid item.
var priorShows = presented.Count;
var priorReceipts = receipts.Count;
frame = Frame(Item("bad-preview"), Item("bad-delivery-id"), Item("after-bad", summary: "valid"));
await worker.Refresh();
Check(claims.TakeLast(3).SequenceEqual(new[] { "bad-preview", "bad-delivery-id", "after-bad" }));
Check(presented.Skip(priorShows).SequenceEqual(new[] { "valid" }));
Check(receipts.Skip(priorReceipts).SequenceEqual(new[] { "bad-preview:failed", "after-bad:accepted" }));

// Both foreground and mute interrupts must outlive a short round-trip back to
// the eligible state. Keep polling and displaying the latest snapshot throughout.
held = new();
frame = Snapshot("hold", "queued-before");
var acrossInterrupt = worker.Refresh();
Check(!acrossInterrupt.IsCompleted);
var beforeInterrupt = updates;
worker.InterruptDelivery();
Check(worker.Snapshot!.Value.GetRawText() == frame.GetRawText() && updates == beforeInterrupt);
frame = Frame(Item("hold", []), Item("queued-before"), Item("queued-after", summary: "after"));
await worker.Refresh();
held.SetResult(JsonSerializer.SerializeToElement(new { deliveryId = "hold" }));
await acrossInterrupt;
Check(!claims.Contains("queued-before") && claims.Last() == "queued-after");
Check(presented.Skip(priorShows).SequenceEqual(new[] { "valid", "after" }));
Check(receipts.TakeLast(2).SequenceEqual(new[] { "hold:failed", "queued-after:accepted" }));

// Exercise the same read boundary for managed outputs and the window's local alerts.
var enabled = true;
var notifications = new List<bool>();
var readGate = new TaskCompletionSource<JsonElement>();
var delayed = new PetAttention((path, body, token) => path == "/windows-host/attention"
    ? readGate.Task : Post(path, body, token), Select, () => enabled, notifications.Add, default, UnexpectedSessionCheck);
readGate.SetResult(Snapshot());
await delayed.Refresh();
readGate = new();
var beforeMute = delayed.Refresh();
delayed.InterruptDelivery();
readGate.SetResult(Snapshot("before-mute"));
await beforeMute;
Check(delayed.Snapshot!.Value.GetProperty("items").GetArrayLength() == 1);
enabled = false;
readGate = new();
var whileMuted = delayed.Refresh();
enabled = true;
readGate.SetResult(Snapshot("before-mute", "while-muted"));
await whileMuted;
Check(delayed.Snapshot!.Value.GetProperty("items").GetArrayLength() == 2);
readGate = new();
readGate.SetResult(Snapshot("before-mute", "while-muted", "after-mute"));
await delayed.Refresh();
Check(notifications.SequenceEqual(new[] { false, false, false, true }));
Check(!claims.Contains("before-mute") && !claims.Contains("while-muted") && claims.Last() == "after-mute");
Check(receipts.Last() == "after-mute:accepted");

// Cooldown is an unread baseline, not a delivery attempt. Only the first eligible
// snapshot can alert. Reads before the offer and consumed offers stay silent.
var cooling = Frame(Item("cool", []), Item("read-before", []), Item("local-read", []));
var deliveries = new PetOutputs();
var beforeClaims = claims.Count;
var beforeReceipts = receipts.Count;
PetOutputs.Target? Unread(JsonElement item) =>
    PetSnapshot.IsResultRead(item, ["local-read"]) ? null : Select(item);
await deliveries.Deliver(cooling, false, Unread, Post, default);
await deliveries.Deliver(cooling, true, Unread, Post, default);
Check(claims.Count == beforeClaims);
var offered = Frame(Item("cool"), Item("read-before", seen: true), Item("local-read"));
await deliveries.Deliver(offered, true, Unread, Post, default);
await deliveries.Deliver(cooling, true, Unread, Post, default);
await deliveries.Deliver(offered, true, Unread, Post, default);
await deliveries.Deliver(offered, false, Unread, Post, default);
await deliveries.Deliver(offered, true, Unread, Post, default);
Check(claims.Skip(beforeClaims).SequenceEqual(new[] { "cool" }));
Check(receipts.Skip(beforeReceipts).SequenceEqual(new[] { "cool:accepted" }));

// A hidden pet cannot claim an offer restricted to bubbles. Reconsider it once visible.
var restricted = Frame(Item("bubble-only", ["companion_bubble"]));
await deliveries.Deliver(restricted, true, _ => new("desktop_notification", (_, _) => false), Post, default);
Check(!claims.Contains("bubble-only"));
await deliveries.Deliver(restricted, true, Select, Post, default);
await deliveries.Deliver(restricted, true, Select, Post, default);
Check(claims.Count(id => id == "bubble-only") == 1);

foreach (var status in new[] { System.Net.HttpStatusCode.Forbidden, System.Net.HttpStatusCode.Conflict,
    System.Net.HttpStatusCode.Unauthorized }) {
    using var scope = new CancellationTokenSource();
    var chat = new PetChat();
    chat.Edit("draft");
    var ids = new List<string>();
    Task<JsonElement> Send(string path, CancellationToken token, object? body) {
        if (body == null) return Task.FromResult(JsonSerializer.SerializeToElement(new { conversationId = "main" }));
        ids.Add(JsonSerializer.SerializeToElement(body).GetProperty("clientMessageId").GetString()!);
        return Task.FromResult(ids.Count == 1 ? JsonSerializer.SerializeToElement(new { }) :
            JsonSerializer.SerializeToElement(new { messageId = "confirmed" }));
    }
    Check(!await chat.Send(scope.Token, Send) && chat.Error == PetSendError.Unconfirmed);
    var reads = 0;
    var lookups = 0;
    var stale = false;
    Task<JsonElement> Read(string path, object? body, CancellationToken token) {
        if (path != "/windows-host/attention") return Post(path, body, token);
        reads++;
        if (reads == 2 || stale) throw new System.Net.Http.HttpRequestException("attention", null, status);
        return Task.FromResult(reads == 1 ? Snapshot() : Snapshot("while-offline"));
    }
    Task Verify(CancellationToken token) {
        lookups++;
        if (lookups == 1) throw new System.Net.Http.HttpRequestException("session unavailable");
        var session = JsonSerializer.SerializeToElement(new { session = new { }, revision = stale ? "other" : "current" });
        if (!PetJson.MatchesSession(session, "current")) {
            scope.Cancel();
            chat = new();
        }
        return Task.CompletedTask;
    }
    var feed = new PetAttention(Read, Select, () => true, _ => { }, scope.Token, Verify);
    await feed.Refresh();
    await feed.Refresh();
    Check(feed.Snapshot == null && reads == 2 && !scope.IsCancellationRequested);
    await feed.Refresh();
    Check(reads == 2 && lookups == 1 && chat.Draft == "draft");
    await feed.Refresh();
    Check(reads == 3 && lookups == 2 && !claims.Contains("while-offline"));
    Check(chat.Draft == "draft" && chat.Error == PetSendError.Unconfirmed);
    Check(await chat.Send(scope.Token, Send) && ids.Count == 2 && ids[0] == ids[1]);
    chat.Edit("private");
    stale = true;
    await feed.Refresh();
    await feed.Refresh();
    Check(reads == 4 && scope.IsCancellationRequested && chat.Draft == "");
}
Check(!PetJson.MatchesSession(JsonSerializer.Deserialize<JsonElement>("{\"session\":null}"), "current"));
try {
    PetJson.MatchesSession(JsonSerializer.Deserialize<JsonElement>("{}"), "current");
    throw new Exception("Malformed session must not confirm sign-out");
} catch (System.IO.InvalidDataException) { }
