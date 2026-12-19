using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;

namespace HH.Desktop.Windows;

internal static class PetBubble
{
    private static string SingleLine(string? text, int limit)
    {
        var line = string.Join(" ", (text ?? "").Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries));
        var characters = new StringInfo(line);
        return characters.LengthInTextElements <= limit ? line : characters.SubstringByTextElements(0, limit - 1) + "…";
    }

    internal static (string Title, string Summary) ReplyDetails(JsonElement item, bool enabled, string? preview,
        string fallbackTitle)
    {
        if (!enabled || item.GetProperty("kind").GetString() != "result") return ("", "");
        var title = fallbackTitle;
        if (item.TryGetProperty("presentation", out var presentation) && presentation.ValueKind == JsonValueKind.Object) {
            if (presentation.TryGetProperty("source", out var source) && source.GetString() == "main")
                title = "";
            else if (presentation.TryGetProperty("conversationTitle", out var name) && !string.IsNullOrWhiteSpace(name.GetString()))
                title = name.GetString()!;
        } else if (!item.TryGetProperty("goalId", out _) &&
            (!item.TryGetProperty("conversationPurpose", out var purpose) || purpose.GetString() != "history")) {
            title = "";
        }
        return (SingleLine(title, 20), SingleLine(preview ?? item.GetProperty("summary").GetString(), 120));
    }

    internal static bool Eligible(JsonElement item)
    {
        if (item.TryGetProperty("seen", out var seen) && seen.ValueKind == JsonValueKind.True) return false;
        if (item.TryGetProperty("outputChannels", out var channels) &&
            !channels.EnumerateArray().Any(channel => channel.GetString() == "companion_bubble")) return false;
        return item.GetProperty("requiresAction").GetBoolean()
            ? item.GetProperty("systemNotification").GetBoolean()
            : item.GetProperty("kind").GetString() == "result";
    }

    // Managed results require a claim and receipt through PetOutputs on both hosts.
    internal static IEnumerable<JsonElement> NewLocalItems(JsonElement previous, IEnumerable<JsonElement> eligible)
    {
        var keys = previous.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("key").GetString()).ToHashSet();
        return eligible.Where(item => !item.TryGetProperty("outputRequestId", out _) &&
            !item.TryGetProperty("outputChannels", out _) && !keys.Contains(item.GetProperty("key").GetString()));
    }
}
