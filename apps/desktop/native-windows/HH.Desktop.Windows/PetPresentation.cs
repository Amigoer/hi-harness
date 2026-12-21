using System;
using System.Drawing;

namespace HH.Desktop.Windows;

internal enum PetSurface { Closed, Composer, Inbox, Stack, Usage }

internal static class PetPresentation
{
    // Only the unfiltered inbox already shows every incoming item.
    internal static bool Reading(this PetSurface surface) => surface == PetSurface.Inbox;

    internal static bool ShowWork(this PetSurface surface, bool hasWork) =>
        surface == PetSurface.Composer && hasWork;

    // All inputs are device pixels. Choose a fully visible rectangle before
    // WPF can slide an offscreen candidate back onto its sibling popup.
    internal static Rectangle Place(Rectangle screen, Rectangle pet, Size size, bool below,
        Rectangle? sibling = null)
    {
        var occupied = sibling is { } other ? Rectangle.Union(pet, other) : pet;
        var gap = 6;
        int ClampX(int x) => Math.Clamp(x, screen.Left, Math.Max(screen.Left, screen.Right - size.Width));
        int ClampY(int y) => Math.Clamp(y, screen.Top, Math.Max(screen.Top, screen.Bottom - size.Height));
        int x = ClampX(pet.Left + (pet.Width - size.Width) / 2);
        int y = ClampY(pet.Top + (pet.Height - size.Height) / 2);
        int aboveY = occupied.Top - size.Height - gap, belowY = occupied.Bottom + gap;
        if (below && belowY + size.Height <= screen.Bottom) return new(new(x, belowY), size);
        if (aboveY >= screen.Top) return new(new(x, aboveY), size);
        if (belowY + size.Height <= screen.Bottom) return new(new(x, belowY), size);
        if (occupied.Right + gap + size.Width <= screen.Right) return new(new(occupied.Right + gap, y), size);
        if (occupied.Left - gap - size.Width >= screen.Left) return new(new(occupied.Left - gap - size.Width, y), size);

        // A wide sibling can leave room beside the pet, below or above the sibling.
        var best = new Rectangle(new Point(x, ClampY(below ? belowY : aboveY)), size);
        static long Overlap(Rectangle a, Rectangle b)
        {
            var hit = Rectangle.Intersect(a, b);
            return (long)hit.Width * hit.Height;
        }
        long Covered(Rectangle rect) => Overlap(rect, pet) + Overlap(rect, sibling ?? Rectangle.Empty);
        foreach (var left in new[] { screen.Left, ClampX(screen.Right - size.Width) })
            foreach (var top in new[] { y, screen.Top, ClampY(screen.Bottom - size.Height) }) {
                var corner = new Rectangle(new Point(left, top), size);
                if (Covered(corner) < Covered(best)) best = corner;
            }
        return best;
    }
}
