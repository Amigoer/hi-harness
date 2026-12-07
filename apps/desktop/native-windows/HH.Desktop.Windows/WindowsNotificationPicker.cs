using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using App = HH.Desktop.Windows.WindowsNotificationAppCatalog.App;

namespace HH.Desktop.Windows;

internal sealed partial class WindowsNotificationPicker : Window
{
    private sealed class Choice(App app, string label) : INotifyPropertyChanged
    {
        public string Label => label;
        public string Initial => StringInfo.GetNextTextElement(app.Name);
        public ImageSource? Icon { get; private set; }
        public bool NeedsBackdrop { get; private set; }
        public event PropertyChangedEventHandler? PropertyChanged;

        internal void SetIcon(ImageSource icon, bool needsBackdrop)
        {
            Icon = icon;
            NeedsBackdrop = needsBackdrop;
            PropertyChanged?.Invoke(this, new(nameof(Icon)));
            PropertyChanged?.Invoke(this, new(nameof(NeedsBackdrop)));
        }
    }

    private readonly Dictionary<App, CheckBox> checks = new();
    private readonly Func<string, string> text;
    private readonly bool allowed;

    private WindowsNotificationPicker(Window owner, Func<string, string> text, WindowsNotificationAppCatalog catalog,
        IReadOnlySet<string> selected, bool allowed, bool dark)
    {
        this.text = text;
        this.allowed = allowed;
        InitializeComponent();
        ApplyPalette(dark);
        Owner = owner;
        Height = Math.Min(Height, Math.Min(SystemParameters.WorkArea.Height, Math.Max(460, owner.ActualHeight)));
        Title = text("notifications.sources");
        PreviewKeyDown += DesktopWindow.CloseOnShortcut;
        Description.Text = text("notifications.chooseSources");
        if (catalog.InstalledUnavailable)
        {
            Warning.Text = text("notifications.unavailable");
            Warning.Visibility = Visibility.Visible;
        }
        Placeholder.Text = text("notifications.search");
        AutomationProperties.SetName(Search, Placeholder.Text);
        AutomationProperties.SetName(Clear, text("notifications.clear"));
        AutomationProperties.SetName(Dismiss, text("notifications.close"));
        All.Content = text("notifications.all");
        Selected.Content = text("notifications.selected");
        Cancel.Content = text("notifications.cancel");

        var apps = catalog.Ordered(selected).ToArray();
        var names = apps.ToLookup(app => app.Name, StringComparer.CurrentCultureIgnoreCase);
        foreach (var app in apps)
        {
            var label = names[app.Name].Count() > 1 ? $"{app.Name} ({app.Id})" : app.Name;
            var check = new CheckBox { TabIndex = 3, DataContext = new Choice(app, label),
                ToolTip = app.Id, IsChecked = selected.Contains(app.Id) };
            AutomationProperties.SetName(check, label);
            checks.Add(app, check);
            Rows.Children.Add(check);
        }
        // Filtering only changes visibility. Saving always reads the entire selection.
        Rows.AddHandler(CheckBox.CheckedEvent, new RoutedEventHandler(SelectionChanged));
        Rows.AddHandler(CheckBox.UncheckedEvent, new RoutedEventHandler(SelectionChanged));
        Search.TextChanged += FilterChanged;
        Selected.Checked += FilterChanged;
        Selected.Unchecked += FilterChanged;
        Refresh();
    }

    private void ApplyPalette(bool dark)
    {
        void Set(string key, string lightColor, string darkColor, Brush system) =>
            Resources[key] = SystemParameters.HighContrast ? system :
                new SolidColorBrush((Color)ColorConverter.ConvertFromString(dark ? darkColor : lightColor));

        Set("Surface", "#FFFFFF", "#242426", SystemColors.WindowBrush);
        Set("Ink", "#242426", "#FAFAFA", SystemColors.WindowTextBrush);
        Set("OnInk", "#FFFFFF", "#18181B", SystemColors.WindowBrush);
        Set("Secondary", "#696972", "#B5B5BF", SystemColors.WindowTextBrush);
        Set("Line", "#E5E5EA", "#424248", SystemColors.WindowTextBrush);
        Set("Field", "#F5F5F7", "#333337", SystemColors.WindowBrush);
        Set("Hover", "#F2F2F4", "#3B3B40", SystemColors.ControlBrush);
        Set("Ring", "#BCBCC5", "#808089", SystemColors.WindowTextBrush);
        Set("Focus", "#9696A0", "#A2A2B0", SystemColors.HighlightBrush);
    }

