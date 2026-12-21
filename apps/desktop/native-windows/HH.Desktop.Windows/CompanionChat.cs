using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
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
    private readonly Button tools = PanelButton("+", 24, 24);
    private readonly Button sendChat = PanelButton("↑", 24, 24);
    private readonly TextBlock hint = PanelText("", 13, FontWeights.Normal, PanelMuted);
    private readonly TextBlock sendStatus = PanelText("", 11, FontWeights.Normal, Brushes.Firebrick);
    private PetChat? composer;

    private StackPanel BuildComposer()
    {
        var row = new DockPanel();
        var menu = PetMenu(fromPanel: true);
        tools.ContextMenu = menu;
        tools.Click += (_, _) => {
            menu.PlacementTarget = tools;
            menu.Placement = PlacementMode.Bottom;
            menu.IsOpen = true;
        };
        menu.Opened += (_, _) => panel.StaysOpen = true;
        menu.Closed += (_, _) => panel.StaysOpen = false;
        panel.Closed += (_, _) => { if (menu.IsOpen) menu.IsOpen = false; };
        sendChat.Click += (_, _) => SubmitChat();
        var send = new Border { Child = sendChat, Background = Brushes.RoyalBlue, CornerRadius = new CornerRadius(12),
            VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(8, 0, 0, 0) };
        DockPanel.SetDock(send, Dock.Right);
        row.Children.Add(new Border { Child = tools, Background = PanelLine, CornerRadius = new CornerRadius(12),
            VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 6, 0) });
        row.Children.Add(send);
        hint.IsHitTestVisible = false;
        hint.TextWrapping = TextWrapping.NoWrap;
        hint.TextTrimming = TextTrimming.CharacterEllipsis;
        hint.Margin = new Thickness(3, 0, 0, 0);
        row.Children.Add(new Grid { Children = { hint, draft } });
        draft.PreviewMouseDown += (_, _) => {
            // The pet normally declines WM_MOUSEACTIVATE. Only text entry needs keyboard focus.
            if (!IsActive) Activate();
        };
        draft.TextChanged += (_, _) => composer?.Edit(draft.Text);
        draft.KeyDown += (_, e) => {
            if (e.Key != Key.Enter || Keyboard.Modifiers != ModifierKeys.None) return;
            e.Handled = true;
            SubmitChat();
        };
        sendStatus.TextWrapping = TextWrapping.Wrap;
        sendStatus.Visibility = Visibility.Collapsed;
        sendStatus.Background = Brushes.White;
        sendStatus.Padding = new Thickness(8, 4, 8, 4);
        sendStatus.Margin = new Thickness(5, 0, 5, 6);
        return new StackPanel {
            Children = { sendStatus, new Border { Child = row, Background = Brushes.White, BorderBrush = PanelLine,
                BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(20), Height = 40, Padding = new Thickness(7, 0, 7, 0) } }
        };
    }

    private void BindComposer(PetChat? chat)
    {
        if (composer != null) composer.Changed -= RefreshSend;
        composer = chat;
        if (composer != null) composer.Changed += RefreshSend;
        // Undo history must not survive an account switch.
        draft.IsUndoEnabled = false;
        RefreshSend();
        draft.IsUndoEnabled = true;
    }

    private void RefreshComposer(string name)
    {
        hint.Text = string.Format(main.PetText("pet.chatWith"), name);
        AutomationProperties.SetName(draft, hint.Text);
        AutomationProperties.SetName(tools, main.PetText("pet.more"));
        tools.ToolTip = main.PetText("pet.more");
        AutomationProperties.SetName(sendChat, main.PetText("pet.send"));
        sendChat.ToolTip = main.PetText("pet.send");
        RefreshSend();
    }

    private void RefreshSend()
    {
        var text = composer?.Draft ?? "";
        if (draft.Text != text) draft.Text = text;
        sendStatus.Text = composer?.Error switch {
            PetSendError.NotSent => main.PetText("pet.sendNotSent"),
            PetSendError.Rejected => main.PetText("pet.sendRejected"),
            PetSendError.Unconfirmed => main.PetText("pet.sendUnconfirmed"),
            _ => ""
        };
        sendStatus.Visibility = sendStatus.Text.Length == 0 ? Visibility.Collapsed : Visibility.Visible;
        hint.Visibility = text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        draft.IsEnabled = composer is { Sending: false } && pets.Identity != null;
        sendChat.IsEnabled = draft.IsEnabled && !string.IsNullOrWhiteSpace(draft.Text);
        sendChat.Content = composer?.Sending == true ? "…" : "↑";
        sendChat.Foreground = Brushes.White;
        if (sendChat.Parent is Border send) send.Opacity = sendChat.IsEnabled ? 1 : 0.4;
    }

    private async void SubmitChat()
    {
        if (pets.Identity is not { } expected || !sendChat.IsEnabled || composer != pets.Chat) return;
        var chat = composer;
        if (await pets.SendChat(expected) && chat == composer && input.IsVisible && panel.IsOpen && !panel.StaysOpen)
            draft.Focus();
    }

    private readonly Popup bubble = new() {
        StaysOpen = true, AllowsTransparency = true
    };
    private readonly DispatcherTimer timeout = new() { Interval = TimeSpan.FromSeconds(12) };
    private readonly OrderedDictionary<string, (JsonElement Item, string? Preview)> reminders = new();
    private readonly TextBlock bubbleText = PanelText("", 13, FontWeights.Normal);
    private readonly Border bubbleStack = new() {
        Background = Brushes.White, CornerRadius = new CornerRadius(24), IsHitTestVisible = false,
        BorderBrush = PanelLine, BorderThickness = new Thickness(1), Margin = new Thickness(21, 14, 21, 2)
    };
    private readonly TextBlock bubbleIcon = PanelText("", 11, FontWeights.Bold, Brushes.White);
    private readonly Border bubbleBadge = new() { Width = 16, Height = 16, CornerRadius = new CornerRadius(8) };
    private readonly TextBlock workTitle = PanelText("", 13, FontWeights.SemiBold);
    private readonly TextBlock workStatus = PanelText("", 13, FontWeights.Normal, PanelMuted);
    private readonly Button closeBubble = PanelButton("×", 28, 32);

    private void SetupBubble(Grid anchor)
    {
        bubble.PlacementTarget = anchor;
        bubble.Placement = PlacementMode.Custom;
        bubble.CustomPopupPlacementCallback = (size, target, _) => {
            var x = (target.Width - size.Width) / 2;
            return [
                new CustomPopupPlacement(new Point(x, -size.Height - 6), PopupPrimaryAxis.Horizontal),
                new CustomPopupPlacement(new Point(x, target.Height + 6), PopupPrimaryAxis.Horizontal)
            ];
        };
        bubbleIcon.HorizontalAlignment = HorizontalAlignment.Center;
        bubbleBadge.Child = bubbleIcon;
        bubbleBadge.Margin = new Thickness(0, 1, 6, 0);
        bubbleBadge.VerticalAlignment = VerticalAlignment.Top;
        bubbleText.LineHeight = 18;
        bubbleText.LineStackingStrategy = LineStackingStrategy.BlockLineHeight;
        bubbleText.MaxHeight = 36;
        bubbleText.TextTrimming = TextTrimming.CharacterEllipsis;
        workTitle.TextWrapping = TextWrapping.NoWrap;
        workTitle.TextTrimming = TextTrimming.CharacterEllipsis;
        var lines = new StackPanel { Children = { workTitle, workStatus, bubbleText } };
        var message = PanelButton(new DockPanel { Width = 274, Children = { bubbleBadge, lines } }, 280, 44);
        message.Click += (_, _) => {
            if (reminders.Count == 0) ShowMessages();
            else if (reminders.Count == 1 && pets.Identity is { } identity) {
                var item = reminders.First().Value.Item;
                DismissBubble();
                OpenMainWindow(PetPage.MainChat, item, identity);
            } else if (reminders.Count > 1) ShowMessages(reminders.Keys.ToHashSet(StringComparer.Ordinal));
        };
        closeBubble.Click += (_, _) => DismissBubble();
        var card = new Border {
            Width = 330, Background = Brushes.White, BorderBrush = PanelLine, BorderThickness = new Thickness(1),
            CornerRadius = new CornerRadius(28), Padding = new Thickness(12, 5, 8, 5), Margin = new Thickness(8),
            Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { message, closeBubble } },
            Effect = new System.Windows.Media.Effects.DropShadowEffect { BlurRadius = 12, ShadowDepth = 2, Opacity = 0.16 }
        };
        bubble.Child = new Grid { Children = { bubbleStack, card } };
        card.MouseEnter += (_, _) => timeout.Stop();
        card.MouseLeave += (_, _) => { if (bubble.IsOpen && reminders.Count > 0) timeout.Start(); };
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
        bubbleText.Inlines.Clear();
    }

    internal bool ShowBubble(JsonElement item, string identity, string? preview)
    {
        if (!IsVisible || panel.IsOpen || main.IsMainForeground || pets.IsMuted || pets.Identity != identity ||
            pets.IsResultRead(item) || !PetBubble.CanDisplay(item)) return false;
        reminders[item.GetProperty("key").GetString()!] = (item, preview);
        PresentBubble();
        return true;
    }

    private void PresentBubble()
    {
        RenderBubble();
        bubble.IsOpen = true;
        timeout.Stop();
        if (!bubble.Child.IsMouseOver) timeout.Start();
    }

    private void RefreshWorkBubble()
    {
        if (reminders.Count > 0) return;
        if (snapshot is not { } current || pets.IsMuted || current.GetProperty("activeWork").GetArrayLength() == 0) {
            DismissBubble();
            return;
        }
        var work = current.GetProperty("activeWork").EnumerateArray().Last();
        workTitle.Text = pets.PreviewReplies && work.TryGetProperty("goalId", out _)
            ? work.GetProperty("title").GetString() : appearance?.Name(main.PetLanguage) ?? main.PetText("pet.title");
        workStatus.Text = main.PetText("pet.work");
        workTitle.Visibility = workStatus.Visibility = Visibility.Visible;
        bubbleText.Visibility = bubbleBadge.Visibility = bubbleStack.Visibility = closeBubble.Visibility = Visibility.Collapsed;
        bubble.IsOpen = true;
    }

    private void RenderBubble()
    {
        workTitle.Visibility = workStatus.Visibility = Visibility.Collapsed;
        bubbleText.Visibility = bubbleBadge.Visibility = closeBubble.Visibility = Visibility.Visible;
        var (item, preview) = PetBubble.Lead(reminders.Values);
        var action = item.GetProperty("requiresAction").GetBoolean();
        var copy = PetBubble.ReplyDetails(item, pets.PreviewReplies, preview,
            InstalledRuntime.AttentionCopy(item, main.PetLanguage).Title);
        bubbleStack.Visibility = reminders.Count > 1 ? Visibility.Visible : Visibility.Collapsed;
        var title = reminders.Count > 1 ? string.Format(main.PetText("pet.newMessages"), reminders.Count) :
            copy.Title.Length > 0 || copy.Summary.Length > 0 ? copy.Title : main.PetText(action ? "pet.action" : "pet.newReply");
        var summary = copy.Summary.Length > 0 ? copy.Summary : main.PetText(reminders.Count > 1 ? "pet.viewMessages" : "pet.openConversation");
        bubbleBadge.Background = action ? Brushes.DarkOrange : Brushes.MediumSeaGreen;
        bubbleIcon.Text = action ? "!" : "✓";
        bubbleText.Inlines.Clear();
        if (title.Length == 0) {
            bubbleText.Inlines.Add(new Run(summary));
        } else {
            bubbleText.Inlines.Add(new Run(title) { FontWeight = FontWeights.SemiBold });
            bubbleText.Inlines.Add(new Run("\n" + summary) { Foreground = PanelMuted });
        }
        AutomationProperties.SetName(closeBubble, main.PetText("pet.closeBubble"));
    }

    private PetBubble.History bubbleHistory = new();

    private void UpdateBubble(JsonElement? next, bool notify)
    {
        if (next == null) {
            bubbleHistory = new();
            DismissBubble();
            return;
        }
        var fresh = bubbleHistory.Receive(next.Value, notify);
        if (panel.IsOpen && input.IsVisible && IsVisible && !pets.IsMuted && pets.Identity != null) {
            PetBubble.UpdateReminders(reminders, next.Value, [], pets.IsResultRead);
            if (main.IsMainForeground && reminders.Count > 0) DismissBubble();
            if (reminders.Count > 0) RenderBubble();
            else {
                timeout.Stop();
                RefreshWorkBubble();
            }
            return;
        }
        if (!IsVisible || main.IsMainForeground || panel.IsOpen || pets.IsMuted || pets.Identity == null) {
            DismissBubble();
            return;
        }
        var added = PetBubble.UpdateReminders(reminders, next.Value, fresh, pets.IsResultRead);
        if (reminders.Count == 0) DismissBubble();
        else if (added) PresentBubble();
        else RenderBubble();
    }
}
