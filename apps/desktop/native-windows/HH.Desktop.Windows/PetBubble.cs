using System.Collections.Generic;
using System.Linq;
using System.Text.Json;

namespace HH.Desktop.Windows;

internal static class PetBubble
{
    internal static bool Eligible(JsonElement item)
    {
        if (item.TryGetProperty("seen", out var seen) && seen.ValueKind == JsonValueKind.True) return false;
        if (item.TryGetProperty("outputChannels", out var channels) &&
            !channels.EnumerateArray().Any(channel => channel.GetString() == "companion_bubble")) return false;
        return item.GetProperty("requiresAction").GetBoolean()
            ? item.GetProperty("systemNotification").GetBoolean()
            : item.GetProperty("kind").GetString() == "result";
    }

    // WindowsNotifications owns claims and receipts. Never bypass it for a managed output.
    internal static IEnumerable<JsonElement> NewLocalItems(JsonElement previous, IEnumerable<JsonElement> eligible)
    {
        var keys = previous.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("key").GetString()).ToHashSet();
        return eligible.Where(item => !item.TryGetProperty("outputRequestId", out _) &&
            !item.TryGetProperty("outputChannels", out _) && !keys.Contains(item.GetProperty("key").GetString()));
    }
}
