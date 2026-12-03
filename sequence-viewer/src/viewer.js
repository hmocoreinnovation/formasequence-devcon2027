import {inventory, applyProperties, federate, selectSequence, campusView, fields} from './federation.js';
import {createStudio} from './studio.js';
import {nativePlayback} from './native-playback.js';
import {prefetchStudio} from './studio-cache.js';

const el = Object.fromEntries([...document.querySelectorAll('[id]')].map(node=>[node.id,node]));
const digit = new Intl.NumberFormat('en');
const speeds = [.25,.5,1,2,4,8];
let viewer, studio, world, position=0, speedIndex=2, direction=0, timer=null, lastTime=0, fraction=0;
const off = new Set();
let activeView='aps',studioLoad,loaded=[],sourceDetails='',nativeGpu='';
let nativeFrames,lastLabelTime=-Infinity,submittedFraction=0;
let requestId=0,filterRevision=0,navigationMode='orbit',nativeStyle,preparation='';
let nativeSync=null,mirrorTimer=null,nativeRenderDirty=false;
let prefetched=null;
const nativeState={},studioState={};
function recordState(state){state.mode=world.mode;state.filters=filterRevision;state.position=position;}
function enabled(item){return Number.isFinite(item.rank) && !off.has(item.category);}
function updateFilter(items){
  filterRevision++;
  if(activeView==='realistic'){studio.setVisible(items,enabled);recordState(studioState);queueMirror();}
  else {nativeFrames.seek();syncNative(items);}
}
const status = message => { el.notice.textContent=message; };
async function api(path) {
  const response = await fetch('/api/'+path,{method:'POST',headers:{'X-Sequence-Viewer':'1'},signal:AbortSignal.timeout(85000)});
  const data=await response.json();
  if(!response.ok) throw new Error(data.error || 'Local server unavailable.');
  return data;
}
async function engine() {
  const cdn='https://developer.api.autodesk.com/modelderivative/v2/viewers/7.*/';
  const css=document.createElement('link'); css.rel='stylesheet'; css.href=cdn+'style.min.css'; document.head.append(css);
  await new Promise((resolve,reject)=>{
    const script=document.createElement('script'); script.src=cdn+'viewer3D.min.js'; script.onload=resolve;
    script.onerror=()=>reject(new Error('Cannot reach the Autodesk Viewer SDK.')); document.head.append(script);
  });
  let first=await api('token');
  await new Promise((resolve,reject)=>Autodesk.Viewing.Initializer({env:'AutodeskProduction2',api:'streamingV2',getAccessToken:cb=>{
    const request=first ? Promise.resolve(first) : api('token'); first=null;
    request.then(token=>cb(token.access_token,token.expires_in)).catch(error=>{status(error.message);reject(error);});
  }},resolve));
  viewer=new Autodesk.Viewing.GuiViewer3D(el.viewport);
  if(viewer.start()!==0) throw new Error('WebGL could not start in this browser.');
  const gl=viewer.impl.glrenderer?.()?.getContext?.();
  if(gl?.getExtension){
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    const device=gl.getParameter(info?info.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
    nativeGpu=/NVIDIA|Intel|AMD|Radeon|Apple|SwiftShader|llvmpipe/i.exec(device)?.[0] || '';
  }
  viewer.setGhosting(false);
  nativeFrames=nativePlayback(viewer,el.viewport);
}
async function loadSource(source, data, offset) {
  status('Opening '+source.label+'…');
  const doc=await new Promise((resolve,reject)=>Autodesk.Viewing.Document.load('urn:'+data.urn,resolve,code=>reject(new Error(source.label+' derivative error '+code))));
  const views=doc.getRoot().search({type:'geometry',role:'3d'});
  const view=views.find(v=>v.guid()===data.preferredView) || views[0];
  if(!view) throw new Error(source.label+' has no published 3D view.');
  await doc.downloadAecModelData?.();
  // A warm APS hierarchy cache can finish with only the current camera's
  // meshes resident. Presets and the second renderer use every fragment.
  const options={keepCurrentModels:true,applyRefPoint:true,applyScaling:'m',disableCache:true,useConsolidation:false,withHiddenObjects:true};
  if(offset) options.globalOffset=offset;
  const model=await viewer.loadDocumentNode(doc,view,options);
  const tree=await new Promise((resolve,reject)=>model.getObjectTree(resolve,()=>reject(new Error(source.label+' object tree is unavailable.'))));
  await viewer.waitForLoadDone({onlyModels:[model],geometry:true,propDb:true,textures:true});
  const records=inventory(model,tree);
  const ids=[...records.keys()].filter(id=>id>=0);
  for(let i=0;i<ids.length;i+=1000){
    status(source.label+' · indexing '+digit.format(i)+' / '+digit.format(ids.length));
    const rows=await new Promise((resolve,reject)=>model.getBulkProperties(ids.slice(i,i+1000),{propFilter:fields},resolve,()=>reject(new Error('Cannot read '+source.label+' properties.'))));
    applyProperties(records,rows);
  }
  return {...source, name:data.name,version:data.version,urn:data.urn,viewId:view.guid(),view:view.name(),model,tree,records};
}
function applyNativeItem(item,force=false){
  const visible=item.rank<=position && enabled(item);
  if(!force && item.nativeVisible===visible)return;
  const list=item.source.model.getFragmentList();
  for(const frag of item.fragments)list.setVisibility(frag,visible);
  item.nativeVisible=visible;nativeRenderDirty=true;
}
function flushNative(){
  if(nativeRenderDirty){viewer.impl.sceneUpdated?.(true);viewer.impl.invalidate(true,true,true);nativeRenderDirty=false;}
}
function syncNative(items,force=false) {
  for(const item of items)applyNativeItem(item,force);
  recordState(nativeState);
  flushNative();
}
function paint(transport=true) {
  if(!world) return;
  const total=world.steps.length;
  el.timeline.value=position;
  const now=window.performance.now();
  if(!transport && direction && now-lastLabelTime<110)return;
  lastLabelTime=now;
  el.position.textContent=digit.format(position)+' / '+digit.format(total);
  const step=world.steps[position-1];
  const structureCount=step?.structuralCount || 0;
  el.position.dataset.structuralCount=String(structureCount);
  el.position.title=digit.format(structureCount)+' structural elements reached by the sequence';
  el.mark.textContent=!total?'No matching elements':step ? step.label+(step.structuralLabel?' · '+step.structuralLabel:'') : 'Start of construction';
  el.timeline.setAttribute('aria-valuetext',el.mark.textContent+' · '+el.position.textContent);
  if(!transport)return;
  for(const [button,sign] of [[el.back,-1],[el.forward,1]]){
    const active=direction===sign;
    button.setAttribute('aria-pressed',String(active));
    const label=active?'Pause':sign>0?'Play forward':'Play backward';
    button.setAttribute('aria-label',label); button.title=label; button.disabled=!total;
  }
  el.faster.disabled=speedIndex===speeds.length-1 || !total; el.slower.disabled=speedIndex===0 || !total;
  el.speed.textContent=speeds[speedIndex]+'×';
}
function move(next,animate=false){
  const previous=position;
  position=Math.max(0,Math.min(next,world.steps.length));
  if(position===previous)return;
  if(activeView==='realistic'){studio.move(previous,position,animate);recordState(studioState);if(!animate)queueMirror();}
  else {
    if(animate)nativeFrames.capture(Math.min(155,Math.max(35,5100/(world.steps.length*speeds[speedIndex]))));
    else nativeFrames.seek();
    for(let i=Math.min(previous,position);i<Math.max(previous,position);i++) syncDelta(world.steps[i]);
    recordState(nativeState);
    flushNative();
  }
  paint(!animate);
}
function syncDelta(step){
  for(const slot of step.ids)applyNativeItem(world.items[slot]);
}
function pause(){
  if(timer!==null)window.cancelAnimationFrame(timer);
  timer=null;direction=0;
  if(activeView==='realistic'){studio.settle();queueMirror();}else nativeFrames?.finish();
  paint();
}
function tick(now) {
  const distancePerMs=world.steps.length*speeds[speedIndex]/6000;
  if(activeView!=='realistic' && nativeFrames.navigationActive){
    lastTime=Math.max(lastTime,now);timer=window.requestAnimationFrame(tick);return;
  }
  // The first refresh timestamp can precede the click that started playback.
  // Consuming that negative interval briefly plays the previous category.
  const elapsed=Math.max(0,now-lastTime);
  fraction+=(activeView==='realistic'?Math.min(100,elapsed):elapsed)*distancePerMs*direction;
  lastTime=Math.max(lastTime,now);
  if(activeView!=='realistic' && nativeFrames.busy){
    // Slow hardware may need more than one refresh to finish a frame. Bound
    // catch-up so a long redraw cannot skip a large part of the construction.
    const budget=nativeFrames.catchupBudget*distancePerMs;
    if((fraction-submittedFraction)*direction>budget)fraction=submittedFraction+direction*budget;
    timer=window.requestAnimationFrame(tick);return;
  }
  const step=direction>0 ? Math.max(position,Math.floor(fraction)) : Math.min(position,Math.ceil(fraction));
  if(step!==position){submittedFraction=fraction;move(step,true);}
  if((direction>0 && position===world.steps.length) || (direction<0 && position===0)) {pause();return;}
  timer=window.requestAnimationFrame(tick);
}
function play(sign) {
  if(sign===direction){pause();return;}
  if(timer!==null)window.cancelAnimationFrame(timer);
  if(sign>0 && position===world.steps.length)move(0);
  if(sign<0 && position===0)move(world.steps.length);
  direction=sign; submittedFraction=fraction=position; lastTime=window.performance.now();
  if(activeView==='realistic')studio.beginPlayback();else nativeFrames.begin();
  paint();
  timer=window.requestAnimationFrame(tick);
}
function setupCategories() {
  for(const [category,items] of [...world.categories].sort((a,b)=>a[0].localeCompare(b[0]))){
    const label=document.createElement('label'),check=document.createElement('input'),count=document.createElement('small');
    check.type='checkbox';check.checked=true;check.setAttribute('aria-label',category);
    count.textContent=digit.format(items.length);
    check.onchange=()=>{
      if(check.checked)off.delete(category);else off.add(category);
      updateFilter(items);
    };
    label.append(check,document.createTextNode(category),count);el.checks.append(label);
  }
  el.categories.disabled=false;
}
function updateHeading(){
  const count=digit.format(world.included)+' / '+digit.format(world.items.length)+' elements';
  const gpu=activeView==='realistic'?studio.gpuLabel:nativeGpu;
  el.subtitle.textContent=count+(gpu?' · '+gpu:'');
  el.subtitle.title=sourceDetails+'\n'+el.preset.selectedOptions[0].title+'\n'+count+' in this preset';
  if(world.mode==='height')el.subtitle.title+=' · '+digit.format(world.measuredHeights)+' heights measured from geometry';
}
function changePreset(){
  pause();
  if(activeView!=='realistic')nativeFrames.seek();
  const progress=world.steps.length?position/world.steps.length:1;
  selectSequence(world,el.preset.value);
  position=Math.round(progress*world.steps.length);
  el.timeline.max=world.steps.length;el.timeline.disabled=!world.steps.length;
  if(activeView==='realistic'){studio.resetSequence(position,enabled);recordState(studioState);queueMirror();}
  else syncNative(world.items);
  updateHeading();paint();
}
function nativePose(){
  const nav=viewer.navigation,cam=nav.getCamera(),target=nav.getTarget().clone(),eye=nav.getPosition().clone();
  const fov=nav.getVerticalFov();
  if(cam.isPerspective===false && cam.orthoScale>0){
    eye.sub(target).normalize().multiplyScalar(cam.orthoScale/(2*Math.tan(fov*Math.PI/360))).add(target);
  }
  return {eye,target,up:nav.getCameraUpVector().clone(),fov};
}
function setNativePose(pose){
  if(!pose)return;
  const nav=viewer.navigation,vector=v=>nav.getPosition().clone().copy(v);
  if(nav.getCamera().isPerspective!==false && Math.abs(nav.getVerticalFov()-pose.fov)<1e-6 &&
    nav.getPosition().distanceToSquared(pose.eye)<1e-10 && nav.getTarget().distanceToSquared(pose.target)<1e-10 &&
    nav.getCameraUpVector().distanceToSquared(pose.up)<1e-10)return;
  nav.setVerticalFov(pose.fov,false);nav.setView(vector(pose.eye),vector(pose.target));
  nav.setCameraUpVector(vector(pose.up));nav.setPivotPoint(vector(pose.target));nav.setPivotSetFlag?.(true);
}
function showNavigation(mode){
  for(const button of [el.orbit,el.pan])button.setAttribute('aria-pressed',String(button.id===mode));
  document.querySelector('main').dataset.nav=mode;
  if(mode==='pan' || mode==='orbit'){
    const hint='Left-drag to '+mode+'. Scroll to zoom.';
    el.studio.setAttribute('aria-label','Federated 3D model. '+hint);
    el.viewport.setAttribute('aria-label','Autodesk model. '+hint);
  }
}
function chooseNavigation(mode){
  navigationMode=mode;
  if(activeView==='realistic')studio.setNavigation(mode);
  else if(viewer.getActiveNavigationTool?.()!==mode)viewer.setActiveNavigationTool?.(mode);
  showNavigation(mode);
}
el.orbit.onclick=()=>chooseNavigation('orbit');el.pan.onclick=()=>chooseNavigation('pan');
function nativeAppearance(shaded){
  if(shaded===Boolean(nativeStyle))return;
  const impl=viewer.impl;
  if(shaded){
    const settings=impl.renderer().settings;
    nativeStyle={edges:settings.renderEdges,shadow:impl.isGroundShadowEnabled(),
      colors:[...impl.clearColorTop.toArray(),...impl.clearColorBottom.toArray()].map(v=>255*v)};
    impl.setDisplayEdges(false);impl.toggleGroundShadow(false);
    viewer.setBackgroundColor(224,230,232,224,230,232);
  }else{
    const {edges,shadow,colors}=nativeStyle;nativeStyle=null;
    impl.setDisplayEdges(edges);impl.toggleGroundShadow(shadow);viewer.setBackgroundColor(...colors);
  }
}
function prepareStudio(){
  if(studioLoad)return studioLoad;
  el.studio.hidden=false;el.studio.style.visibility='hidden';
  studioLoad=createStudio(el.studio,viewer,loaded,world,message=>{
    preparation=message;
    if(el.renderer.value==='realistic')el.viewStatus.textContent=message;
  },prefetched).then(result=>{studio=result;return result;}).catch(error=>{
    studioLoad=null;el.studio.hidden=true;throw error;
  });
  prefetched=null;
  return studioLoad;
}
function queueMirror(){
  if(mirrorTimer!==null || direction)return;
  mirrorTimer=setTimeout(()=>{
    mirrorTimer=null;
    if(activeView==='realistic' && !direction)reconcileNative();
  },40);
}
function reconcileNative(){
  if(nativeSync)return nativeSync;
  if(nativeState.mode===world.mode && nativeState.filters===filterRevision && nativeState.position===position)return;
  nativeSync=(async()=>{
    nativeState.mode=null;
    while(activeView==='realistic' && !direction){
      const plan=world.steps,filters=filterRevision,step=position;
      let checkpoint=performance.now();
      for(const item of world.items){
        applyNativeItem(item);
        if(performance.now()-checkpoint>4){
          await new Promise(resolve=>setTimeout(resolve,0));checkpoint=performance.now();
          if(plan!==world.steps || filters!==filterRevision || step!==position || direction)break;
        }
      }
      if(plan===world.steps && filters===filterRevision && step===position && !direction){recordState(nativeState);break;}
    }
  })().finally(()=>{nativeSync=null;});
  return nativeSync;
}
function reconcileStudio(){
  if(studioState.mode!==world.mode || studioState.filters!==filterRevision)studio.resetSequence(position,enabled);
  else if(studioState.position!==position)studio.move(studioState.position,position,false);
  recordState(studioState);
}
async function changeRenderer(){
  const ticket=++requestId,targetView=el.renderer.value;
  el.viewStatus.textContent='';status('');
  if(targetView===activeView)return;
  pause();nativeFrames.restore();
  if(targetView!=='realistic'){
    const fromStudio=activeView==='realistic';
    if(fromStudio){
      const sync=reconcileNative();if(sync)await sync;
      if(ticket!==requestId)return;
      if(direction){pause();await reconcileNative();if(ticket!==requestId)return;}
      const pose=studio.getPose();studio.suspend();setNativePose(pose);
    }
    nativeAppearance(targetView==='shaded');flushNative();activeView=targetView;
    if(fromStudio)viewer.impl.run?.();
    el.viewport.style.visibility='visible';el.studio.style.visibility='hidden';
    chooseNavigation(navigationMode);updateHeading();return;
  }
  try{
    if(!studio){
      if(!window.WebGL2RenderingContext)throw Error('WebGL 2 is unavailable.');
      el.viewStatus.textContent=preparation || 'Preparing Realistic…';
      await prepareStudio();
    }
    // APS remains interactive during preparation. Hand off the latest camera
    // and sequence state after any drag already in progress has finished.
    while(ticket===requestId && nativeFrames.navigationActive)await new Promise(resolve=>setTimeout(resolve,40));
    if(ticket!==requestId)return;
    const pose=nativePose();
    const wasPlaying=direction;
    if(wasPlaying)pause();
    reconcileStudio();studio.setPose(pose);studio.setNavigation(navigationMode);
    viewer.impl.stop?.();activeView='realistic';
    studio.resume();
    el.studio.style.visibility='visible';el.viewport.style.visibility='hidden';
    el.studio.title=studio.rendererLabel;showNavigation(navigationMode);
    el.viewStatus.textContent=studio.lightingStatus;updateHeading();
    if(wasPlaying)play(wasPlaying);
  }catch(error){
    if(ticket!==requestId)return;
    studio?.suspend();activeView=nativeStyle?'shaded':'aps';el.renderer.value=activeView;
    el.studio.style.visibility='hidden';el.viewport.style.visibility='visible';viewer.impl.run?.();
    el.viewStatus.textContent='Realistic could not open. '+error.message;updateHeading();
  }
}
el.renderer.onchange=changeRenderer;
el.preset.onchange=changePreset;
function closePanel(){el.panel.hidden=true;el.categories.setAttribute('aria-expanded','false');}
el.categories.onclick=()=>{el.panel.hidden=!el.panel.hidden;el.categories.setAttribute('aria-expanded',String(!el.panel.hidden));};
document.addEventListener('keydown',e=>{if(e.key==='Escape' && !el.panel.hidden){closePanel();el.categories.focus();}});
document.addEventListener('pointerdown',e=>{if(!el.panel.hidden && !el.panel.contains(e.target) && !el.categories.contains(e.target))closePanel();});
el.back.onclick=()=>play(-1);el.forward.onclick=()=>play(1);
el.slower.onclick=()=>{speedIndex=Math.max(0,speedIndex-1);paint();};
el.faster.onclick=()=>{speedIndex=Math.min(speeds.length-1,speedIndex+1);paint();};
el.timeline.oninput=()=>{const next=Number(el.timeline.value);pause();move(next);};
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();});
async function start(){
  el.viewport.style.visibility='hidden';
  const sources=await api('models');await engine();
  const tips=await Promise.all(sources.map(source=>api('models/'+source.id)));
  if(window.WebGL2RenderingContext)prefetched=prefetchStudio(sources.map((s,i)=>({...s,urn:tips[i].urn,version:tips[i].version}))).catch(()=>null);
  for(const [i,source] of sources.entries())loaded.push(await loadSource(source,tips[i],loaded[0]?.model.getData().globalOffset));
  world=federate(loaded,viewer.navigation?.getWorldUpVector?.());position=world.steps.length;
  el.timeline.max=position;
  const details=loaded.map(s=>{
    const all=[...s.records.values()];
    const marked=all.filter(item=>item.instanceMark).length,typed=all.filter(item=>item.typeName).length;
    return s.label+' V'+s.version+' · '+s.view+' · '+digit.format(all.length)+' elements · '+digit.format(marked)+' instance Marks · '+digit.format(typed)+' Type Names · '+digit.format(all.length-marked)+' inferred · '+digit.format(s.model.getFragmentList().getCount())+' fragments';
  });
  sourceDetails=details.join('\n');
  el.viewport.style.visibility='visible';viewer.resize?.();
  viewer.setProgressiveRendering?.(true);viewer.setOptimizeNavigation?.(true);
  viewer.impl.setFPSTargets?.(30,60,60);viewer.impl.setFrameRate?.(1);
  viewer.setQualityLevel(true,true);viewer.setGroundShadow(true);viewer.setEnvMapBackground?.(false);
  const pose=campusView(world,el.viewport.clientWidth/Math.max(1,el.viewport.clientHeight) || 1);
  if(pose && viewer.navigation?.setView){viewer.navigation.toPerspective?.();setNativePose(pose);}
  else viewer.fitToView();
  syncNative(world.items,true);setupCategories();el.renderer.disabled=false;el.preset.disabled=false;
  const navEvent=Autodesk.Viewing.NAVIGATION_MODE_CHANGED_EVENT;
  if(navEvent)viewer.addEventListener(navEvent,()=>{
    if(activeView==='realistic')return;
    const current=viewer.getActiveNavigationTool();
    const mode=current==='freeorbit'?'orbit':current;
    if(mode==='orbit'||mode==='pan')navigationMode=mode;
    showNavigation(mode);
  });
  chooseNavigation('orbit');el.orbit.disabled=false;el.pan.disabled=false;
  el.timeline.disabled=!world.steps.length;updateHeading();paint();status('');
  if(window.WebGL2RenderingContext){
    const warm=()=>{if(!document.hidden)prepareStudio().catch(()=>{});};
    if(window.requestIdleCallback)window.requestIdleCallback(warm,{timeout:1200});
    else setTimeout(warm,60);
  }
}
start().catch(error=>{status('Federation could not open. '+error.message+' Reload to retry.');console.error(error);});
