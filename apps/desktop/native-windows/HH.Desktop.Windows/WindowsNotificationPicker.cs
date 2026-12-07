using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Threading;
using App = HH.Desktop.Windows.WindowsNotificationAppCatalog.App;

namespace HH.Desktop.Windows;

internal static class WindowsNotificationPicker
{
    internal static App[]? Choose(Window owner, Func<string, string> text, WindowsNotificationAppCatalog catalog,
        IReadOnlySet<string> selected, bool allowed, CancellationToken token)
    {
        var dialog = new Window {
            Owner = owner, Title = text("notifications.sources"), Width = 480, Height = 540,
            MinWidth = 380, MinHeight = 350, WindowStartupLocation = WindowStartupLocation.CenterOwner
        };
        dialog.PreviewKeyDown += DesktopWindow.CloseOnShortcut;
        var layout = new DockPanel { Margin = new Thickness(18) };
        dialog.Content = layout;
        var header = new StackPanel();
        DockPanel.SetDock(header, Dock.Top);
        layout.Children.Add(header);
        header.Children.Add(new TextBlock { TextWrapping = TextWrapping.Wrap, Text = text("notifications.chooseSources") });
        if (catalog.InstalledUnavailable)
            header.Children.Add(new TextBlock { TextWrapping = TextWrapping.Wrap, Text = text("notifications.unavailable") });

        var search = new TextBox { TabIndex = 0, Padding = new Thickness(6, 4, 6, 4), Margin = new Thickness(0, 0, 0, 8) };
        header.Children.Add(new Label { Content = text("notifications.search"), Target = search });
        header.Children.Add(search);
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right,
            Margin = new Thickness(0, 12, 0, 0) };
        var save = new Button { TabIndex = 3, Content = text("notifications.saveSources"),
            IsDefault = true, Padding = new Thickness(14, 5, 14, 5) };
        buttons.Children.Add(new Button { TabIndex = 2, Content = text("notifications.cancel"), IsCancel = true,
            Padding = save.Padding, Margin = new Thickness(0, 0, 8, 0) });
        buttons.Children.Add(save);
        DockPanel.SetDock(buttons, Dock.Bottom);
        layout.Children.Add(buttons);

        var apps = catalog.Ordered(selected).ToArray();
        var names = apps.ToLookup(app => app.Name, StringComparer.CurrentCultureIgnoreCase);
        var list = new StackPanel();
        var scroll = new ScrollViewer { Content = list, VerticalScrollBarVisibility = ScrollBarVisibility.Auto };
        layout.Children.Add(scroll);
        var checks = new Dictionary<App, CheckBox>();
        var icons = new Dictionary<string, Image>();
        foreach (var app in apps)
        {
            var label = names[app.Name].Count() > 1 ? $"{app.Name} ({app.Id})" : app.Name;
            var row = new DockPanel();
            var image = new Image { Width = 20, Height = 20, Margin = new Thickness(4, 0, 8, 0) };
            icons.Add(app.Id, image);
            row.Children.Add(image);
            row.Children.Add(new TextBlock { Text = label, TextTrimming = TextTrimming.CharacterEllipsis,
                VerticalAlignment = VerticalAlignment.Center });
            var check = new CheckBox { TabIndex = 1, Content = row, ToolTip = app.Id, IsChecked = selected.Contains(app.Id),
                VerticalContentAlignment = VerticalAlignment.Center, Padding = new Thickness(2, 5, 2, 5) };
            AutomationProperties.SetName(check, label);
            checks.Add(app, check);
            list.Children.Add(check);
        }
        var empty = new TextBlock { Text = text(apps.Length == 0 ? "notifications.noApps" : "notifications.noMatches"),
            TextWrapping = TextWrapping.Wrap, Visibility = apps.Length == 0 ? Visibility.Visible : Visibility.Collapsed };
        list.Children.Add(empty);
        search.TextChanged += (_, _) =>
        {
            var query = search.Text.Trim();
            bool any = false;
            foreach (var (app, check) in checks)
            {
                bool match = app.Matches(query);
                check.Visibility = match ? Visibility.Visible : Visibility.Collapsed;
                any |= match;
            }
            empty.Visibility = any ? Visibility.Collapsed : Visibility.Visible;
            scroll.ScrollToTop();
        };
        if (!allowed)
        {
            void UpdateAction(object? sender, RoutedEventArgs? args) =>
                save.Content = text(checks.Values.Any(c => c.IsChecked == true) ? "notifications.allow" : "notifications.saveSources");
            list.AddHandler(CheckBox.CheckedEvent, new RoutedEventHandler(UpdateAction));
            list.AddHandler(CheckBox.UncheckedEvent, new RoutedEventHandler(UpdateAction));
            UpdateAction(null, null);
        }
        save.Click += (_, _) => dialog.DialogResult = true;
        using var cancel = token.Register(() => dialog.Dispatcher.BeginInvoke(() => { if (dialog.IsVisible) dialog.Close(); }));
        using var iconsLifetime = CancellationTokenSource.CreateLinkedTokenSource(token);
        dialog.Loaded += (_, _) =>
        {
            search.Focus();
            _ = LoadIcons(icons, dialog.Dispatcher, iconsLifetime.Token);
        };
        try
        {
            if (dialog.ShowDialog() != true) return null;
            return checks.Where(entry => entry.Value.IsChecked == true).Select(entry => entry.Key).ToArray();
        }
        finally { iconsLifetime.Cancel(); }
    }

    private static Task LoadIcons(Dictionary<string, Image> icons, Dispatcher dispatcher, CancellationToken token) =>
        Task.Run(() =>
        {
            foreach (var (id, image) in icons)
            {
                if (token.IsCancellationRequested) return;
                var icon = WindowsNotificationAppCatalog.ReadIcon(id);
                if (icon != null)
                    dispatcher.InvokeAsync(() => image.Source = icon, DispatcherPriority.Background, token);
            }
        });
}
