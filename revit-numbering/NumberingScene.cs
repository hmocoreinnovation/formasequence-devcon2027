#nullable enable
using System;
using System.Collections.Generic;
using System.Linq;
using Autodesk.Revit.DB;
using CoreTiltup.Numbering.Core;
using CoreTiltup.Progress.Core;

namespace CoreTiltup.Numbering
{
    /// <summary>The active view's plane: Revit points become 2D view coordinates (feet).</summary>
    public readonly struct ViewPlane
    {
        readonly XYZ _origin, _right, _up;
        public ViewPlane(View view) { _origin = view.Origin; _right = view.RightDirection; _up = view.UpDirection; }
        public Vec2 Project(XYZ p) { var d = p - _origin; return new Vec2(d.DotProduct(_right), d.DotProduct(_up)); }
        public XYZ Unproject(Vec2 p) => _origin + _right * p.X + _up * p.Y;
    }

    /// <summary>Everything the tool reads from or writes to Revit. Geometry decisions live in <see cref="LineNumbering"/>.</summary>
    public static class NumberingScene
    {
        // Doors and windows may expose their Mark as DOOR_NUMBER; both are the instance "Mark".
        static readonly ElementId[] MarkParameterIds = { new(BuiltInParameter.ALL_MODEL_MARK), new(BuiltInParameter.DOOR_NUMBER) };

        /// <summary>Model categories (not Lines) that have numberable elements in the view, by name.</summary>
        public static IReadOnlyList<ViewCategory> Categories(Document doc, View view)
        {
            var accepts = new Dictionary<long, bool>();
            return Candidates(doc, view)
                .Where(e => AcceptsMark(doc, e.Category, accepts))
                .GroupBy(e => e.Category.Id.Value)
                .Select(g => new ViewCategory(g.Key, g.First().Category.Name, g.Count()))
                .OrderBy(c => c.Name, StringComparer.CurrentCultureIgnoreCase)
                .ToList();
        }

        /// <summary>Numberable model categories with elements anywhere in the model (for the SIM Automation 3D views), by name.</summary>
        public static List<Category> ModelCategories(Document doc)
        {
            var accepts = new Dictionary<long, bool>();
            return new FilteredElementCollector(doc).WhereElementIsNotElementType().Where(IsCandidate)
                .Where(e => AcceptsMark(doc, e.Category, accepts))
                .GroupBy(e => e.Category.Id.Value).Select(g => g.First().Category)
                .OrderBy(c => c.Name, StringComparer.CurrentCultureIgnoreCase)
                .ToList();
        }

        /// <summary>The clicked points as a path in the view plane, or null when it has no length in this view.</summary>
        public static PathPolyline? Path(View view, IReadOnlyList<XYZ> points)
        {
            var plane = new ViewPlane(view);
            try { return new PathPolyline(points.Select(plane.Project)); }
            catch (ArgumentException) { return null; } // Clicks stacked along the view direction.
        }

        /// <summary>Shapes of the view's elements in the checked categories that the path can reach.</summary>
        public static List<ElementShape> Shapes(Document doc, View view, ISet<long> categoryIds, PathPolyline path)
        {
            var plane = new ViewPlane(view);
            var options = new Options { View = view, ComputeReferences = false, IncludeNonVisibleObjects = false };
            var shapes = new List<ElementShape>();
            foreach (var e in Candidates(doc, view).Where(e => categoryIds.Contains(e.Category.Id.Value) && MarkParameter(e) != null))
            {
                var box = e.get_BoundingBox(view) ?? e.get_BoundingBox(null);
                if (box == null) continue;
                var corners = Corners(box).Select(plane.Project).ToList();
                var min = new Vec2(corners.Min(p => p.X), corners.Min(p => p.Y));
                var max = new Vec2(corners.Max(p => p.X), corners.Max(p => p.Y));
                if (!LineNumbering.MayTouch(path, min, max)) continue;

                var edges = new List<Segment2>();
                CollectEdges(e.get_Geometry(options), plane, edges);
                if (edges.Count == 0)
                {
                    // No visible edges (e.g. only invisible geometry): use the outline of its box in the view.
                    var hull = ConvexHull.Of(corners);
                    for (int i = 0; i < hull.Count; i++) edges.Add(new Segment2(hull[i], hull[(i + 1) % hull.Count]));
                }
                shapes.Add(new ElementShape(e.Id.Value, e.Category.Name, edges));
            }
            return shapes;
        }

