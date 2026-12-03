import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {nativePlayback} from '../src/native-playback.js';

const fromDashboard=createRequire(path.resolve(process.env.DASHBOARD_ROOT,'package.json'));
const {JSDOM}=fromDashboard('jsdom');

test('native playback holds an incomplete redraw, blends the completed frame, and releases the camera',t=>{
  const dom=new JSDOM('<main><canvas width="12" height="8"></canvas></main>');
  const {window}=dom,{document}=window;
  Object.assign(globalThis,{window,document});
  t.after(()=>{delete globalThis.window;delete globalThis.document;window.close();});
  let pending,copies=0,now=0;
  Object.defineProperty(window.performance,'now',{value:()=>now});
  window.requestAnimationFrame=cb=>(pending=cb,1);
  window.cancelAnimationFrame=()=>{pending=null;};
  window.HTMLCanvasElement.prototype.getContext=()=>({drawImage(){copies++;}});
  const impl={progressiveRender:true,isRenderingConverged:false,
    glrenderer:()=>({getContext:()=>({getContextAttributes:()=>({preserveDrawingBuffer:true})})}),
    toggleProgressive(enabled){this.progressiveRender=enabled;}};
  const host=document.querySelector('main'),source=host.firstElementChild;
  const playback=nativePlayback({impl,canvas:source},host);
  playback.capture(100);
  const layer=document.querySelector('.sequence-frame');
  assert.equal(copies,1);assert.equal(impl.progressiveRender,true);
  pending(100);pending(150);assert.equal(layer.style.opacity,'1');assert.equal(playback.busy,true);
  now=180;playback.seek();assert.equal(copies,1,'scrubbing retains the last completed frame');
  // A seek blends the completed destination over 70 ms.
  impl.isRenderingConverged=true;
  pending(200);assert.equal(copies,2);assert.equal(playback.busy,false);
  pending(235);assert.equal(layer.style.opacity,'0.5');
  pending(300);assert.equal(layer.hidden,true);assert.equal(playback.busy,false);
  playback.capture(100);host.dispatchEvent(new window.Event('pointerdown'));
  assert.equal(layer.hidden,true);assert.equal(impl.progressiveRender,true);assert.equal(playback.busy,false);
  playback.capture(100);assert.equal(copies,3);
});

