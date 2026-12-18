using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Threading;

namespace HH.Desktop.Windows;

internal sealed partial class CompanionWindow
{
    private readonly TextBox draft = new() {
        BorderThickness = new Thickness(0), Background = Brushes.Transparent, Foreground = PanelInk,
        FontSize = 13, VerticalContentAlignment = VerticalAlignment.Center
    };
    private readonly Button openChat = PanelButton("\uE8F2", 30, 32);
    private readonly Button sendChat = PanelButton("↑", 30, 32);
    private readonly TextBlock hint = PanelText("", 13, FontWeights.Normal, PanelMuted);
    private readonly TextBlock sendStatus = PanelText("", 11, FontWeights.Normal, Brushes.Firebrick);
    private string? composerIdentity;

    private StackPanel BuildComposer()
    {
        var row = new DockPanel();
        openChat.FontFamily = new FontFamily("Segoe MDL2 Assets");
        openChat.FontSize = 14;
        openChat.Click += (_, _) => { panel.IsOpen = false; OpenMainWindow(PetPage.MainChat); };
        sendChat.Click += (_, _) => SubmitChat();
        DockPanel.SetDock(sendChat, Dock.Right);
        row.Children.Add(openChat);
        row.Children.Add(sendChat);
        hint.IsHitTestVisible = false;
        hint.TextWrapping = TextWrapping.NoWrap;
        hint.TextTrimming = TextTrimming.CharacterEllipsis;
        hint.Margin = new Thickness(3, 0, 0, 0);
        row.Children.Add(new Grid { Children = { hint, draft } });
        draft.PreviewMouseDown += (_, _) => {
            // The pet normally declines WM_MOUSEACTIVATE. Only text entry needs keyboard focus.
            if (!IsActive) Activate();
        };
        draft.TextChanged += (_, _) => {
            sendStatus.Visibility = Visibility.Collapsed;
            RefreshSend();
        };
        draft.KeyDown += (_, e) => {
            if (e.Key != Key.Enter || Keyboard.Modifiers != ModifierKeys.None) return;
            e.Handled = true;
            SubmitChat();
        };
        sendStatus.Visibility = Visibility.Collapsed;
        sendStatus.Margin = new Thickness(5, 0, 5, 6);
        return new StackPanel {
            Margin = new Thickness(22, 9, 22, 20),
            Children = { sendStatus, new Border { Child = row, Background = PanelWhite, BorderBrush = PanelLine,
                BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(14), Padding = new Thickness(6, 5, 6, 5) } }
        };
    }

    private void RefreshComposer(string name)
    {
        hint.Text = string.Format(main.PetText("pet.chatWith"), name);
        AutomationProperties.SetName(draft, hint.Text);
        AutomationProperties.SetName(openChat, main.PetText("pet.open"));
        openChat.ToolTip = main.PetText("pet.open");
        AutomationProperties.SetName(sendChat, main.PetText("pet.send"));
        sendChat.ToolTip = main.PetText("pet.send");
        sendStatus.Text = main.PetText("pet.sendUnconfirmed");
        RefreshSend();
    }

    private void RefreshSend()
    {
        hint.Visibility = draft.Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        draft.IsEnabled = pets.Identity != null && !pets.Chat.Sending;
        sendChat.IsEnabled = draft.IsEnabled && !string.IsNullOrWhiteSpace(draft.Text);
        sendChat.Content = pets.Chat.Sending ? "…" : "↑";
        sendChat.Foreground = sendChat.IsEnabled ? Brushes.RoyalBlue : PanelMuted;
    }

    private async void SubmitChat()
    {
        if (composerIdentity is not { } expected || !sendChat.IsEnabled || pets.Chat.Sending) return;
        var chat = pets.Chat;
        sendStatus.Visibility = Visibility.Collapsed;
        var pending = pets.SendChat(draft.Text, expected);
        RefreshSend();
        var accepted = await pending;
        if (chat != pets.Chat || pets.Identity != expected) return;
        RefreshSend();
        if (accepted) {
            draft.Clear();
            panel.IsOpen = false;
        } else sendStatus.Visibility = Visibility.Visible;
    }