        /// <summary>Badge position for an element: the centre of its box in the view.</summary>
        public static XYZ? Centre(Document doc, View view, long id)
        {
            var e = doc.GetElement(new ElementId(id));
            var box = e?.get_BoundingBox(view) ?? e?.get_BoundingBox(null);
            return box == null ? null : (box.Min + box.Max) / 2;
        }

        /// <summary>
        /// Writes every Mark in one transaction; read-only or failing elements are reported, the rest still apply.
        /// Cancel (checked between elements) rolls everything back and throws <see cref="ProgressCancelledException"/>.
        /// </summary>
        public static List<MarkWrite> WriteMarks(Document doc, IReadOnlyList<NumberedElement> numbered, IOperationProgress? progress = null)
        {
            var results = new List<MarkWrite>();
            using var t = new Transaction(doc, "Number by Line");
            t.Start();
            progress?.Plan(new PhaseEstimate("numbering.save", numbered.Count));
            progress?.Begin(new ProgressStage("Writing Marks", Total: numbered.Count, EstimateKey: "numbering.write", EstimateUnits: numbered.Count));
            foreach (var n in numbered)
            {
                if (progress?.CancelRequested == true) { t.RollBack(); throw new ProgressCancelledException(); }
                var e = doc.GetElement(new ElementId(n.Id));
                var p = e == null ? null : MarkParameter(e);
                string? error = p == null ? "No Mark parameter" : p.IsReadOnly ? "Mark is read-only" : null;
                if (error == null)
                {
                    try { if (!p!.Set(n.Mark)) error = "Revit refused the value"; }
                    catch (Exception ex) { error = ex.Message; }
                }
                results.Add(new MarkWrite(n.Id, n.Category, n.Mark, error));
                progress?.Report(results.Count);
            }
            progress?.Finish();
            if (!results.Any(r => r.Error == null)) { t.RollBack(); return results; }
            // Last chance to stop: once Revit starts saving, it cannot be interrupted.
            if (progress?.CancelRequested == true) { t.RollBack(); throw new ProgressCancelledException(); }
            int written = results.Count(r => r.Error == null);
            // Revit reports nothing while it commits; past saves of similar size give the estimate.
            progress?.Begin(new ProgressStage("Saving in Revit", CanCancel: false, EstimateKey: "numbering.save", EstimateUnits: written));
            if (t.Commit() != TransactionStatus.Committed)
                return results.Select(r => r.Error == null ? r with { Error = "Revit rolled the change back" } : r).ToList();
            progress?.Finish();
            return results;
        }

        public static string Name(Document doc, long id) => doc.GetElement(new ElementId(id)) is Element e
            ? $"{e.Category?.Name} · {e.Name} · {id}" : $"Element {id}";

        // Top-level model elements of the view. Nested shared components stay with their parent (as in Datasmith Purge).
        static IEnumerable<Element> Candidates(Document doc, View view) =>
            new FilteredElementCollector(doc, view.Id).WhereElementIsNotElementType().Where(IsCandidate);

        static bool IsCandidate(Element e) =>
            e.Category is Category c && c.CategoryType == CategoryType.Model && !IsLines(c) && !e.ViewSpecific
            && e is not CurveElement && (e as FamilyInstance)?.SuperComponent == null;

        /// <summary>Selection mode: can this element be numbered with the current category checks?</summary>
        public static bool IsSelectable(Element e, ISet<long> categoryIds) =>
            IsCandidate(e) && categoryIds.Contains(e.Category.Id.Value) && MarkParameter(e) != null;

