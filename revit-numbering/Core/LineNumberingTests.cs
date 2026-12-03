namespace Numbering.Tests;

public class LineNumberingTests
{
    static Vec2 P(double x, double y) => new(x, y);

    /// <summary>Axis-aligned square outline centred on (cx, cy).</summary>
    static ElementShape Box(long id, string category, double cx, double cy, double half = 0.5)
    {
        var a = P(cx - half, cy - half); var b = P(cx + half, cy - half);
        var c = P(cx + half, cy + half); var d = P(cx - half, cy + half);
        return new ElementShape(id, category, new[] { new Segment2(a, b), new Segment2(b, c), new Segment2(c, d), new Segment2(d, a) });
    }

    static PathPolyline Line(params Vec2[] points) => new(points);

    [Theory]
    [InlineData(1, "001")]
    [InlineData(12, "012")]
    [InlineData(999, "999")]
    [InlineData(1000, "1000")]
    public void Format_PadsToThreeDigits(int number, string expected) => Assert.Equal(expected, MarkFormat.Format(number));

    [Fact]
    public void Format_RejectsZeroAndNegative() => Assert.Throws<ArgumentOutOfRangeException>(() => MarkFormat.Format(0));

    [Fact]
    public void Path_CumulativeLength()
    {
        var path = Line(P(0, 0), P(3, 4), P(3, 10));
        Assert.Equal(11, path.Length, 9);
        Assert.Equal(new[] { 0d, 5d, 11d }, path.Cumulative);
    }

    [Fact]
    public void Path_RejectsSinglePointOrZeroLength()
    {
        Assert.Throws<ArgumentException>(() => Line(P(0, 0)));
        Assert.Throws<ArgumentException>(() => Line(P(1, 1), P(1, 1)));
    }

    [Fact]
    public void Path_DropsRepeatedPoints()
    {
        var path = Line(P(0, 0), P(0, 0), P(2, 0), P(2, 0));
        Assert.Equal(2, path.Points.Count);
    }

    [Fact]
    public void StraightLine_NumbersInCrossingOrder()
    {
        var shapes = new[] { Box(30, "Walls", 5, 0), Box(10, "Walls", 1, 0), Box(20, "Walls", 3, 0) };
        var result = LineNumbering.Assign(Line(P(-1, 0), P(7, 0)), shapes, start: 1);
        Assert.Equal(new long[] { 10, 20, 30 }, result.Select(r => r.Id));
        Assert.Equal(new[] { "001", "002", "003" }, result.Select(r => r.Mark));
    }

    [Fact]
    public void Reversed_NumbersBackwards()
    {
        var shapes = new[] { Box(10, "Walls", 1, 0), Box(20, "Walls", 3, 0), Box(30, "Walls", 5, 0) };
        var result = LineNumbering.Assign(Line(P(-1, 0), P(7, 0)).Reversed(), shapes, start: 1);
        Assert.Equal(new long[] { 30, 20, 10 }, result.Select(r => r.Id));
    }

    [Fact]
    public void EachCategory_RestartsAtStart()
    {
        var shapes = new[]
        {
            Box(1, "Walls", 1, 0), Box(2, "Columns", 2, 0), Box(3, "Walls", 3, 0), Box(4, "Columns", 4, 0), Box(5, "Walls", 5, 0),
        };
        var result = LineNumbering.Assign(Line(P(0, 0), P(6, 0)), shapes, start: 1);
        var walls = result.Where(r => r.Category == "Walls").ToList();
        var columns = result.Where(r => r.Category == "Columns").ToList();
        Assert.Equal(new long[] { 1, 3, 5 }, walls.Select(r => r.Id));
        Assert.Equal(new[] { "001", "002", "003" }, walls.Select(r => r.Mark));
        Assert.Equal(new long[] { 2, 4 }, columns.Select(r => r.Id));
        Assert.Equal(new[] { "001", "002" }, columns.Select(r => r.Mark));
    }

    [Fact]
    public void StartValue_ShiftsEveryCategory()
    {
        var shapes = new[] { Box(1, "Walls", 1, 0), Box(2, "Columns", 2, 0) };
        var result = LineNumbering.Assign(Line(P(0, 0), P(3, 0)), shapes, start: 13);
        Assert.All(result, r => Assert.Equal("013", r.Mark));
    }

