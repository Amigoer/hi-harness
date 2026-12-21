using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Threading;
using HH.Desktop.Windows;

internal static class Program
{
    private static void Check(bool ok)
    {
        if (!ok) throw new Exception("Unexpected sibling popup click");
    }

    [STAThread]
    private static void Main()
    {
        var target = new Window { ShowActivated = false, ShowInTaskbar = false, Width = 160, Height = 120 };
        var message = new Button { Content = "Open", Width = 96, Height = 40 };
        var close = new Button { Content = "Close", Width = 52, Height = 40 };
        int opened = 0, closed = 0;
        message.Click += (_, _) => opened++;
        close.Click += (_, _) => closed++;
        var popup = new Popup {
            PlacementTarget = target, StaysOpen = true,
            Child = new StackPanel { Orientation = Orientation.Horizontal, Children = { message, close } }
        };
        var editor = new Popup {
            PlacementTarget = target, Placement = PlacementMode.Top, StaysOpen = false,
            Child = new TextBox { Width = 148, Height = 40 }
        };
        try {
            target.Show();
            popup.IsOpen = true;
            editor.IsOpen = true;
            target.Dispatcher.Invoke(() => { }, DispatcherPriority.ApplicationIdle);
            var press = new PetPopupPress();
            var openPoint = message.PointToScreen(new Point(12, 12));
            var closePoint = close.PointToScreen(new Point(12, 12));
            bool Down(Point point) => press.Handle(point, false, message, close);
            bool Up(Point point) => press.Handle(point, true, message, close);
            Check(press.PauseTimeout(popup.Child, openPoint));
            Check(Down(openPoint) && Up(openPoint) && opened == 1);
            Check(Down(closePoint) && Up(closePoint) && closed == 1);
            Check(Down(openPoint) && Up(closePoint));
            var outside = openPoint - new Vector(80, 80);
            Check(!Down(outside) && !Up(openPoint));
            Check(!press.PauseTimeout(popup.Child, outside));
            Check(Down(openPoint) && press.PauseTimeout(popup.Child, outside) && Up(outside));
            Check(!press.PauseTimeout(popup.Child, outside));
            Check(Down(openPoint));
            press.Cancel();
            Check(!Up(openPoint));
            close.Visibility = Visibility.Collapsed;
            Check(!Down(closePoint));
            Check(opened == 1 && closed == 1 && editor.IsOpen);
        } finally {
            editor.IsOpen = false;
            popup.IsOpen = false;
            target.Close();
        }
    }
}
