using System;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using HH.Desktop.Windows;

static void Check(bool condition) { if (!condition) throw new Exception("Pet chat check failed"); }
var chat = new PetChat();
var ready = new TaskCompletionSource();
var attempts = new System.Collections.Generic.List<string>();
async Task<JsonElement> Request(string path, CancellationToken token, object? body)
{
    if (body == null) {
        Check(path == "/hh-api/v1/chat/conversations/main");
        await ready.Task;
        return JsonSerializer.SerializeToElement(new { conversationId = "main_1" });
    }
    Check(path == "/hh-api/v1/chat/conversations/main_1/messages?response=receipt");
    var json = JsonSerializer.SerializeToElement(body);
    Check(json.GetProperty("text").GetString() == "你好 / hello");
    attempts.Add(json.GetProperty("clientMessageId").GetString()!);
    return attempts.Count == 1 ? JsonSerializer.SerializeToElement(new { }) :
        JsonSerializer.SerializeToElement(new { messageId = "ok" });
}

const string text = "  你好 / hello ";
Check(!await chat.Send("  ", default, Request));
var pending = chat.Send(text, default, Request);
Check(!await chat.Send(text, default, Request));
ready.SetResult();
Check(!await pending && !chat.Sending);
Check(await chat.Send(text, default, Request));
Check(await chat.Send(text, default, Request));
Check(attempts.Count == 3 && attempts[0] == attempts[1] && attempts[1] != attempts[2]);
using var scope = new CancellationTokenSource();
Check(!await chat.Send(text, scope.Token, (path, token, body) => {
    Check(body == null);
    scope.Cancel();
    return Task.FromResult(JsonSerializer.SerializeToElement(new { conversationId = "old" }));
}));
Check(!await chat.Send(text, default, (path, token, body) => {
    Check(body == null);
    return Task.FromResult(JsonSerializer.SerializeToElement(new { conversationId = "../other" }));
}));
