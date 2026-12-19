using System;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace HH.Desktop.Windows;

// A retry after a missing receipt must use the same client message ID.
internal sealed class PetChat
{
    private string? attemptedText;
    private string? messageId;
    internal string Draft { get; private set; } = "";
    internal bool Sending { get; private set; }
    internal bool Unconfirmed { get; private set; }
    internal event Action? Changed;

    internal void Edit(string text)
    {
        if (Sending || Draft == text) return;
        Draft = text;
        Unconfirmed = false;
        Changed?.Invoke();
    }

    internal async Task<bool> Send(CancellationToken scope,
        Func<string, CancellationToken, object?, Task<JsonElement>> request)
    {
        var text = Draft.Trim();
        if (Sending || text.Length == 0 || scope.IsCancellationRequested) return false;
        if (text != attemptedText) {
            attemptedText = text;
            messageId = Guid.NewGuid().ToString("N");
        }
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(scope);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        Sending = true;
        Unconfirmed = false;
        Changed?.Invoke();
        try {
            const string path = "/hh-api/v1/chat/conversations/";
            var main = await request(path + "main", timeout.Token, null);
            timeout.Token.ThrowIfCancellationRequested();
            var id = main.GetProperty("conversationId").GetString();
            if (string.IsNullOrEmpty(id) || !id.All(c => char.IsAsciiLetterOrDigit(c) || c is '_' or '-')) return false;
            var receipt = await request(path + id + "/messages?response=receipt", timeout.Token,
                new { text, clientMessageId = messageId });
            timeout.Token.ThrowIfCancellationRequested();
            if (string.IsNullOrEmpty(receipt.GetProperty("messageId").GetString())) return false;
            Draft = "";
            attemptedText = messageId = null;
            return true;
        } catch (Exception error) when (error is HttpRequestException or OperationCanceledException or IOException
            or JsonException or InvalidOperationException or System.Collections.Generic.KeyNotFoundException or InvalidDataException) {
            return false;
        } finally {
            Sending = false;
            Unconfirmed = messageId != null && !scope.IsCancellationRequested;
            Changed?.Invoke();
        }
    }
}
