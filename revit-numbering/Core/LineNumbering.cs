#nullable enable
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;

namespace CoreTiltup.Numbering.Core
{
    public static class MarkFormat
    {
        /// <summary>Three-digit Mark: 1 → "001", 1000 → "1000". No prefix: Datasmith Purge adds the category code.</summary>
        public static string Format(int number)
        {
            if (number < 1) throw new ArgumentOutOfRangeException(nameof(number), "Numbers start at 1.");
            return number.ToString("000", CultureInfo.InvariantCulture);
        }
    }

    /// <summary>An element the line touches, with its future Mark.</summary>
    public sealed record NumberedElement(long Id, string Category, int Number, double Distance)
    {
        public string Mark => MarkFormat.Format(Number);
    }

    /// <summary>A category row of the window: a model category with elements in the active view that accept the instance Mark.</summary>
    public sealed record ViewCategory(long Id, string Name, int Count);

    /// <summary>A written Mark, or why it failed, for the result list.</summary>
    public sealed record MarkWrite(long Id, string Category, string Mark, string? Error);

    /// <summary>One generated SIM Automation 3D view: its name, whether it was new, or why it failed.</summary>
    public sealed record SimViewResult(string Category, string ViewName, bool Created, string? Error);

    /// <summary>A SIM Automation 3D view for the "Go to view" list.</summary>
    public sealed record SimViewItem(long Id, string Name)
    {
        /// <summary>Text of the searchable dropdown rows.</summary>
        public string DisplayName => Name;
    }

    public static class SimAutomation
    {
        /// <summary>3D view type (and Project Browser group) of the generated category views.</summary>
        public const string ViewTypeName = "SIM Automation";
    }

    public static class LineNumbering
    {
        const double Eps = 1e-9;

        /// <summary>The view shows at most this many preview numbers; the window still counts them all.</summary>
        public const int MaxPreviewBadges = 600;

        /// <summary>
        /// Numbers every element the path touches, each category on its own from <paramref name="start"/>,
        /// in the order the path first touches them. Untouched elements are left out.
        /// </summary>
        public static IReadOnlyList<NumberedElement> Assign(PathPolyline path, IEnumerable<ElementShape> shapes, int start)
        {
            if (start < 1) throw new ArgumentOutOfRangeException(nameof(start), "Numbers start at 1.");
            var touched = new List<(ElementShape Shape, double Distance)>();
            foreach (var shape in shapes)
                if (FirstTouch(path, shape) is double d) touched.Add((shape, d));

            return touched
                .GroupBy(t => t.Shape.Category, StringComparer.Ordinal)
                .OrderBy(g => g.Key, StringComparer.OrdinalIgnoreCase)
                .SelectMany(g => g.OrderBy(t => t.Distance).ThenBy(t => t.Shape.Id)
                    .Select((t, i) => new NumberedElement(t.Shape.Id, t.Shape.Category, start + i, t.Distance)))
                .ToList();
        }

        /// <summary>Cheap pre-check before reading an element's geometry: can the path reach this box at all?</summary>
        public static bool MayTouch(PathPolyline path, Vec2 min, Vec2 max)
        {
            if (path.Points[0].X >= min.X && path.Points[0].X <= max.X && path.Points[0].Y >= min.Y && path.Points[0].Y <= max.Y) return true;
            var corners = new[] { min, new Vec2(max.X, min.Y), max, new Vec2(min.X, max.Y) };
            for (int i = 0; i < path.Points.Count - 1; i++)
            {
                Vec2 a = path.Points[i], b = path.Points[i + 1];
                if (Math.Max(a.X, b.X) < min.X || Math.Min(a.X, b.X) > max.X || Math.Max(a.Y, b.Y) < min.Y || Math.Min(a.Y, b.Y) > max.Y) continue;
                if (a.X >= min.X && a.X <= max.X && a.Y >= min.Y && a.Y <= max.Y) return true;
                for (int k = 0; k < 4; k++)
                    if (Intersect(a, b, corners[k], corners[(k + 1) % 4]) != null) return true;
            }
            return false;
        }