    private void SelectionChanged(object sender, RoutedEventArgs args)
    {
        if (Selected.IsChecked == true && args.OriginalSource is CheckBox { IsKeyboardFocused: true } row)
            row.MoveFocus(new TraversalRequest(FocusNavigationDirection.Next));
        Refresh();
    }

    private void FilterChanged(object sender, RoutedEventArgs args)
    {
        Refresh();
        Scroll.ScrollToTop();
    }

    private void Refresh()
    {
        var query = Search.Text.Trim();
        var onlySelected = Selected.IsChecked == true;
        var count = 0;
        bool any = false;
        foreach (var (app, check) in checks)
        {
            var chosen = check.IsChecked == true;
            if (chosen) count++;
            var visible = (!onlySelected || chosen) && app.Matches(query);
            check.Visibility = visible ? Visibility.Visible : Visibility.Collapsed;
            any |= visible;
        }
        Placeholder.Visibility = Search.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        Clear.Visibility = Search.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        Empty.Visibility = any ? Visibility.Collapsed : Visibility.Visible;
        Empty.Text = text(checks.Count == 0 ? "notifications.noApps" :
            onlySelected && count == 0 ? "notifications.noneSelected" : "notifications.noMatches");
        Count.Text = string.Format(text("notifications.count"), count);
        Save.Content = text(!allowed && count > 0 ? "notifications.allow" : "notifications.saveSources");
    }

    private void DragHeader(object sender, MouseButtonEventArgs args) => DragMove();
    private void DismissClick(object sender, RoutedEventArgs args) => DialogResult = false;
    private void SaveClick(object sender, RoutedEventArgs args) => DialogResult = true;
    private void ClearClick(object sender, RoutedEventArgs args)
    {
        Search.Clear();
        Search.Focus();
    }

    internal static App[]? Choose(Window owner, Func<string, string> text, WindowsNotificationAppCatalog catalog,
        IReadOnlySet<string> selected, bool allowed, bool dark, CancellationToken token)
    {
        var dialog = new WindowsNotificationPicker(owner, text, catalog, selected, allowed, dark);
        using var cancel = token.Register(() => dialog.Dispatcher.BeginInvoke(() => { if (dialog.IsVisible) dialog.Close(); }));
        using var iconsLifetime = CancellationTokenSource.CreateLinkedTokenSource(token);
        dialog.Loaded += (_, _) =>
        {
            dialog.Search.Focus();
            dialog.LoadIcons(dark, iconsLifetime.Token);
        };
        try
        {
            if (dialog.ShowDialog() != true) return null;
            return dialog.checks.Where(entry => entry.Value.IsChecked == true).Select(entry => entry.Key).ToArray();
        }
        finally { iconsLifetime.Cancel(); }
    }

    // Shell can return a white or black glyph on a transparent background.
    // Only back single-tone glyphs so full-color artwork keeps its own background.
    private static bool NeedsBackdrop(ImageSource icon, bool dark)
    {
        if (icon is not BitmapSource bitmap || bitmap.Format != PixelFormats.Bgra32) return false;
        int stride = bitmap.PixelWidth * 4;
        var pixels = new byte[stride * bitmap.PixelHeight];
        bitmap.CopyPixels(pixels, stride, 0);
        bool visible = false;
        for (int i = 0; i < pixels.Length; i += 4)
        {
            if (pixels[i + 3] < 128) continue;
            visible = true;
            for (int channel = i; channel < i + 3; channel++)
                if (dark ? pixels[channel] > 64 : pixels[channel] < 208) return false;
        }
        return visible;
    }

    private void LoadIcons(bool dark, CancellationToken token)
    {
        var items = checks.Select(pair => (pair.Key.Id, Choice: (Choice)pair.Value.DataContext)).ToArray();
        _ = Task.Run(() =>
        {
            foreach (var (id, choice) in items)
            {
                if (token.IsCancellationRequested) return;
                var icon = WindowsNotificationAppCatalog.ReadIcon(id);
                if (icon == null) continue;
                bool backdrop = NeedsBackdrop(icon, dark);
                Dispatcher.InvokeAsync(() => choice.SetIcon(icon, backdrop), DispatcherPriority.Background, token);
            }
        });
    }
}
