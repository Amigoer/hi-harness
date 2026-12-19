using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace HH.Desktop.Windows;

// Installed and development hosts use the same snapshot boundary and delivery protocol.
internal static class PetOutputs
{
    internal sealed record Target(string Channel, Func<string?, bool> Present);

    private static IEnumerable<JsonElement> Candidates(JsonElement snapshot) =>
        snapshot.GetProperty("items").EnumerateArray().Where(item =>
            item.TryGetProperty("outputRequestId", out _) && item.TryGetProperty("outputChannels", out var channels)
            && channels.GetArrayLength() > 0);

    internal static async Task Deliver(JsonElement? previous, JsonElement snapshot,
        Func<JsonElement, Target?> select, Func<string, object, Task<JsonElement>> post, CancellationToken token)
    {
        // The first snapshot after startup, sign-in or a lost connection is a baseline.
        if (previous is not { } before) return;
        var seen = Candidates(before).Select(item => item.GetProperty("outputRequestId").GetString()).ToHashSet();
        foreach (var item in Candidates(snapshot)) {
            token.ThrowIfCancellationRequested();
            var id = item.GetProperty("outputRequestId").GetString()!;
            if (!seen.Add(id) || select(item) is not { } target) continue;
            if (!item.GetProperty("outputChannels").EnumerateArray().Any(channel => channel.GetString() == target.Channel))
                continue;
            var route = "/windows-host/outputs/" + id;
            var claim = await post(route + "/claim", new { channelId = target.Channel });
            token.ThrowIfCancellationRequested();
            if (claim.ValueKind != JsonValueKind.Object || !claim.TryGetProperty("deliveryId", out var delivery) ||
                delivery.ValueKind != JsonValueKind.String) continue;
            var preview = claim.TryGetProperty("preview", out var text) && text.ValueKind == JsonValueKind.String
                ? text.GetString() : null;
            string state;
            try {
                state = target.Present(preview) ? "accepted" : "failed";
            } catch (Exception ex) {
                Console.Error.WriteLine("output_present: " + ex.GetType().Name);
                state = "unknown_outcome";
            }
            token.ThrowIfCancellationRequested();
            await post(route + "/receipt", new { deliveryId = delivery.GetString(), state });
        }
    }
}