    [Fact]
    public void ElementsTheLineMisses_AreLeftOut()
    {
        var shapes = new[] { Box(1, "Walls", 1, 0), Box(2, "Walls", 1, 5) };
        var result = LineNumbering.Assign(Line(P(0, 0), P(3, 0)), shapes, start: 1);
        Assert.Equal(new long[] { 1 }, result.Select(r => r.Id));
    }

    [Fact]
    public void LineStartingInsideAnElement_NumbersItFirst()
    {
        // The line starts inside the big box (id 9) and only leaves it after crossing box 1.
        var big = Box(9, "Floors", 0, 0, half: 4);
        var small = Box(1, "Floors", 6, 0);
        var result = LineNumbering.Assign(Line(P(0, 0), P(8, 0)), new[] { small, big }, start: 1);
        Assert.Equal(new long[] { 9, 1 }, result.Select(r => r.Id));
        Assert.Equal(4, result[0].Distance, 9); // where the line leaves it
    }

    [Fact]
    public void LineDrawnEntirelyInsideAnElement_TouchesIt()
    {
        var floor = Box(9, "Floors", 0, 0, half: 10);
        var result = LineNumbering.Assign(Line(P(-2, 0), P(2, 0)), new[] { floor }, start: 1);
        Assert.Equal(0, result.Single().Distance, 9);
    }

    [Fact]
    public void RepeatedOutline_LikeAWallTopAndBottomInPlan_StillCountsAsInside()
    {
        var box = Box(9, "Walls", 0, 0, half: 10);
        var doubled = new ElementShape(9, "Walls", box.Edges.Concat(box.Edges.Select(e => new Segment2(e.B, e.A))).ToArray());
        Assert.Single(LineNumbering.Assign(Line(P(-2, 0), P(2, 0)), new[] { doubled }, start: 1));
    }

    [Fact]
    public void LineInTheNotchOfAnLShape_DoesNotTouchIt()
    {
        // L outline: (0,0)-(4,0)-(4,1)-(1,1)-(1,4)-(0,4). The line sits in the notch, inside the hull but outside the shape.
        Vec2[] o = { P(0, 0), P(4, 0), P(4, 1), P(1, 1), P(1, 4), P(0, 4) };
        var edges = o.Select((p, i) => new Segment2(p, o[(i + 1) % o.Length])).ToArray();
        var result = LineNumbering.Assign(Line(P(2, 2), P(3, 3)), new[] { new ElementShape(1, "Walls", edges) }, start: 1);
        Assert.Empty(result);
    }

    [Fact]
    public void ElementCrossedTwice_UsesFirstTouch()
    {
        // U-shaped path: goes right along y=0, comes back along y=2. Box 1 sits on the return leg near x=0.
        var path = Line(P(0, 0), P(10, 0), P(10, 2), P(0, 2));
        var shapes = new[] { Box(1, "Walls", 1, 2), Box(2, "Walls", 9, 0) };
        var result = LineNumbering.Assign(path, shapes, start: 1);
        Assert.Equal(new long[] { 2, 1 }, result.Select(r => r.Id));
    }

    [Fact]
    public void Ties_BreakByElementId()
    {
        // Two coincident boxes are touched at the same distance.
        var shapes = new[] { Box(7, "Walls", 2, 0), Box(3, "Walls", 2, 0) };
        var result = LineNumbering.Assign(Line(P(0, 0), P(4, 0)), shapes, start: 1);
        Assert.Equal(new long[] { 3, 7 }, result.Select(r => r.Id));
    }

    [Fact]
    public void LineRunningAlongAnEdge_Counts()
    {
        // The path lies exactly on the bottom edge of the box (collinear overlap, no proper crossing).
        var shapes = new[] { Box(1, "Walls", 2, 0.5) };
        var result = LineNumbering.Assign(Line(P(0, 0), P(4, 0)), shapes, start: 1);
        Assert.Single(result);
        Assert.Equal(1.5, result[0].Distance, 9);
    }

    [Fact]
    public void LineOnlyElements_CountWhenCrossed()
    {
        // A pipe seen as a single centre line in plan.
        var pipe = new ElementShape(4, "Pipes", new[] { new Segment2(P(2, -3), P(2, 3)) });
        var result = LineNumbering.Assign(Line(P(0, 0), P(4, 0)), new[] { pipe }, start: 1);
        Assert.Equal(2, result.Single().Distance, 9);
    }