test('federation preserves parent and orphan geometry, overlapping dbIds, shared sequence and independent category state',async t=>{
  const dom=new JSDOM(await readFile(new URL('../web/index.html',import.meta.url),'utf8'));
  const {window}=dom,{document}=window;
  const sources=['architecture','structure'];
  t.mock.method(globalThis,'fetch',async endpoint=>({ok:true,json:async()=>endpoint==='/api/models'?sources.map(id=>({id,label:id})):
    endpoint==='/api/token'?{access_token:'fixture',expires_in:3600}:{name:'Project',version:2,urn:endpoint.split('/').at(-1)}}));
  const rootOffset={x:1000,y:1200,z:0}, models=[],options=[];
  let raf,now=0;
  window.requestAnimationFrame=f=>(raf=f,1);window.cancelAnimationFrame=()=>{raf=null;};
  Object.defineProperty(window.performance,'now',{value:()=>now});
  const tree={
    getRootId:()=>1,getNodeName:id=>({1:'Root',2:'Walls',3:'Panel'})[id],
    enumNodeChildren(id,cb){if(id===1)cb(2);if(id===2)cb(3);},
    enumNodeFragments(id,cb){if(id===2)cb(0);if(id===3)cb(1);}
  };
  function makeModel(id){
    const visible=[true,true,true];
    const list={getCount:()=>3,fragments:{fragId2dbId:[2,3,8]},setVisibility:(frag,on)=>{visible[frag]=on;},
      getWorldBounds(frag,box){const bottom=[-2,1,0][frag];box.min.set(0,0,bottom);box.max.set(2,2,bottom+[4,1,0][frag]);}};
    return {id,visible,getData:()=>({globalOffset:rootOffset}),getFragmentList:()=>list,getObjectTree:cb=>cb(tree),
      getBulkProperties:(ids,_,cb)=>cb(ids.map(dbId=>({dbId,properties:[
        {displayName:'Category',displayValue:dbId===8?'Lines':id==='architecture'?'Walls':'Structural Framing'},
        {displayName:'Type Mark',displayValue:dbId===8?'-':'T1'},
        {displayName:'Type Name',displayValue:dbId===2?'Beam 2':dbId===3?'Beam 10':''},
        {displayName:'Height',displayValue:dbId===2?(id==='architecture'?3048:10):'',units:id==='architecture'?'autodesk.unit.unit:millimeters-1.0.1':'ft'},
        {displayName:'Mark',displayValue:dbId===2?'A-2':(dbId===3 && id==='architecture' || dbId===8 && id==='structure')?'A-10':''}]})))};
  }
  let activeTool,ground=true,background;
  const shading={renderEdges:true,sao:true,antialias:true};
  class Viewer{
    impl={sceneUpdated(){},invalidate(){},renderer:()=>({settings:shading}),
      clearColorTop:{toArray:()=>[1,0,0]},clearColorBottom:{toArray:()=>[0,1,0]},
      setDisplayEdges:value=>{shading.renderEdges=value;},togglePostProcess:value=>{shading.sao=value;},
      isGroundShadowEnabled:()=>ground,toggleGroundShadow:value=>{ground=value;}};
    setActiveNavigationTool(tool){activeTool=tool;}setBackgroundColor(...rgb){background=rgb;}
    start(){return 0;}setGhosting(){}setQualityLevel(){}setGroundShadow(){}setLightPreset(){}fitToView(){}
    async waitForLoadDone(){}async loadDocumentNode(doc,node,opt){options.push(opt);const model=makeModel(doc.id);models.push(model);return model;}
  }
  const view={guid:()=>1,name:()=>'Coordination'};
  const Autodesk={Viewing:{Initializer:(opts,ready)=>opts.getAccessToken(ready),GuiViewer3D:Viewer,
    Document:{load:(urn,cb)=>cb({id:urn.slice(4),getRoot:()=>({search:()=>[view]})})}}};
  Object.assign(globalThis,{window,document,Autodesk});window.Autodesk=Autodesk;
  t.after(()=>{for(const k of ['window','document','Autodesk'])delete globalThis[k];window.close();});
  const append=document.head.append.bind(document.head);
  document.head.append=node=>{append(node);if(node.tagName==='SCRIPT')queueMicrotask(()=>node.onload());};
  const el=id=>document.getElementById(id);
  await import('../web/viewer.js');
  for(let i=0;i<50 && el('forward').disabled;i++)await new Promise(r=>setTimeout(r,5));
  assert.equal(el('forward').disabled,false,el('notice').textContent);
  assert.equal(models.length,2);assert.equal(options[1].globalOffset,rootOffset);
  assert.ok(options.every(o=>o.keepCurrentModels && o.applyRefPoint && o.applyScaling==='m'));
  assert.equal(el('position').textContent,'2 / 2');
  function seek(n){el('timeline').value=n;el('timeline').oninput();}
  function preset(value){el('preset').value=value;el('preset').onchange();}
  seek(0);assert.deepEqual(models.map(m=>m.visible),[[false,false,false],[false,false,false]]);
  assert.equal(el('position').dataset.structuralCount,'0');
  seek(1);assert.deepEqual(models.map(m=>m.visible),[[true,false,true],[true,false,false]]);
  assert.equal(el('position').dataset.structuralCount,'1');
  preset('mark');
  assert.deepEqual(models.map(m=>m.visible),[[true,false,false],[true,false,false]]);
  preset('automatic');
  const walls=document.querySelector('[aria-label="Walls"]');walls.click();seek(2);
  assert.deepEqual(models.map(m=>m.visible),[[false,false,true],[true,true,true]]);
  assert.equal(el('position').dataset.structuralCount,'3');
  preset('mark');
  assert.deepEqual(models[1].visible,[true,false,true]);
  assert.equal(el('position').dataset.structuralCount,'2');
  preset('automatic');
  el('faster').click();assert.equal(el('speed').textContent,'2×');el('slower').click();
  el('back').click();now=3100;raf(now);assert.equal(el('position').textContent,'1 / 2');
  now=6200;raf(now);assert.equal(el('position').textContent,'0 / 2');
  walls.click();el('forward').click();now+=6200;raf(now);
  assert.deepEqual(models.map(m=>m.visible),[[true,true,true],[true,true,true]]);
  assert.equal(el('position').textContent,'2 / 2');
  assert.equal(el('renderer').value,'aps');
  el('pan').click();assert.equal(activeTool,'pan');assert.equal(el('pan').getAttribute('aria-pressed'),'true');
  el('renderer').value='shaded';await el('renderer').onchange();
  assert.equal(shading.renderEdges,false);assert.equal(shading.sao,true);assert.equal(ground,false);
  assert.equal(el('position').textContent,'2 / 2');assert.equal(activeTool,'pan');
  el('renderer').value='aps';await el('renderer').onchange();
  assert.equal(shading.renderEdges,true);assert.equal(shading.sao,true);assert.equal(ground,true);
  assert.deepEqual(background,[255,0,0,0,255,0]);el('orbit').click();assert.equal(activeTool,'orbit');
  preset('mark');assert.equal(el('subtitle').textContent,'4 / 6 elements');
  assert.deepEqual(models.map(m=>m.visible),[[true,true,false],[true,false,true]]);
  assert.equal(el('preset').querySelector('option[value="paired"],option[value="type"]'),null);
  preset('typeName');assert.equal(el('mark').textContent,'Beam 10');
  assert.deepEqual(models.map(m=>m.visible),[[true,true,false],[true,true,false]]);
  preset('height');assert.equal(el('timeline').max,'3');assert.equal(el('mark').textContent,'3.048 m');
  seek(1);assert.deepEqual(models.map(m=>m.visible),[[false,false,true],[false,false,true]]);
  seek(2);assert.deepEqual(models.map(m=>m.visible),[[false,true,true],[false,true,true]]);
  preset('elevation');seek(1);assert.equal(el('mark').textContent,'0–1 m above model base');
  assert.deepEqual(models.map(m=>m.visible),[[true,false,false],[true,false,false]]);
  preset('category');seek(1);assert.equal(el('mark').textContent,'Lines');
  seek(2);assert.equal(el('mark').textContent,'Structural Framing');
  assert.deepEqual(models.map(m=>m.visible),[[false,false,true],[true,true,true]]);
  for(const control of ['back','forward']){
    el(control).click();raf(now-8);
    assert.equal(Number(el('timeline').value),2,'an early refresh cannot move in the opposite direction');
    el(control).click();
  }
});
