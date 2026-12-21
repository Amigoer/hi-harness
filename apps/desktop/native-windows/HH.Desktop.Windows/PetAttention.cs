using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;

namespace HH.Desktop.Windows;

// One feed per signed-in identity. Device pairing only enables an extra delivery channel.
internal sealed class PetAttention(
    Func<string, object?, CancellationToken, Task<JsonElement>> request,
    Func<JsonElement, PetOutputs.Target?> select,
    Func<bool> canNotify,
    Action<bool> changed,
    CancellationToken scope)
{
    private bool reading;
    private bool allowAlerts;
    private int interval;
    private readonly PetOutputs outputs = new();
    internal JsonElement? Snapshot { get; private set; }

    // Keep the feed and its baseline when muting or entering the foreground.
    internal void InterruptDelivery()
    {
        allowAlerts = false;
        outputs.Interrupt();
    }

    internal void Disconnect()
    {
        interval++;
        InterruptDelivery();
        if (Snapshot == null) return;
        Snapshot = null;
        changed(false);
    }

    internal async Task Refresh()
    {
        if (reading || scope.IsCancellationRequested) return;
        var current = interval;
        JsonElement snapshot;
        // A read started under mute stays silent even if the timer expires mid-request.
        allowAlerts = canNotify();
        reading = true;
        try {
            using var read = CancellationTokenSource.CreateLinkedTokenSource(scope);
            read.CancelAfter(TimeSpan.FromSeconds(8));
            snapshot = await request("/windows-host/attention", null, read.Token);
            read.Token.ThrowIfCancellationRequested();
            PetSnapshot.Validate(snapshot);
        }
        catch (Exception) when (scope.IsCancellationRequested || current != interval) { return; }
        catch (HttpRequestException ex) when (ex.StatusCode is HttpStatusCode.Unauthorized
            or HttpStatusCode.Conflict or HttpStatusCode.Forbidden) { throw; }
        catch (Exception error) when (error is HttpRequestException or OperationCanceledException
            or IOException or JsonException or InvalidDataException) {
            Disconnect();
            Console.Error.WriteLine("pet_attention: " + error.GetType().Name);
            return;
        }
        finally { reading = false; }

        if (current != interval || scope.IsCancellationRequested) return;
        var previous = Snapshot;
        Snapshot = snapshot;
        var notify = previous != null && allowAlerts && canNotify();
        changed(notify);
        if (!notify || current != interval || scope.IsCancellationRequested) return;
        // Release the read lock before claiming. New snapshots can resolve approvals during a slow claim.
        try { await outputs.Deliver(previous, snapshot, select, request, scope); }
        catch (Exception ex) when (scope.IsCancellationRequested && ex is
            OperationCanceledException or HttpRequestException or IOException) { }
    }
}