    [Fact]
    public void ElementWithoutEdges_IsIgnored()
    {
        var empty = new ElementShape(4, "Walls", Array.Empty<Segment2>());
        Assert.Empty(LineNumbering.Assign(Line(P(0, 0), P(4, 0)), new[] { empty }, start: 1));
    }

    [Fact]
    public void Curve_IsFollowedNotItsChord()
    {
        // Path is an arc-like polyline over the top; box 1 sits on the chord only, box 2 on the path.
        var path = Line(P(0, 0), P(0, 4), P(4, 4), P(4, 0));
        var shapes = new[] { Box(1, "Walls", 2, 0, half: 0.4), Box(2, "Walls", 2, 4) };
        var result = LineNumbering.Assign(path, shapes, start: 1);
        Assert.Equal(new long[] { 2 }, result.Select(r => r.Id));
        Assert.Equal(5.5, result[0].Distance, 9);
    }
}

public class MayTouchTests
{
    static Vec2 P(double x, double y) => new(x, y);
    static readonly PathPolyline Path = new(new[] { P(0, 0), P(10, 0) });

    [Theory]
    [InlineData(4, -1, 6, 1, true)]    // crossed
    [InlineData(4, 1, 6, 3, false)]    // above the line
    [InlineData(-1, -1, 1, 1, true)]   // contains the start
    [InlineData(2, 0, 3, 2, true)]     // touches with its bottom edge
    [InlineData(11, -1, 12, 1, false)] // past the end
    public void Box(double x0, double y0, double x1, double y1, bool expected) =>
        Assert.Equal(expected, LineNumbering.MayTouch(Path, P(x0, y0), P(x1, y1)));
}

public class PathChainTests
{
    static Vec2 P(double x, double y) => new(x, y);

    [Fact]
    public void SingleCurve_KeepsItsDirection()
    {
        var chain = PathChain.Chain(new[] { new[] { P(0, 0), P(1, 0), P(2, 0) } });
        Assert.Equal(new[] { P(0, 0), P(1, 0), P(2, 0) }, chain);
    }

    [Fact]
    public void SecondCurve_IsFlippedToContinueTheFirst()
    {
        var chain = PathChain.Chain(new[] { new[] { P(0, 0), P(2, 0) }, new[] { P(2, 5), P(2, 0) } });
        Assert.Equal(new[] { P(0, 0), P(2, 0), P(2, 5) }, chain);
    }

    [Fact]
    public void FirstCurve_IsFlippedWhenItsStartTouchesTheSecond()
    {
        // Picked the first segment "backwards": its start meets the second curve.
        var chain = PathChain.Chain(new[] { new[] { P(2, 0), P(0, 0) }, new[] { P(2, 0), P(2, 5) } });
        Assert.Equal(new[] { P(0, 0), P(2, 0), P(2, 5) }, chain);
    }

    [Fact]
    public void Gap_IsBridgedStraight()
    {
        var chain = PathChain.Chain(new[] { new[] { P(0, 0), P(1, 0) }, new[] { P(3, 0), P(4, 0) } });
        Assert.Equal(new[] { P(0, 0), P(1, 0), P(3, 0), P(4, 0) }, chain);
    }

    [Fact]
    public void Empty_Throws() => Assert.Throws<ArgumentException>(() => PathChain.Chain(Array.Empty<Vec2[]>()));
}

public class ConvexHullTests
{
    static Vec2 P(double x, double y) => new(x, y);

    [Fact]
    public void Hull_OfSquareWithInnerPoint_IsTheSquare()
    {
        var hull = ConvexHull.Of(new[] { P(0, 0), P(2, 0), P(1, 1), P(2, 2), P(0, 2) });
        Assert.Equal(4, hull.Count);
        Assert.True(ConvexHull.Contains(hull, P(1, 1)));
        Assert.False(ConvexHull.Contains(hull, P(3, 1)));
    }

    [Fact]
    public void Contains_IsFalseForDegenerateHull()
    {
        var hull = ConvexHull.Of(new[] { P(0, 0), P(2, 0) });
        Assert.False(ConvexHull.Contains(hull, P(1, 0)));
    }
}
