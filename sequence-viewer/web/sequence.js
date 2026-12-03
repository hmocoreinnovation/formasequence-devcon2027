const labels = ['Mark', 'Marca', 'Height', 'Altura', 'Unconnected Height', 'Altura desconectada', 'Height Name', 'Name', 'Nombre', 'Type Name', 'Nombre de tipo', 'Nombre del tipo'];
export const propertyFilter = [...new Set([...labels, ...labels.map(s => s.toUpperCase()), ...labels.map(s => s.toLowerCase())])];
const natural = new Intl.Collator('en', {numeric: true, sensitivity: 'base'});
export const treeName = 'tree-name';
const instanceMark = /^(mark|marca)$/i;
const typeMark = /^(type mark|marca de tipo)$/i;
const emptyMark = /^(?:[-–—]+|n\/?a|none|<none>|unmarked|sin marca)$/i;

export function drawableLeaves(tree) {
  const pending = [tree.getRootId()], ids = [];
  while (pending.length) {
    const id = pending.pop();
    if (tree.getChildCount(id)) tree.enumNodeChildren(id, child => { pending.push(child); }, false);
    else {
      let drawable = false;
      tree.enumNodeFragments(id, () => { drawable = true; }, false);
      if (drawable) ids.push(id);
    }
  }
  return ids;
}

function unitLabel(units) {
  const unit = String(units || '');
  const match = /^autodesk\.unit\.unit:([\w]+)-/i.exec(unit);
  if (!match) return unit;
  return ({meters:'m', millimeters:'mm', centimeters:'cm', feet:'ft', inches:'in'})[match[1]] || match[1];
}

export function indexFields(ids, tree, results) {
  const fields = new Map();
  const index = (key, name, category, units, id, raw) => {
    const value = typeof raw === 'string' ? raw.trim() : raw;
    if (value == null || value === '' || (typeof value !== 'string' && !Number.isFinite(value))) return;
    if (!fields.has(key)) fields.set(key, {key, name, category, units, values: new Map()});
    fields.get(key).values.set(id, value);
  };
  const drawable = new Set(ids);
  for (const row of results) {
    const properties = row.properties || [];
    if (!drawable.has(row.dbId)) continue;
    index(treeName, 'Element name', 'Model tree', '', row.dbId, tree.getNodeName(row.dbId));
    for (const p of properties) {
      if (p.hidden || !p.displayName) continue;
      if (typeMark.test(p.displayName) || (instanceMark.test(p.displayName) && emptyMark.test(String(p.displayValue).trim()))) continue;
      const units = unitLabel(p.units);
      // Keep identically named fields from different categories or units distinct.
      const key = JSON.stringify([p.displayCategory || '', p.displayName, units]);
      index(key, p.displayName, p.displayCategory || '', units, row.dbId, p.displayValue);
    }
  }
  return [...fields.values()].sort((a, b) => natural.compare(a.name, b.name) || natural.compare(a.category, b.category));
}

export function makeSteps(field, order = 'value') {
  const groups = new Map();
  for (const [id, value] of field.values) {
    const text = String(value);
    const label = order === 'suffix' ? text.match(/(\d+)$/)?.[1]?.replace(/^0+(?=\d)/, '') : text;
    if (label === undefined) continue;
    if (!groups.has(label)) groups.set(label, {label, ids: []});
    groups.get(label).ids.push(id);
  }
  const numeric = field.units || /^(height|altura|unconnected height|altura desconectada)$/i.test(field.name);
  const steps = [...groups.values()].sort((a, b) => {
    const x = Number(a.label), y = Number(b.label);
    if (numeric && Number.isFinite(x) && Number.isFinite(y) && x !== y) return x - y;
    return natural.compare(a.label, b.label) || (a.label < b.label ? -1 : a.label > b.label ? 1 : 0);
  });
  let total = 0;
  for (const step of steps) {
    total += step.ids.length;
    step.visible = total;
  }
  return steps;
}

// Step zero hides the entire model, including geometry outside the indexed leaves.
// Apply only the delta when playing or scrubbing. Identical values reveal together.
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

// Short sequences advance briskly. Long sequences share a fixed time budget.
export function stepInterval(count, seconds) {
  return Math.min(seconds * 7, seconds * 1000 / Math.max(1, count));
}

// Animation transforms are relative to the published geometry. Keep each
// fragment's original translation so interrupting a reveal never leaves drift.
export function placementMotion(viewer, model, tree) {
  const active = new Map();
  const up = viewer.navigation?.getWorldUpVector() || {x:0, y:0, z:1};
  const scale = model.getUnitScale?.() || 1;
  const duration = 310;
  let frame = null;
  function place(entry, amount) {
    const {proxy, x, y, z} = entry;
    proxy.position.set(x + up.x * amount, y + up.y * amount, z + up.z * amount);
    proxy.updateAnimTransform();
  }
  function render(now) {
    frame = null;
    for (const [id, entry] of active) {
      const t = Math.min(1, Math.max(0, (now - entry.start) / duration));
      place(entry, entry.travel * (1 - t) ** 2);
      if (t === 1) active.delete(id);
    }
    viewer.impl.invalidate(true, true, true);
    if (active.size) frame = window.requestAnimationFrame(render);
  }
  return {
    reveal(groups, from, to) {
      if (!viewer.impl?.getFragmentProxy || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
      // Keep reveals local to their assembly, even when the camera sees the whole site.
      const distance = viewer.navigation?.getEyeVector?.().length() || 0;
      const travel = Math.max(0.2 / scale, Math.min(0.65 / scale, distance * 0.0035));
      const start = window.performance.now();
      for (let i = from; i < to; i++) {
        for (const id of groups[i].ids) tree.enumNodeFragments(id, frag => {
          if (active.has(frag)) return;
          const proxy = viewer.impl.getFragmentProxy(model, frag);
          if (!proxy) return;
          proxy.getAnimTransform();
          const {x, y, z} = proxy.position;
          const entry = {proxy, x, y, z, start, travel};
          active.set(frag, entry);
          place(entry, travel);
        }, false);
      }
      if (active.size && frame === null) frame = window.requestAnimationFrame(render);
    },
    settle() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      if (!active.size) return;
      for (const entry of active.values()) place(entry, 0);
      active.clear();
      viewer.impl.invalidate(true, true, true);
    }
  };
}
