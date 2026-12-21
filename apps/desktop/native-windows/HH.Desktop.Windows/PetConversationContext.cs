using System;

namespace HH.Desktop.Windows;

// Window activation and WebView navigation are independent. While changing
// chats, only a report from the newly committed view can resume read tracking.
internal sealed class PetConversationContext
{
    private string? identity;
    private string? conversation;
    private string? navigation;

    // The message and its read guard have the same lifetime until dispatch.
    // After that, only the receiving document can confirm the destination.
    internal string? QueuedMessage { get; private set; }

    internal void QueueNavigation(string current, Func<string, string> encode)
    {
        var token = Guid.NewGuid().ToString("N");
        QueuedMessage = encode(token);
        navigation = token;
        identity = current;
        conversation = null;
    }

    internal void DidDispatch() => QueuedMessage = null;

    internal void OpenPage()
    {
        // Activating settings must not count as viewing the chat underneath.
        // A live document keeps its dispatched token when the overlay closes.
        conversation = null;
        if (QueuedMessage != null) ClearUnless(null);
    }

    internal void DocumentChanged()
    {
        if (QueuedMessage == null) ClearUnless(null);
    }

    internal bool Report(string? current, string? id, string? deliveryId)
    {
        if (QueuedMessage != null || navigation != deliveryId || (navigation != null && identity != current))
            return false;
        identity = current;
        conversation = id is { Length: > 0 and <= 160 } ? id : null;
        return true;
    }

    internal string? Viewed(string? current, bool foreground) =>
        foreground && current != null && identity == current ? conversation : null;

    internal void ClearUnless(string? current)
    {
        if (current != null && current == identity) return;
        QueuedMessage = identity = conversation = navigation = null;
    }
}
