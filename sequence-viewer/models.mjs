const project = process.env.ACC_PROJECT_ID; // the ACC project that holds both published models
const files = [
  ['architecture', 'Architecture model', process.env.ARCH_ITEM_LINEAGE, process.env.ARCH_FOLDER, process.env.ARCH_VIEW_GUID],
  ['structure', 'Structure model', process.env.STR_ITEM_LINEAGE, process.env.STR_FOLDER, process.env.STR_VIEW_GUID]
];

export const models = files.map(([id, label, lineage, folder, preferredView]) => {
  const item = 'urn:adsk.wipprod:dm.lineage:' + lineage;
  const query = new URLSearchParams({folderUrn: 'urn:adsk.wipprod:fs.folder:co.' + folder, entityId: item, viewModel: 'detail', moduleId: 'folders'});
  return {id, label, preferredView, item, acc: 'https://acc.autodesk.com/build/files/projects/' + project + '?' + query};
});

export class ViewerError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export async function resolveModel(source, getJson) {
  const base = 'https://developer.api.autodesk.com/data/v1/projects/b.' + project;
  const {data} = await getJson(base + '/items/' + encodeURIComponent(source.item) + '/tip');
  if (!data?.id || data.type !== 'versions') throw new ViewerError(502, 'ACC returned an unreadable file version.');
  let urn = data.relationships?.derivatives?.data?.id;
  if (!urn) {
    const refs = await getJson(base + '/versions/' + encodeURIComponent(data.id) + '/relationships/refs');
    const linked = new Set((refs.data || []).filter(ref => ref.type === 'versions' &&
      /CopyFile|derived:autodesk.bim360:FileToDocument/i.test(ref.meta?.extension?.type || '')).map(ref => ref.id));
    const candidates = (refs.included || []).filter(v => v.type === 'versions' && linked.has(v.id) && v.relationships?.derivatives?.data?.id);
    if (candidates.length === 1) urn = candidates[0].relationships.derivatives.data.id;
  }
  if (!urn) throw new ViewerError(409, 'ACC has no unambiguous published viewable for this version. Check its processing status in ACC.');
  return {name: data.attributes?.displayName || data.attributes?.name || source.label, version: data.attributes?.versionNumber, urn, preferredView: source.preferredView};
}
