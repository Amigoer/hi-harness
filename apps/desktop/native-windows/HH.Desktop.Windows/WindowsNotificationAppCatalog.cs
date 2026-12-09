using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using Microsoft.CSharp.RuntimeBinder;

namespace HH.Desktop.Windows;

// AppsFolder includes desktop shortcuts and packaged apps before their first toast.
// Only a real AppUserModel.ID can be matched against UserNotification.AppInfo.
internal sealed class WindowsNotificationAppCatalog(string packageFamily)
{
    internal sealed record App(string Id, string Name)
    {
        internal bool Matches(string query) => Name.Contains(query, StringComparison.CurrentCultureIgnoreCase) ||
            Id.Contains(query, StringComparison.OrdinalIgnoreCase);
    }
    private readonly Dictionary<string, App> apps = new(StringComparer.Ordinal);
    internal bool InstalledUnavailable { get; private set; }

    internal void Add(string? id, string? name)
    {
        if (string.IsNullOrWhiteSpace(id) ||
            id.StartsWith(packageFamily + "!", StringComparison.OrdinalIgnoreCase)) return;
        apps.TryGetValue(id, out var known);
        var label = string.IsNullOrWhiteSpace(name) ? known?.Name ?? id : name;
        apps[id] = new(id, label[..Math.Min(label.Length, 250)]);
    }

    internal IEnumerable<App> Ordered(IReadOnlySet<string> selected) => apps.Values
        .OrderByDescending(app => selected.Contains(app.Id))
        .ThenBy(app => app.Name, StringComparer.CurrentCultureIgnoreCase)
        .ThenBy(app => app.Id, StringComparer.Ordinal);

    internal static Task<WindowsNotificationAppCatalog> LoadAsync(string family, CancellationToken token)
    {
        // Enumerate the Shell folder on its own apartment, away from the dispatcher.
        var result = new TaskCompletionSource<WindowsNotificationAppCatalog>(TaskCreationOptions.RunContinuationsAsynchronously);
        var worker = new Thread(() =>
        {
            try
            {
                var catalog = new WindowsNotificationAppCatalog(family);
                catalog.ReadInstalled(token);
                result.SetResult(catalog);
            }
            catch (OperationCanceledException) { result.SetCanceled(token); }
            catch (Exception error) { result.SetException(error); }
        }) { IsBackground = true };
        worker.SetApartmentState(ApartmentState.STA);
        worker.Start();
        return result.Task;
    }

    private void ReadInstalled(CancellationToken token)
    {
        dynamic? shell = null, folder = null, items = null;
        try
        {
            shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application", true)!)!;
            folder = shell.NameSpace("shell:AppsFolder");
            items = folder.Items();
            int count = items.Count;
            for (int index = 0; index < count; index++)
            {
                token.ThrowIfCancellationRequested();
                dynamic? item = null;
                try
                {
                    item = items.Item(index);
                    string? id = item.ExtendedProperty("System.AppUserModel.ID") as string;
                    if (string.IsNullOrWhiteSpace(id)) continue;
                    string? name = item.Name as string;
                    Add(id, name);
                }
                catch (Exception error) when (error is COMException or RuntimeBinderException or UnauthorizedAccessException)
                {
                    // A shortcut can disappear while this folder is being enumerated.
                }
                finally { if (item != null) Marshal.ReleaseComObject(item); }
            }
        }
        catch (Exception error) when (error is COMException or RuntimeBinderException or UnauthorizedAccessException)
        {
            // Saved selections and current toast sources can still be managed.
            InstalledUnavailable = true;
        }
        finally
        {
            if (items != null) Marshal.ReleaseComObject(items);
            if (folder != null) Marshal.ReleaseComObject(folder);
            if (shell != null) Marshal.ReleaseComObject(shell);
        }
    }

    [ComImport, Guid("BCC18B79-BA16-442F-80C4-8A59C30C463B"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItemImageFactory
    {
        void GetImage(System.Drawing.Size size, uint flags, out IntPtr bitmap);
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, PreserveSig = false)]
    private static extern void SHCreateItemFromParsingName(string path, IntPtr context, in Guid iid,
        [MarshalAs(UnmanagedType.Interface)] out IShellItemImageFactory factory);
    [DllImport("gdi32.dll")]
    private static extern bool DeleteObject(IntPtr handle);

    internal static ImageSource? ReadIcon(string id)
    {
        IShellItemImageFactory? factory = null;
        IntPtr bitmap = IntPtr.Zero;
        try
        {
            SHCreateItemFromParsingName(@"shell:AppsFolder\" + id, IntPtr.Zero, typeof(IShellItemImageFactory).GUID, out factory);
            const uint iconOnly = 0x4;
            factory.GetImage(new System.Drawing.Size(32, 32), iconOnly, out bitmap);
            var icon = Imaging.CreateBitmapSourceFromHBitmap(bitmap, IntPtr.Zero, Int32Rect.Empty, BitmapSizeOptions.FromEmptyOptions());
            icon.Freeze();
            return icon;
        }
        catch (Exception error) when (error is COMException or ArgumentException or InvalidOperationException or UnauthorizedAccessException or System.IO.IOException)
        {
            return null;
        }
        finally
        {
            if (bitmap != IntPtr.Zero) DeleteObject(bitmap);
            if (factory != null) Marshal.ReleaseComObject(factory);
        }
    }
}
