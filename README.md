<a id="readme-top"></a>
<div align="center">

<a href="https://formasequence-devcon2027.pages.dev"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/media/banner.jpg"><img src="docs/media/banner.webp" alt="Build Your Construction Sequence in Revit. Play It Back with APS." width="100%"></picture></a>

**Imagine your project leads could press play and watch an entire warehouse go up in the correct construction sequence in Revit.**

<a href="https://formasequence-devcon2027.pages.dev"><img src="docs/media/readme/btn-site.png" alt="Open the landing page" height="44"></a>&nbsp;&nbsp;<a href="https://formasequence-devcon2027.pages.dev/#film"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/readme/btn-film-dark.png"><img src="docs/media/readme/btn-film-light.png" alt="Watch the class film" height="44"></picture></a>

[How it works](#how-it-works) · [Key code](#what-the-class-teaches) · [Design decisions](#design-decisions) · [Repository](#repository) · [References](#references)

</div>

<table align="center"><tr>
<td align="center" width="20%"><h3>3</h3><sub>LEARNING&nbsp;OBJECTIVES</sub></td>
<td align="center" width="20%"><h3>2</h3><sub>PROVEN&nbsp;IN&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>14</h3><sub>SOURCE&nbsp;FILES</sub></td>
<td align="center" width="20%"><h3>2,503</h3><sub>LINES&nbsp;OF&nbsp;CODE</sub></td>
<td align="center" width="20%"><h3>3</h3><sub>APS&nbsp;SERVICES</sub></td>
</tr></table>

## Overview

We’ll show how our numbering tool writes the planned order into Revit, then how the APS Viewer SDK brings both published models together. Three.js renders the same sequence as a realistic 3D view you can pause, reverse and inspect. Today, the viewer places unmarked elements by construction stage, elevation and bay. Our next step is to use AI to predict where those elements belong in the build, learning from the marked ones.

- **Speaker:** Luis Eduardo Cortés González, Hermosillo
- **Event:** Autodesk DevCon 2027, class proposal
- **Stack:** Revit add-in in C#; sequence viewer in Node.js and browser JavaScript with Three.js; Node tests

## Demo

<a href="https://formasequence-devcon2027.pages.dev/#film"><picture><source media="(prefers-reduced-motion: reduce)" srcset="docs/media/poster.jpg"><img src="docs/media/readme/mark-playback.webp" alt="Class film preview" width="100%"></picture></a>

<sub>Recorded with the class’s sequence viewer and its own controls: the build in Mark order in APS Viewer, Play backward (button outlined), then the finished model in the realistic Three.js view. The full film plays on the [landing page](https://formasequence-devcon2027.pages.dev/#film).</sub>

## What the class teaches

| # | Learning objective | Evidence |
| :-: | --- | --- |
| 1 | Write the planned sequence into Revit instance Marks and use the APS Viewer SDK to play two published models together. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`NumberingScene.cs`](revit-numbering/NumberingScene.cs) · [`LineNumbering.cs`](revit-numbering/Core/LineNumbering.cs) · [`models.mjs`](sequence-viewer/models.mjs) · [`dashboard.mjs`](sequence-viewer/dashboard.mjs) · [`viewer.js`](sequence-viewer/src/viewer.js) · [`federation.js`](sequence-viewer/src/federation.js) |
| 2 | Pause and reverse the same construction step in APS Viewer and the realistic Three.js view to check what was built. | <img src="docs/media/readme/pill-code.png" alt="Proven in code" height="20"><br>[`sequence.js`](sequence-viewer/web/sequence.js) · [`native-playback.js`](sequence-viewer/src/native-playback.js) · [`studio.js`](sequence-viewer/src/studio.js) · [`sequence.test.mjs`](sequence-viewer/test/sequence.test.mjs) |
| 3 | Design a test for AI-predicted steps by hiding known Revit Marks and comparing predictions with the planner’s order. | <img src="docs/media/readme/pill-next.png" alt="Next step" height="20"><br>proposed test, no code yet |

Key code, from the files above:

<details>
<summary><b>Writes each element’s place in the sequence into its instance Mark, in one Revit transaction.</b> <code>NumberingScene.cs</code>, lines 100-117</summary>

```csharp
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
```

[View lines 100-117 on GitHub](revit-numbering/NumberingScene.cs#L100-L117)

</details>

<details>
<summary><b>Seeks forward or backward: shows or hides whole steps in the APS Viewer, in batches.</b> <code>sequence.js</code>, lines 80-96</summary>

```javascript
export function seek(viewer, model, root, steps, previous, next) {
  if (previous === null) {
    viewer.clearSelection();
    viewer.isolate([], model);
    viewer.hide(root, model);
    previous = 0;
  }
  const action = next >= previous ? 'show' : 'hide';
  let batch = [];
  for (let i = Math.min(previous, next); i < Math.max(previous, next); i++) {
    for (const id of steps[i].ids) {
      batch.push(id);
      if (batch.length === 2000) { viewer[action](batch, model); batch = []; }
    }
  }
  if (batch.length) viewer[action](batch, model);
}
```

[View lines 80-96 on GitHub](sequence-viewer/web/sequence.js#L80-L96)

</details>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## How it works

<picture><source media="(prefers-color-scheme: dark)" srcset="docs/media/diagram-dark.png"><img src="docs/media/diagram-light.png" alt="How it works: Revit (The numbering tool writes the order as instance Marks), then Autodesk Forma (Architecture and structure, published as two models), then APS Data Management (Finds each model's published viewable), then APS Viewer SDK (Lines both models up and reads every Mark), then Three.js (The same sequence, realistic, pause and reverse)." width="100%"></picture>

<p align="center"><img src="docs/media/readme/mark-lifecycle.svg" alt="How a Mark travels: the planner draws a line in Revit; NumberingScene.cs writes every instance Mark in one transaction; the models are published to Autodesk Forma; the Data Management API resolves each published viewable; the APS Viewer SDK loads both models in one view with a short-lived view-only token; federation.js and sequence.js read every Mark and make one step per Mark value; APS Viewer playback and the Three.js studio play the same steps." width="640"></p>

<sub>How a Mark travels, from Revit to both players. Drawn from <a href="docs/media/readme/mark-lifecycle.mmd">Mermaid source</a>; every box names the file that does the work.</sub>

| APS API | Used for |
| --- | --- |
| Authentication API (v2) | Mints a short-lived, view-only token (viewables:read) for the browser |
| Data Management API | Resolves each ACC file to its latest version and published viewable |
| Viewer SDK | Loads both models into one view on their shared reference points and plays the steps |

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Design decisions

- **Each category numbers itself.** Along the planner’s line, every Revit category gets its own three-digit Marks (001, 002, …) in the order the line first touches its elements; a start number lets the next line carry on the sequence. [`LineNumbering.cs`](revit-numbering/Core/LineNumbering.cs)
- **One transaction, partial success.** Every Mark is written in a single Revit transaction; read-only or failing elements are reported and the rest still apply. [`NumberingScene.cs`](revit-numbering/NumberingScene.cs)
- **A step is a Mark value.** Elements that share a Mark appear together, and step zero hides the whole model, including geometry outside the indexed leaves. [`sequence.js`](sequence-viewer/web/sequence.js)
- **The browser never holds credentials.** The server mints a short-lived, view-only token (viewables:read) for the viewer; the refresh token stays on the server. [`dashboard.mjs`](sequence-viewer/dashboard.mjs)

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Repository

<details>
<summary>Folder tree</summary>

```text
revit-numbering/
├── Core/
│   ├── LineNumbering.cs
│   └── LineNumberingTests.cs
└── NumberingScene.cs
sequence-viewer/
├── src/
│   ├── federation.js
│   ├── native-playback.js
│   ├── studio.js
│   └── viewer.js
├── test/
│   ├── playback.test.mjs
│   └── sequence.test.mjs
├── web/
│   └── sequence.js
├── dashboard.mjs
├── models.mjs
├── package.json
└── server.mjs
```

</details>

| File | Language | Lines | Role |
| --- | --- | --: | --- |
| [`NumberingScene.cs`](revit-numbering/NumberingScene.cs) | C# | 221 | Everything the numbering tool reads from or writes to Revit: the elements in the view, the planner’s clicked path, and each element’s instance Mark, written in one transaction. |
| [`LineNumbering.cs`](revit-numbering/Core/LineNumbering.cs) | C# | 150 | Finds the elements the planner's line touches and gives each its Mark in order along the line (001, 002, …). |
| [`models.mjs`](sequence-viewer/models.mjs) | JavaScript | 31 | Resolves both ACC items to their published viewables through the Data Management API (item tip, version, derivative). |
| [`dashboard.mjs`](sequence-viewer/dashboard.mjs) | JavaScript | 66 | Mints a short-lived, view-only APS token (viewables:read) for the browser; credentials stay on the server. |
| [`viewer.js`](sequence-viewer/src/viewer.js) | JavaScript | 387 | Starts the APS Viewer SDK and loads both models into one view on their shared Revit reference points. |
| [`federation.js`](sequence-viewer/src/federation.js) | JavaScript | 200 | Builds one federation from both models and reads every element's Mark to choose its step. |
| [`sequence.js`](sequence-viewer/web/sequence.js) | JavaScript | 156 | The step model shared by both views: makes the steps, seeks forward and backward, and times the reveal. |
| [`native-playback.js`](sequence-viewer/src/native-playback.js) | JavaScript | 110 | Plays, pauses and reverses the steps inside APS Viewer, holding the last complete frame while the next one draws. |
| [`studio.js`](sequence-viewer/src/studio.js) | JavaScript | 606 | The realistic Three.js view of the same published geometry: each element is revealed along its own shape, step by step, with sky, materials and sun shadows. |
| [`sequence.test.mjs`](sequence-viewer/test/sequence.test.mjs) | JavaScript | 100 | Node tests for step order, seeking both ways, and resolving each model to its own derivative. |

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## Screenshots

<table>
<tr>
<td width="50%" valign="top"><img src="docs/media/readme/fig-1.jpg" alt="Diagram from the class film: Revit, where the planner writes the build order as instance Marks; Autodesk Forma, with architecture and structure published as two models; the APS Viewer SDK, which lines both models up and reads every Mark; and Press play, where elements appear step by step in Mark order." width="100%"><br><sub><b>Fig. 1</b> From Revit Marks to a building you can play.</sub></td>
<td width="50%" valign="top"><img src="docs/media/readme/fig-2.jpg" alt="Two federated Revit models in APS Viewer, partway through the construction sequence: the main building is up while foundations and columns elsewhere on the site are still appearing. The playback bar shows the step playing now." width="100%"><br><sub><b>Fig. 2</b> APS Viewer, partway through the sequence. Each step is one Mark.</sub></td>
</tr>
<tr>
<td colspan="2" valign="top"><img src="docs/media/readme/fig-3.jpg" alt="Card from the class film titled Hide Marks the planner wrote. Predict them. Compare. A row of Marks 0401 to 0410, with three of them hidden and predicted, drawn as an illustration." width="100%"><br><sub><b>Fig. 3</b> The next step, still in development: AI only as a sequence auditor and suggester. Hide known Marks, predict them, compare with the planner's order. No results yet.</sub></td>
</tr>
</table>

<div align="right"><sub><a href="#readme-top">Back to top</a></sub></div>

## References

1. [Authentication API (OAuth 2.0) developer’s guide](https://aps.autodesk.com/en/docs/oauth/v2/developers_guide/overview/), Autodesk Platform Services
2. [Data Management API overview](https://aps.autodesk.com/en/docs/data/v2/overview/), Autodesk Platform Services
3. [Viewer SDK developer’s guide](https://aps.autodesk.com/en/docs/viewer/v7/developers_guide/overview/), Autodesk Platform Services
4. [Revit API developer’s guide](https://help.autodesk.com/view/RVT/2026/ENU/?guid=Revit_API_Revit_API_Developers_Guide_html), Autodesk
5. [three.js documentation](https://threejs.org/docs/), three.js

## Related classes

<table><tr>
<td width="50%" valign="top"><a href="https://immersiveviewer-devcon2027.pages.dev"><img src="docs/media/readme/related-immersiveviewer.jpg" alt="Immersive Viewer: Create Forma Issues Inside Unreal Engine with the Model Coordination API" width="100%"></a><br><b><a href="https://immersiveviewer-devcon2027.pages.dev">Immersive Viewer: Create Forma Issues Inside Unreal Engine with the Model Coordination API</a></b><br><sub><a href="https://github.com/hmocoreinnovation/immersiveviewer-devcon2027">Code on GitHub</a></sub></td>
<td width="50%" valign="top"><a href="https://formaspatialgraph-devcon2027.pages.dev"><img src="docs/media/readme/related-formasptialgraph.jpg" alt="Forma Spatial Graph: Spot Red Flags in Autodesk Forma with 2D and 3D Activity Embeddings" width="100%"></a><br><b><a href="https://formaspatialgraph-devcon2027.pages.dev">Forma Spatial Graph: Spot Red Flags in Autodesk Forma with 2D and 3D Activity Embeddings</a></b><br><sub><a href="https://github.com/hmocoreinnovation/formasptialgraph-devcon2027">Code on GitHub</a></sub></td>
</tr></table>

## Notice

This repository supports a class proposal for Autodesk DevCon 2027. It holds a curated selection of the source files behind the class, as built at Hermosillo, and does not build or run on its own. Account, project, model and file identifiers are read from environment variables or replaced with placeholders; credentials are never stored in code.

© 2026 Hermosillo. All rights reserved.
