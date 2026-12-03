import test from 'node:test';
import assert from 'node:assert/strict';
import {drawableLeaves, indexFields, makeSteps, placementMotion, seek, stepInterval} from '../web/sequence.js';
import {models, resolveModel} from '../models.mjs';

const prop = (name, value, category = 'Identity Data', units = '') => ({displayName: name, displayValue: value, displayCategory: category, units});
const tree = {
  getRootId: () => 1, getChildCount: id => id === 1 ? 4 : 0,
  enumNodeChildren: (_, visit) => [2, 3, 4, 5].forEach(visit),
  enumNodeFragments: (id, visit) => { if (id !== 5) visit(id + 30); },
  getNodeName: id => 'Element [' + id + ']'
};
const ids = drawableLeaves(tree);
const rows = [
  {dbId: 2, properties: [prop('Mark', 'T1Z1_-WA-030'), prop('Type Mark', 'W-01'), prop('Unconnected Height', 6.00, 'Constraints', 'm')]},
  {dbId: 3, properties: [prop('Mark', ''), prop('Type Mark', 'R-04')]},
  {dbId: 4, properties: [prop('Mark', 'T1Z1_-WA-2'), prop('Type Mark', 'W-02'), prop('Unconnected Height', 0.5, 'Constraints', 'm')]}
];
const fields = indexFields(ids, tree, rows);
test('drawable leaves exclude containers and non-geometry leaves', () => assert.deepEqual(ids.sort(), [2, 3, 4]));
test('instance Mark keeps its own coverage and natural order', () => {
  const steps = makeSteps(fields.find(f => f.name === 'Mark'));
  assert.deepEqual(steps.map(s => s.label), ['T1Z1_-WA-2', 'T1Z1_-WA-030']);
  assert.equal(steps.at(-1).visible, 2);
  assert.equal(fields.find(f=>f.name==='Mark').values.has(3),false);
});
test('Type Name and instance Mark have independent coverage in either language', () => {
  const sample = [
    [prop('Marca', '0'), prop('Marca de tipo', 'W-01')],
    [prop('Mark','WA-2'), prop('Type Mark','  ')],
    [prop('Mark','Unmarked'), prop('Type Mark','W-02')],
    [prop('Type Name','P-03'), prop('Type Mark','S-01')],
    [prop('Mark','WA-3'), {...prop('Type Mark','W-02'),hidden:true}]
  ].map((properties, dbId) => ({dbId,properties}));
  const filtered = indexFields(sample.map(row => row.dbId), tree, sample);
  assert.ok(filtered.length);
  assert.deepEqual([...filtered.find(f=>f.name==='Marca').values.keys()],[0]);
  assert.deepEqual([...filtered.find(f=>f.name==='Mark').values.keys()],[1,4]);
  assert.deepEqual([...filtered.find(f=>f.name==='Type Name').values.values()],['P-03']);
  assert.ok(!filtered.some(f=>/^(type mark|marca de tipo)$/i.test(f.name)));
});
test('long sequences fit the selected duration while short builds stay brisk', () => {
  for (const seconds of [6, 12, 30]) assert.equal(stepInterval(20000, seconds) * 20000, seconds * 1000);
  assert.equal(stepInterval(10, 12), 84);
});
test('overlapping reveals ease into the exact saved placement and clean up on interruption', t => {
  const frames = new Map(), proxies = new Map();
  let key = 0, now = 0;
  globalThis.window = {performance:{now:() => now}, requestAnimationFrame(fn) { frames.set(++key, fn); return key; }, cancelAnimationFrame(id) {frames.delete(id);}};
  t.after(() => {delete globalThis.window;});
  const proxyFor = (_, id) => {
    if (!proxies.has(id)) proxies.set(id, {position:{x:1,y:2,z:3,set(x,y,z){Object.assign(this,{x,y,z});}}, getAnimTransform(){},updateAnimTransform(){}});
    return proxies.get(id);
  };
  const animator = placementMotion({impl:{getFragmentProxy:proxyFor,invalidate(){}}}, {getUnitScale:() => 1}, tree);
  const step = time => {now = time; const batch = [...frames.values()]; frames.clear(); batch.forEach(fn => fn(now));};
  const groups = [{ids:[2]}, {ids:[3]}];
  animator.reveal(groups,0,1); assert.equal(proxies.get(32).position.z,3.2);
  step(155); assert.equal(proxies.get(32).position.z,3.05);
  animator.reveal(groups,1,2); assert.equal(proxies.get(33).position.z,3.2);
  step(310); assert.equal(proxies.get(32).position.z,3); assert.equal(proxies.get(33).position.z,3.05);
  animator.settle(); assert.equal(proxies.get(33).position.z,3); assert.equal(frames.size,0);
});
test('height compares actual numeric values including fractional and negative heights', () => {
  const f = fields.find(f => f.name === 'Unconnected Height');
  assert.equal(f.units, 'm');
  assert.deepEqual(makeSteps({...f, values: new Map([[1, 2.11], [2, 2.2], [3, -1]])}).map(s => s.label), ['-1', '2.11', '2.2']);
});
test('trailing-number rule groups equal numbers across prefixes and excludes nonmatching values', () => {
  const f = {name: 'Mark', values: new Map([[2,'T1Z1_-WA-030'],[3,'S-30'],[4,'A-7'],[5,'UNSET']])};
  assert.deepEqual(makeSteps(f, 'suffix'), [{label:'7', ids:[4], visible:1}, {label:'30', ids:[2,3], visible:3}]);
});
test('step zero hides all, then seeks forward and backwards in batches', () => {
  const events = [], model = {};
  const viewer = {clearSelection() {}, isolate() {}, hide: ids => events.push(['hide',ids]), show: ids => events.push(['show',ids])};
  const steps = [{ids: [2,4]}, {ids: [3]}];
  seek(viewer, model, 1, steps, null, 0);
  seek(viewer, model, 1, steps, 0, 2);
  seek(viewer, model, 1, steps, 2, 1);
  assert.deepEqual(events, [['hide',1],['show',[2,4,3]],['hide',[3]]]);
});
for (const model of models) test('resolves supplied ' + model.id + ' lineage to an ACC version derivative', async () => {
  const resolved = await resolveModel(model, async url => {
    assert.ok(url.includes('/projects/b.' + process.env.ACC_PROJECT_ID + '/'));
    assert.ok(url.endsWith(encodeURIComponent(model.item) + '/tip'));
    return {data: {id:'version', type:'versions', attributes:{displayName:'Test.rvt', versionNumber:4}, relationships:{derivatives:{data:{id:'ready'}}}}};
  });
  assert.equal(resolved.urn, 'ready'); assert.equal(resolved.version, 4);
});
test('missing derivative cannot substitute an unrelated linked RVT', async () => {
  const get = async url => url.endsWith('/tip') ? {data: {type:'versions', id:'v'}} : {data:[], included:[{type:'versions',id:'link',relationships:{derivatives:{data:{id:'other'}}}}]};
  await assert.rejects(resolveModel(models[0], get), {status:409});
});
test('copied version resolves its single matching source derivative', async () => {
  const get = async url => url.endsWith('/tip') ? {data: {type:'versions', id:'v'}} : {
    data:[{type:'versions',id:'source',meta:{extension:{type:'derived:autodesk.bim360:CopyFile'}}}],
    included:[{type:'versions',id:'source',relationships:{derivatives:{data:{id:'copy-urn'}}}}]
  };
  assert.equal((await resolveModel(models[0], get)).urn, 'copy-urn');
});