    private readonly Popup bubble = new() {
        Placement = PlacementMode.Top, VerticalOffset = -6, StaysOpen = true, AllowsTransparency = true
    };
    private readonly DispatcherTimer timeout = new() { Interval = TimeSpan.FromSeconds(12) };
    private readonly Dictionary<string, (JsonElement Item, string? Preview)> reminders = new();
    private readonly TextBlock headline = PanelText("", 13, FontWeights.SemiBold);
    private readonly TextBlock detail = PanelText("", 12, FontWeights.Normal, PanelMuted);
    private readonly Button closeBubble = PanelButton("×", 28, 32);

    private void SetupBubble(Grid anchor)
    {
        bubble.PlacementTarget = anchor;
        headline.TextWrapping = detail.TextWrapping = TextWrapping.NoWrap;
        headline.TextTrimming = detail.TextTrimming = TextTrimming.CharacterEllipsis;
        detail.Margin = new Thickness(0, 3, 0, 0);
        var message = PanelButton(new StackPanel { Width = 245, Children = { headline, detail } }, 258, 54);
        message.Click += (_, _) => {
            if (reminders.Count == 1 && pets.Identity is { } identity) {
                var item = reminders.First().Value.Item;
                DismissBubble();
                OpenMainWindow(PetPage.MainChat, item, identity);
            } else if (reminders.Count > 1) panel.IsOpen = true;
        };
        closeBubble.Click += (_, _) => DismissBubble();
        var card = new Border {
            Background = Brushes.White, BorderBrush = PanelLine, BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(26), Padding = new Thickness(12, 5, 8, 5), Margin = new Thickness(8),
            Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { message, closeBubble } },
            Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 12, ShadowDepth = 2, Opacity = 0.16 }
        };
        bubble.Child = card;
        card.MouseEnter += (_, _) => timeout.Stop();
        card.MouseLeave += (_, _) => { if (bubble.IsOpen) timeout.Start(); };
        timeout.Tick += (_, _) => DismissBubble();
        LocationChanged += (_, _) => {
            if (!bubble.IsOpen) return;
            // WPF popups do not follow a moving placement target automatically.
            bubble.HorizontalOffset += 1;
            bubble.HorizontalOffset -= 1;
        };
    }

    private void DismissBubble()
    {
        timeout.Stop();
        bubble.IsOpen = false;
        reminders.Clear();
        headline.Text = detail.Text = "";
    }

    internal bool ShowBubble(JsonElement item, string identity, string? preview)
    {
        if (!IsVisible || panel.IsOpen || main.IsMainForeground || pets.IsMuted || pets.Identity != identity ||
            pets.IsResultRead(item) || !PetBubble.Eligible(item)) return false;
        reminders[item.GetProperty("key").GetString()!] = (item, preview);
        RenderBubble();
        bubble.IsOpen = true;
        timeout.Stop();
        if (!bubble.Child.IsMouseOver) timeout.Start();
        return true;
    }

    private void RenderBubble()
    {
        var (item, preview) = reminders.Values.OrderByDescending(r => r.Item.GetProperty("requiresAction").GetBoolean()).First();
        var action = item.GetProperty("requiresAction").GetBoolean();
        var copy = InstalledRuntime.AttentionCopy(item, main.PetLanguage);
        headline.Text = reminders.Count > 1 ? string.Format(main.PetText("pet.newMessages"), reminders.Count) :
            pets.PreviewReplies ? copy.Title : main.PetText(action ? "pet.action" : "pet.newReply");
        var summary = action ? copy.Summary : preview ?? copy.Summary;
        detail.Text = pets.PreviewReplies && !string.IsNullOrWhiteSpace(summary) ? summary :
            main.PetText(reminders.Count > 1 ? "pet.viewMessages" : "pet.openConversation");
        AutomationProperties.SetName(closeBubble, main.PetText("pet.closeBubble"));
    }

    private void UpdateBubble(JsonElement? previous, JsonElement? next)
    {
        if (next == null || main.IsMainForeground || panel.IsOpen || pets.IsMuted || pets.Identity is not { } identity) {
            DismissBubble();
            return;
        }
        if (previous == null) return;
        var live = next.Value.GetProperty("items").EnumerateArray()
            .Where(i => PetBubble.Eligible(i) && !pets.IsResultRead(i)).ToArray();
        foreach (var key in reminders.Keys.ToArray())
            if (!live.Any(i => i.GetProperty("key").GetString() == key)) reminders.Remove(key);
        if (reminders.Count == 0) DismissBubble();
        else RenderBubble();
        foreach (var item in PetBubble.NewLocalItems(previous.Value, live)) ShowBubble(item, identity, null);
    }
}