        /// <summary>Selection mode: the selected elements as centres and on-screen heights in the view plane.</summary>
        public static List<PlacedElement> Placed(Document doc, View view, IEnumerable<ElementId> ids, ISet<long> categoryIds)
        {
            var plane = new ViewPlane(view);
            var placed = new List<PlacedElement>();
            foreach (var id in ids)
            {
                if (doc.GetElement(id) is not Element e || !IsSelectable(e, categoryIds)) continue;
                var box = e.get_BoundingBox(view) ?? e.get_BoundingBox(null);
                if (box == null) continue;
                var corners = Corners(box).Select(plane.Project).ToList();
                double minY = corners.Min(p => p.Y), maxY = corners.Max(p => p.Y);
                var centre = new Vec2((corners.Min(p => p.X) + corners.Max(p => p.X)) / 2, (minY + maxY) / 2);
                placed.Add(new PlacedElement(e.Id.Value, e.Category.Name, centre, maxY - minY));
            }
            return placed;
        }

        static bool IsLines(Category c) =>
            c.BuiltInCategory == BuiltInCategory.OST_Lines || c.Parent?.BuiltInCategory == BuiltInCategory.OST_Lines;

        static bool AcceptsMark(Document doc, Category c, Dictionary<long, bool> cache)
        {
            if (cache.TryGetValue(c.Id.Value, out bool ok)) return ok;
            try { ok = ParameterFilterUtilities.GetFilterableParametersInCommon(doc, new List<ElementId> { c.Id }).Any(id => MarkParameterIds.Contains(id)); }
            catch (Autodesk.Revit.Exceptions.ArgumentException) { ok = false; }
            return cache[c.Id.Value] = ok;
        }

        static Parameter? MarkParameter(Element e) =>
            e.get_Parameter(BuiltInParameter.ALL_MODEL_MARK) ?? e.get_Parameter(BuiltInParameter.DOOR_NUMBER);

        static IEnumerable<XYZ> Corners(BoundingBoxXYZ box)
        {
            var t = box.Transform;
            foreach (var x in new[] { box.Min.X, box.Max.X })
                foreach (var y in new[] { box.Min.Y, box.Max.Y })
                    foreach (var z in new[] { box.Min.Z, box.Max.Z })
                        yield return t.OfPoint(new XYZ(x, y, z));
        }

        static void CollectEdges(GeometryElement? geometry, ViewPlane plane, List<Segment2> edges)
        {
            if (geometry == null) return;
            foreach (var obj in geometry)
            {
                if (obj.Visibility != Visibility.Visible) continue;
                switch (obj)
                {
                    case GeometryInstance gi: CollectEdges(gi.GetInstanceGeometry(), plane, edges); break;
                    case Solid s when s.Edges.Size > 0:
                        foreach (Edge edge in s.Edges) AddPolyline(edge.Tessellate(), plane, edges);
                        break;
                    case Curve c: AddPolyline(c.Tessellate(), plane, edges); break;
                    case PolyLine pl: AddPolyline(pl.GetCoordinates(), plane, edges); break;
                    case Mesh m:
                        for (int i = 0; i < m.NumTriangles; i++)
                        {
                            var tri = m.get_Triangle(i);
                            AddPolyline(new[] { tri.get_Vertex(0), tri.get_Vertex(1), tri.get_Vertex(2), tri.get_Vertex(0) }, plane, edges);
                        }
                        break;
                }
            }
        }

        static void AddPolyline(IList<XYZ> points, ViewPlane plane, List<Segment2> edges)
        {
            for (int i = 0; i < points.Count - 1; i++)
            {
                Vec2 a = plane.Project(points[i]), b = plane.Project(points[i + 1]);
                if (a.DistanceTo(b) > 1e-9) edges.Add(new Segment2(a, b));
            }
        }
    }
}