        /// <summary>Distance along the path where it first touches the element, or null when it never does.</summary>
        public static double? FirstTouch(PathPolyline path, ElementShape shape)
        {
            if (shape.Edges.Count == 0) return null;
            var points = shape.Edges.SelectMany(e => new[] { e.A, e.B }).ToList();

            double minX = points.Min(p => p.X), maxX = points.Max(p => p.X), minY = points.Min(p => p.Y), maxY = points.Max(p => p.Y);
            for (int i = 0; i < path.Points.Count - 1; i++)
            {
                Vec2 a = path.Points[i], b = path.Points[i + 1];
                // Skip path segments whose box misses the element's box.
                if (Math.Max(a.X, b.X) < minX - Eps || Math.Min(a.X, b.X) > maxX + Eps || Math.Max(a.Y, b.Y) < minY - Eps || Math.Min(a.Y, b.Y) > maxY + Eps) continue;
                double best = double.PositiveInfinity;
                foreach (var edge in shape.Edges)
                    if (Intersect(a, b, edge.A, edge.B) is double t && t < best) best = t;
                // Segments are visited in path order, so the first hit is the earliest one.
                if (!double.IsPositiveInfinity(best)) return path.Cumulative[i] + best * a.DistanceTo(b);
            }
            // A line drawn entirely inside an element (e.g. across a floor) never crosses its edges; it still touches it.
            // Checked only after crossings so concave shapes (L walls, curved walls) are not hit through their hull.
            return Inside(shape.Edges, path.Points[0]) ? 0 : null;
        }

        /// <summary>
        /// Even-odd test against the element outline. Projected solids repeat edges (a wall's top and bottom outlines
        /// coincide in plan), so identical edges are counted once.
        /// </summary>
        static bool Inside(IReadOnlyList<Segment2> edges, Vec2 p)
        {
            static (long, long) Key(Vec2 v) => ((long)Math.Round(v.X * 1e6), (long)Math.Round(v.Y * 1e6));
            var seen = new HashSet<((long, long), (long, long))>();
            bool inside = false;
            foreach (var e in edges)
            {
                var ka = Key(e.A); var kb = Key(e.B);
                if (ka == kb || !seen.Add(ka.CompareTo(kb) < 0 ? (ka, kb) : (kb, ka))) continue;
                if ((e.A.Y > p.Y) != (e.B.Y > p.Y) && p.X < e.A.X + (p.Y - e.A.Y) * (e.B.X - e.A.X) / (e.B.Y - e.A.Y)) inside = !inside;
            }
            return inside;
        }

        /// <summary>Smallest parameter t in [0,1] along a→b where it meets c→d (crossing, touching or overlapping).</summary>
        static double? Intersect(Vec2 a, Vec2 b, Vec2 c, Vec2 d)
        {
            Vec2 r = b - a, s = d - c, ac = c - a;
            double denom = r.Cross(s), rr = r.Dot(r);
            if (Math.Abs(denom) > Eps * Math.Max(1, Math.Sqrt(rr * s.Dot(s))))
            {
                double t = ac.Cross(s) / denom, u = ac.Cross(r) / denom;
                const double slack = 1e-7;
                return t >= -slack && t <= 1 + slack && u >= -slack && u <= 1 + slack ? Math.Clamp(t, 0, 1) : null;
            }
            // Parallel: only collinear overlaps count.
            if (Math.Abs(ac.Cross(r)) > 1e-7 * Math.Max(1, Math.Sqrt(rr))) return null;
            if (rr < Eps) return null;
            double t0 = ac.Dot(r) / rr, t1 = (d - a).Dot(r) / rr;
            double lo = Math.Min(t0, t1), hi = Math.Max(t0, t1);
            if (hi < 0 || lo > 1) return null;
            return Math.Max(lo, 0);
        }
    }
}
