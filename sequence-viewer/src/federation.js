import {makeSteps, propertyFilter} from './sequence.js';
import {Box3,Vector3,Quaternion} from 'three';

const categoryNames = ['Category', 'Categoría', 'Categoria'];
export const fields = [...new Set([...propertyFilter, ...categoryNames, ...categoryNames.map(s => s.toUpperCase()),
  'Material','Materials','Structural Material','Material estructural','Description','Descripción','Type Comments','Assembly Description'])];
const blank = /^(?:[-–—_\s]+|n\/?a|none|<none>|unmarked|sin marca)$/i;

function property(properties, pattern) {
  for (const p of properties || []) {
    const value = String(p.displayValue ?? '').trim();
    if (!p.hidden && pattern.test(p.displayName?.trim()) && value && !blank.test(value)) return value;
  }
  return '';
}

// APS length properties can use display units independent of the federation's
// metre placement transform. Only convert values with identifiable units.
const scaleToMetres={m:1,meter:1,meters:1,metre:1,metres:1,mm:.001,millimeter:.001,millimeters:.001,millimetres:.001,cm:.01,centimeters:.01,centimetres:.01,ft:.3048,foot:.3048,feet:.3048,decimalfeet:.3048,in:.0254,inch:.0254,inches:.0254,decimalinches:.0254};
function lengthMetres(p){
  const match=String(p.displayValue ?? '').trim().match(/^([+-]?(?:\d+(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?)\s*(mm|cm|m|ft|in)?$/i);
  if(!match)return null;
  const unit=String(match[2] || p.units || '').toLowerCase().replace(/^autodesk\.unit\.unit:/,'').split('-')[0];
  const value=Number(match[1].replace(',','.'))*scaleToMetres[unit];
  return Number.isFinite(value) && value>=0 ? value : null;
}

export function inventory(model, tree) {
  const list = model.getFragmentList();
  const count = list.getCount();
  const visited = new Uint8Array(count), records = new Map();
  const root = tree.getRootId();
  function add(id, frag, category) {
    if (frag < 0 || frag >= count || visited[frag]) return;
    visited[frag] = 1;
    if (!records.has(id)) records.set(id, {dbId:id, fragments:[], category});
    records.get(id).fragments.push(frag);
  }
  function walk(id, category) {
    tree.enumNodeFragments(id, frag => add(id,frag,category), false);
    tree.enumNodeChildren(id, child => walk(child, id === root ? tree.getNodeName(child) : category), false);
  }
  walk(root, 'Other');
  for (let frag = 0; frag < count; frag++) {
    if (visited[frag]) continue;
    const id = list.fragments?.fragId2dbId?.[frag];
    add(Number.isInteger(id) ? id : -frag-1,frag,'Other');
  }
  return records;
}

export function applyProperties(records, rows) {
  for (const row of rows) {
    const item = records.get(row.dbId);
    if (!item) continue;
    const category = property(row.properties,/^(category|categor[ií]a)$/i);
    item.category = (category || item.category || 'Other').replace(/^Revit\s+(.+)/i,'$1');
    item.finishLabel=(row.properties || []).filter(p=>/^(type name|nombre de tipo|material|materials|structural material|material estructural|description|descripción|type comments|assembly description)$/i.test(p.displayName || ''))
      .map(p=>p.displayValue).filter(v=>typeof v==='string').join(' ');
    item.instanceMark=property(row.properties,/^(mark|marca)$/i);
    item.typeName=property(row.properties,/^(type name|nombre (?:de|del) tipo)$/i);
    for(const field of [/^(height|altura)$/i,/^(unconnected height|altura desconectada)$/i]){
      const candidates=(row.properties || []).filter(p=>!p.hidden && field.test(p.displayName?.trim()));
      const height=candidates.map(lengthMetres).find(v=>v!==null);
      if(height!==undefined){item.height=height;break;}
    }
  }
}

// Unmarked elements sweep through 12 m site bays within each erection stage.
function erectionStage(category){
  if(/site|topo|terrain|terreno|grid|level|line|parking|planting/i.test(category))return 0;
  if(/foundation|cimentaci|zapata/i.test(category))return 1;
  if(/column|pilar/i.test(category))return 2;
  if(/structural framing|armaz[oó]n estructural|viga|truss|cercha|brace/i.test(category))return 3;
  if(/floor|roof|wall|muro|losa|cubierta|ceiling/i.test(category))return 4;
  return 5;
}
function spreadUnmarked(items,steps){
  const stages=['Site','Foundations','Columns','Framing','Envelope','Fit-out'], groups=new Map();
  for(const item of items){
    const stage=erectionStage(item.category);
    if(item.sequenceOrigin!=='context')continue;
    const x=item.bayX ?? 0,y=item.bayY ?? 0,level=Math.floor((item.bottom ?? 0)/4);
    const key=[stage,level,x,y].join('/');
    if(!groups.has(key))groups.set(key,{stage,level,x,y,ids:[]});
    groups.get(key).ids.push(item.slot);
    item.sequenceOrigin='inferred';
  }
  const ordered=[...groups.values()].sort((a,b)=>a.stage-b.stage || a.level-b.level || a.x-b.x || (a.x%2===0?1:-1)*(a.y-b.y));
  if(!ordered.length)return;
  const authored=steps.length;
  ordered.forEach((group,i)=>{
    const label=stages[group.stage]+' · inferred bay '+(i+1);
    if(!authored){steps.push({label,ids:group.ids});return;}
    const end=Math.max(0,Math.ceil(authored*.96)-1);
    const index=ordered.length===1 ? Math.round(end*.5) : Math.round(i*end/(ordered.length-1));
    const step=steps[index];
    for(const id of group.ids)step.ids.push(id);
    if(!step.structuralLabel)step.structuralLabel=stages[group.stage];
  });
}
export function federate(sources,up={x:0,y:0,z:1}) {
  const items = [], categories = new Map(), marks = new Map();
  for (const source of sources) {
    for (const item of source.records.values()) {
      item.slot = items.length; item.source = source; item.rank = 0;
      item.sequenceOrigin=item.instanceMark?'instance':'context';
      items.push(item);
      if (!categories.has(item.category)) categories.set(item.category,[]);
      categories.get(item.category).push(item);
      if(item.instanceMark)marks.set(item.slot,item.instanceMark);
    }
  }
  const steps = makeSteps({values:marks, name:'Mark'},'value');
  const world={items,categories,steps,up,plans:new Map([['automatic',steps]])};
  measureBounds(world);
  spreadUnmarked(items,steps);
  selectSequence(world,'automatic');
  return world;
}

function measureBounds(world){
  const box=new Box3(),part=new Box3(),up=world.up;
  world.campus=new Box3();
  const [,across,along]=['x','y','z'].sort((a,b)=>Math.abs(up[b])-Math.abs(up[a]));
  let base=Infinity;
  for(const item of world.items){
    const list=item.source.model.getFragmentList();box.makeEmpty();
    if(!list.getWorldBounds)continue;
    for(const frag of item.fragments){part.makeEmpty();list.getWorldBounds(frag,part);box.union(part);}
    if(box.isEmpty())continue;
    let bottom=0,top=0;
    for(const axis of ['x','y','z']){
      const a=up[axis]*box.min[axis],b=up[axis]*box.max[axis];
      bottom+=Math.min(a,b);top+=Math.max(a,b);
    }
    if(!Number.isFinite(bottom+top))continue;
    if(/^(walls|roofs|structural columns|structural framing|muros|cubiertas|pilares estructurales|armazón estructural)$/i.test(item.category))world.campus.union(box);
    item.bottom=bottom;item.extent=top-bottom;base=Math.min(base,bottom);
    item.bayX=Math.floor((box.min[across]+box.max[across])/24);
    item.bayY=Math.floor((box.min[along]+box.max[along])/24);
  }
  world.base=base;
}
export function campusView(world,aspect){
  if(world.campus.isEmpty())return null;
  const target=world.campus.getCenter(new Vector3()),up=new Vector3().copy(world.up).normalize();
  const direction=new Vector3(.98,.34,.55).normalize().applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0,1,0),up));
  const right=new Vector3().crossVectors(up,direction).normalize(),cameraUp=new Vector3().crossVectors(direction,right);
  const fov=43,tan=Math.tan(fov*Math.PI/360),p=new Vector3(),box=world.campus;
  let distance=1;
  for(const x of [box.min.x,box.max.x])for(const y of [box.min.y,box.max.y])for(const z of [box.min.z,box.max.z]){
    p.set(x,y,z).sub(target);
    distance=Math.max(distance,p.dot(direction)+Math.max(Math.abs(p.dot(right))/(tan*aspect),Math.abs(p.dot(cameraUp))/tan));
  }
  return {eye:target.clone().addScaledVector(direction,distance*1.05),target,up:cameraUp,fov};
}
function presetSteps(world,mode){
  const values=new Map();
  let measured=0;
  for(const item of world.items){
    let v;
    if(mode==='mark')v=item.instanceMark;
    if(mode==='typeName')v=item.typeName;
    if(mode==='category')v=item.category;
    if(mode==='height'){
      const h=item.height ?? item.extent;
      if(Number.isFinite(h)){v=Math.round(h*1000)/1000;if(item.height==null)measured++;}
    }
    if(mode==='elevation' && Number.isFinite(item.bottom))v=Math.floor((item.bottom-world.base)+1e-7);
    if(v!=null && v!=='')values.set(item.slot,v);
  }
  const steps=makeSteps({name:mode,values,units:mode==='height' || mode==='elevation'?'m':''});
  if(mode==='category')steps.sort((a,b)=>erectionStage(a.label)-erectionStage(b.label));
  if(mode==='height'){
    for(const step of steps)step.label=step.label+' m';
    world.measuredHeights=measured;
  }
  if(mode==='elevation')for(const step of steps)step.label=step.label+'–'+(Number(step.label)+1)+' m above model base';
  return steps;
}
export function selectSequence(world,mode){
  if(!world.plans.has(mode))world.plans.set(mode,presetSteps(world,mode));
  const steps=world.plans.get(mode),items=world.items;
  for(const item of items)item.rank=Infinity;
  let visible=0,structuralCount=0;
  steps.forEach((step,i) => {
    for (const slot of step.ids){
      const item=items[slot];item.rank=i+1;
      if(item.source.id==='structure'){
        structuralCount++;
      }
    }
    visible+=step.ids.length;step.visible=visible;
    step.structuralCount=structuralCount;
  });
  world.steps=steps;world.mode=mode;world.included=visible;
}

