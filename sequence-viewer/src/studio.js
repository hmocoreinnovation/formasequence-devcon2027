import * as T from 'three';
import {OrbitControls} from 'three/examples/jsm/controls/OrbitControls.js';
import {HDRLoader} from 'three/examples/jsm/loaders/HDRLoader.js';
import {MeshoptSimplifier,simplifyMesh} from './simplify.js';
import skyImage from '../assets/autumn-field-light.hdr';
import skyBackdrop from '../assets/autumn-field-background.jpg';
import {loadSurfaces,projectSurface} from './surfaces.js';
import {appearance,standardMaterial} from './appearance.js';
import {buildRayScene,raySun} from './ray-shadow.js';
import {openStudioCache,packBatch,unpackBatch} from './studio-cache.js';

const revealSeconds=.28;
function program(material,u,receive=false,kind='',surface,traced=false){
  const procedural=receive && ['earth','concrete','asphalt'].includes(kind);
  material.customProgramCacheKey=()=>[receive,traced,traced && kind==='glass',kind==='cladding',
    surface?(surface.paving?'paving':'tiles'):procedural?'terrain':'plain'].join('/');
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,u);
    shader.vertexShader=`attribute float elementSlot;
      uniform sampler2D sequenceData,sweepData;
      uniform float textureWidth,lastStep,clock,settledAt;
      varying float revealEdge;
    `+shader.vertexShader.replace('#include <project_vertex>',`
      #include <project_vertex>
      int slot=int(elementSlot+0.5), width=int(textureWidth);
      ivec2 address=ivec2(slot%width,slot/width);
      vec3 sequence=texelFetch(sequenceData,address,0).rgb;
      float stamp=abs(sequence.y);
      float amount=sequence.x<=lastStep?1.:0.;
      if(stamp>settledAt && sequence.x<1e8)
        amount=clamp(sequence.z+sign(sequence.y)*max(0.,clock-stamp)/${revealSeconds},0.,1.);
      revealEdge=1.;
      if(amount<=0.){revealEdge=-1.;gl_Position=vec4(2.,2.,2.,1.);}
      else if(amount<1.){
        vec4 p=vec4(transformed,1.);
        #ifdef USE_INSTANCING
          p=instanceMatrix*p;
        #endif
        vec4 sweep=texelFetch(sweepData,address,0);
        float along=clamp(dot((modelMatrix*p).xyz,sweep.xyz)+sweep.w,0.,1.);
        revealEdge=smoothstep(0.,1.,amount)-along;
      }
    `);
    shader.fragmentShader='varying float revealEdge;\n'+shader.fragmentShader.replace('#include <clipping_planes_fragment>',
      '#include <clipping_planes_fragment>\nif(revealEdge<0.)discard;');
    if(traced)raySun(shader,u,kind==='glass');
    if(kind==='cladding' && receive){
      // Raised seams on sheet cladding are subpixel in a campus view. Fade
      // those frequencies before sampling so orbiting cannot create moiré.
      shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        vec3 sheetPoint=cameraPosition-vViewPosition*mat3(viewMatrix);
        vec3 sheetFace=normalize(cross(dFdx(sheetPoint),dFdy(sheetPoint)));
        vec3 sheetAxis=abs(sheetFace.y)<.85?normalize(cross(vec3(0,1,0),sheetFace)):vec3(.82,0.,.572);
        float ribCoord=dot(sheetPoint,sheetAxis)/.295;
        float ribWeight=1.-smoothstep(.15,.55,fwidth(ribCoord));
        float ribAngle=ribCoord*6.2831853;
        diffuseColor.rgb*=1.-.055*ribWeight*pow(.5+.5*cos(ribAngle),5.);
      `).replace('#include <normal_fragment_maps>',`
        #include <normal_fragment_maps>
        normal=normalize(normal+mat3(viewMatrix)*sheetAxis*(.13*sin(ribAngle)*ribWeight));
      `);
    }
    if(surface)projectSurface(shader,surface);
    else if(receive && (kind==='earth' || kind==='concrete' || kind==='asphalt')){
      shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        vec3 surfacePoint=cameraPosition-vViewPosition*mat3(viewMatrix);
        vec2 p=surfacePoint.xz;
        float broad=.5*sin(p.x*.19+p.y*.09)+.5*sin(p.y*.25-p.x*.12);
        float fine=sin(p.x*5.1+sin(p.y*2.3))*sin(p.y*4.8+p.x*.9);
        float coverage=clamp(1.-length(fwidth(p))*1.5,0.,1.);
        diffuseColor.rgb*=1.+broad*0.045+fine*0.045*coverage;
      `);
    }
  };
}
function meshData(geo,enumerator,mode){
  const p=[],uv=[],index=[],seen=new Map(),attr=geo.attributes?.uv, stride=geo.vbstride;
  function vertex(v,i){
    if(Number.isInteger(i) && seen.has(i))return seen.get(i);
    const n=p.length/3;p.push(v.x,v.y,v.z);if(Number.isInteger(i))seen.set(i,n);
    if(attr && Number.isInteger(i)){
      if(geo.vb && Number.isInteger(attr.itemOffset)){const start=i*stride+attr.itemOffset;uv.push(geo.vb[start],geo.vb[start+1]);}
      else if(attr.array)uv.push(attr.array[i*attr.itemSize],attr.array[i*attr.itemSize+1]);
    }
    return n;
  }
  if(mode==='mesh')enumerator.enumMeshTriangles(geo,(a,b,c,ia,ib,ic)=>index.push(vertex(a,ia),vertex(b,ib),vertex(c,ic)));
  else if(mode==='line')enumerator.enumMeshLines(geo,(a,b,ia,ib)=>index.push(vertex(a,ia),vertex(b,ib)));
  else enumerator.enumMeshVertices(geo,(a,n,tex,i)=>index.push(vertex(a,i)));
  if(!index.length)throw Error('A published '+mode+' primitive could not be converted.');
  return {p,index,uv};
}
const nextTask=()=>new Promise(resolve=>setTimeout(resolve,0));
export async function createStudio(host,viewer,sources,world,report,prefetched,skipCache=false){
  const renderer=new T.WebGLRenderer({antialias:true,powerPreference:'high-performance'});
  let shaderFault=false;
  renderer.debug.onShaderError=(gl,program,vs,fs)=>{shaderFault=true;console.error('Daylight shader failed',gl.getShaderInfoLog(vs),gl.getShaderInfoLog(fs));};
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1,1.5));
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFShadowMap;renderer.shadowMap.autoUpdate=false;
  renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=.96;
  host.append(renderer.domElement);
  const scene=new T.Scene(),building=new T.Group();scene.add(building);
  const camera=new T.PerspectiveCamera(47,1,.1,10000),controls=new OrbitControls(camera,renderer.domElement);
  const clock=()=>performance.now()/1000;
  const width=Math.min(1024,Math.max(1,world.items.length)),height=Math.ceil(world.items.length/width) || 1;
  const seq=new Float32Array(width*height*4),axes=new Float32Array(seq.length);
  world.items.forEach(item=>{seq[item.slot*4]=item.rank;});
  const tex=new T.DataTexture(seq,width,height,T.RGBAFormat,T.FloatType);tex.needsUpdate=true;
  const sweep=new T.DataTexture(axes,width,height,T.RGBAFormat,T.FloatType);
  const u={sequenceData:{value:tex},sweepData:{value:sweep},textureWidth:{value:width},lastStep:{value:world.steps.length},clock:{value:0},settledAt:{value:0},
    rayNodes:{value:null},rayTriangles:{value:null},rayInstances:{value:null},rayRoot:{value:0},rayBias:{value:.018},rayActive:{value:false},rayMix:{value:0},raySunDirection:{value:new T.Vector3()}};
  const depth=new T.MeshDepthMaterial({depthPacking:T.RGBADepthPacking,side:T.DoubleSide});program(depth,u);
  const materials=new Map(),maps=new Map(),geometries=new Set(),lods=[],rayMaterials=new Map();
  const point=new T.Vector3(),normal=new T.Vector3(),normalMatrix=new T.Matrix3(),worldMatrix=new T.Matrix4();
  let frame=null,refine=null,until=0,observer,ray,environment,floorMaterial,disposed=false,playing=false,active=false,rayReady=false;
  let radius=1,fast=false,lastMove=0,gesture=false,rayStart=0,rayFrom=0,rayTarget=0;
  let lightingStatus='Refining ray-traced lighting…';
  const gl=renderer.getContext();
  let fence=null,startRayCompile=null,resumeRayCompile=null;
  const fullRatio=renderer.getPixelRatio(),drawBatches=[],leavingBatches=[];
  function cullBatches(rank){
    for(const {obj,ranks} of drawBatches){
      obj.visible=ranks[0]<=rank;
      if(obj.isInstancedMesh){
        let low=0,high=ranks.length;
        while(low<high){const mid=(low+high)>>>1;if(ranks[mid]<=rank)low=mid+1;else high=mid;}
        obj.count=low;
      }
    }
  }
  function detail(low){
    if(fast===low)return;
    fast=low;
    const orbitRatio=Math.sqrt(850000/Math.max(1,host.clientWidth*host.clientHeight));
    renderer.setPixelRatio(low?Math.min(fullRatio,.85,orbitRatio):fullRatio);
    for(const entry of lods)entry.geometry.setIndex(low?entry.coarse:entry.full);
  }
  function render(){
    frame=null;if(disposed)return;
    if(fence){
      if(gl.clientWaitSync(fence,0,0)===gl.TIMEOUT_EXPIRED){schedule();return;}
      gl.deleteSync(fence);fence=null;
    }
    camera.near=Math.max(.035,Math.min(25,camera.position.distanceTo(controls.target)*.024));
    camera.updateProjectionMatrix();
    u.clock.value=clock();
    if(until){
      renderer.shadowMap.needsUpdate=true;
      if(u.clock.value>=until)until=0;
    }
    if(leavingBatches.length){
      while(leavingBatches.length && leavingBatches[0].end<=u.clock.value)leavingBatches.shift();
      cullBatches(leavingBatches.reduce((peak,b)=>Math.max(peak,b.rank),u.lastStep.value));
    }
    if(rayStart){
      const duration=rayTarget>0 ? .30 : .12;
      const t=Math.min(1,(u.clock.value-rayStart)/duration);
      u.rayMix.value=T.MathUtils.lerp(rayFrom,rayTarget,t*t*(3-2*t));
      if(t===1){rayStart=0;u.rayActive.value=rayTarget>0;}
    }
    renderer.render(scene,camera);
    // Allow only one expensive refinement on the GPU queue. Switching to
    // APS should never have to drain several full-campus ray frames.
    if(!fast || u.rayActive.value){fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);gl.flush();}
    if(until || rayStart)schedule();
  }
  function schedule(){if(active && !disposed && frame===null)frame=requestAnimationFrame(render);}
  function fadeRays(target){
    if(target===rayTarget)return;
    rayFrom=u.rayMix.value;rayTarget=target;rayStart=clock();
    u.rayActive.value=Boolean(ray && (rayFrom || target));schedule();
  }
  function interact(){
    if(!active)return;
    detail(true);fadeRays(0);clearTimeout(refine);
    schedule();
    if(!playing && !gesture)refine=setTimeout(()=>{
      detail(false);schedule();
      if(resumeRayCompile){resumeRayCompile();resumeRayCompile=null;}
      if(startRayCompile){startRayCompile();startRayCompile=null;}
      refine=setTimeout(()=>{if(rayReady)fadeRays(1);},350);
    },650);
  }
  function dispose(){
    disposed=true;cancelAnimationFrame(frame);clearTimeout(refine);observer?.disconnect();controls.dispose();
    if(fence)gl.deleteSync(fence);
    if(resumeRayCompile)resumeRayCompile();
    geometries.forEach(g=>g.dispose());materials.forEach(m=>m.dispose());maps.forEach(m=>m.dispose());
    rayMaterials.forEach(m=>m.dispose());
    scene.traverse(obj=>{if(obj.isInstancedMesh)obj.dispose();obj.shadow?.dispose();});
    ray?.dispose();environment?.dispose();floorMaterial?.dispose();
    depth.dispose();tex.dispose();sweep.dispose();renderer.dispose();renderer.forceContextLoss();renderer.domElement.remove();
  }
  let worker,workerUrl,cache,restoring=false;
  function stopWorker(){
    worker?.terminate?.();
    if(workerUrl){URL.revokeObjectURL(workerUrl);workerUrl=null;}
  }
  async function simplify(data){
    if(data.index.length<6000 || typeof Worker==='undefined' || worker===false)
      return simplifyMesh(Uint32Array.from(data.index),Float32Array.from(data.p));
    try{
      if(!worker){
        workerUrl=URL.createObjectURL(new Blob([MESH_WORKER_SOURCE],{type:'text/javascript'}));
        worker=new Worker(workerUrl);
      }
      const indices=Uint32Array.from(data.index),positions=Float32Array.from(data.p);
      return await new Promise((resolve,reject)=>{
        worker.onmessage=({data:result})=>result.error?reject(Error(result.error)):resolve(result);
        worker.onerror=reject;
        worker.postMessage({indices,positions},[indices.buffer,positions.buffer]);
      });
    }catch{
      stopWorker();worker=false;
      return simplifyMesh(Uint32Array.from(data.index),Float32Array.from(data.p));
    }
  }
  try{
    const up=viewer.navigation.getWorldUpVector();
    const rotation=new T.Matrix4().makeRotationFromQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(up.x,up.y,up.z).normalize(),new T.Vector3(0,1,0)));
    const all=new T.Box3();
    for(const source of sources){
      const box=source.model.getBoundingBox();all.expandByPoint(box.min);all.expandByPoint(box.max);
    }
    const center=all.getCenter(new T.Vector3());
    const rebase=rotation.multiply(new T.Matrix4().makeTranslation(-center.x,-center.y,-center.z));
    const groups=new Map(),cached=new Map(),core=new T.Box3(),bounds=new T.Box3();
    cache=await openStudioCache(sources,world,rebase).catch(()=>null);
    let saved=await prefetched;
    prefetched=null;
    if(saved?.[0]?.signature!==cache?.signature)saved=null;
    if(!saved && !skipCache)saved=await cache?.read().catch(()=>null);
    const header=saved?.[0];
    const surfaces=await loadSurfaces(renderer,maps),palette=[],samples=[];
    function finishLabel(source,item){
      return [item.category,source.tree.getNodeName(item.dbId),source.tree.getNodeName(source.tree.getNodeParentId(item.dbId)),item.finishLabel].join(' ');
    }
    function materialFor(mode,look,sample){
      const key=mode+'/'+look.key;
      if(materials.has(key))return materials.get(key);
      const material=mode==='mesh'?standardMaterial(look):mode==='line'?new T.LineBasicMaterial({vertexColors:true}):new T.PointsMaterial({vertexColors:true,size:.12});
      const surface=mode==='mesh' && !material.map?surfaces.get(look.type):null;
      program(material,u,mode==='mesh',look.type,surface);
      material.userData.cacheIndex=palette.length;palette.push(material);samples.push(sample);
      if(mode==='mesh'){
        const traced=material.clone();program(traced,u,true,look.type,surface,true);
        rayMaterials.set(material,traced);
      }
      materials.set(key,material);return material;
    }
    let fragCount=0;
    report('Preparing federated geometry…');
    for(const source of header?[]:sources){
      const list=source.model.getFragmentList();
      let checkpoint=performance.now();
      for(const item of source.records.values()){
        if(performance.now()-checkpoint>12){await nextTask();checkpoint=performance.now();}
        const label=finishLabel(source,item);
        for(const frag of item.fragments){
          const proxy=viewer.impl.getRenderProxy(source.model,frag),geo=proxy?.geometry;
          if(!geo)throw Error(source.label+' fragment '+frag+' is unavailable for conversion.');
          const mode=(geo.isPoints || proxy.isPoints)?'point':(geo.isLines || geo.isWideLines || proxy.isLine)?'line':'mesh';
          const look=appearance(proxy.material,label,maps);
          const geomKey=source.id+'/'+list.getGeometryId(frag);
          const key=geomKey+'/'+mode+'/'+look.key;
          if(!groups.has(key))groups.set(key,{geo,geomKey,look,mode,sample:[mode,item.slot,frag],instances:[]});
          list.getWorldMatrix(frag,worldMatrix);
          const transform=worldMatrix.clone().premultiply(rebase);
          groups.get(key).instances.push({slot:item.slot,transform,color:look.tint,focus:/^(walls|roofs|structural columns|structural framing)$/i.test(item.category)});
          fragCount++;
        }
      }
      await nextTask();
    }
    const enumerator=Autodesk.Viewing.Private.VertexEnumerator,rayBuilder=buildRayScene();
    // Trace the highest-reuse meshes first. Dense one-off details still cast
    // filtered sun shadows and retain their complete visible tessellation.
    const estimate=group=>group.geo.ib?.length || group.geo.index?.array?.length || group.geo.attributes?.index?.array?.length || 0;
    const orderedGroups=[...groups.values()].sort((a,b)=>(estimate(a)/a.instances.length)-(estimate(b)/b.instances.length));
    let rayTriangles=0,rayFrags=0;
    const bins=new Map(),localBox=new T.Box3(),placedBox=new T.Box3(),slotBounds=[];
    if(MeshoptSimplifier.supported)await MeshoptSimplifier.ready;
    let processed=0,yielded=performance.now(),triCount=0,movingTris=0;
    function addLod(g,indices){
      if(indices && indices.length<g.index.count){
        const type=g.attributes.position.count>65535?T.Uint32BufferAttribute:T.Uint16BufferAttribute;
        lods.push({geometry:g,full:g.index,coarse:new type(indices,1)});
      }
    }
    function add(obj,casts){
      obj.receiveShadow=obj.isMesh;obj.castShadow=Boolean(obj.isMesh && casts);obj.customDepthMaterial=depth;
      geometries.add(obj.geometry);building.add(obj);
    }
    function flush(bin){
      if(!bin || !bin.index.length)return;
      const g=new T.BufferGeometry();
      g.setAttribute('position',new T.Float32BufferAttribute(bin.pos,3));g.setAttribute('color',new T.Float32BufferAttribute(bin.colors,3));
      g.setAttribute('elementSlot',new T.Float32BufferAttribute(bin.slots,1));
      if(bin.normals.length)g.setAttribute('normal',new T.Float32BufferAttribute(bin.normals,3));
      if(bin.uv.length)g.setAttribute('uv',new T.Float32BufferAttribute(bin.uv,2));
      g.setIndex(bin.index);
      addLod(g,bin.coarse);
      const obj=bin.mode==='mesh'?new T.Mesh(g,bin.material):bin.mode==='line'?new T.LineSegments(g,bin.material):new T.Points(g,bin.material);
      let minimum=Infinity;for(const slot of bin.slots)minimum=Math.min(minimum,world.items[slot].rank);
      drawBatches.push({obj,ranks:[minimum],slots:[...new Set(bin.slots)]});
      add(obj,!bin.material.transparent);
      bin.pos=[];bin.colors=[];bin.slots=[];bin.normals=[];bin.uv=[];bin.index=[];bin.coarse=[];
    }
    for(const {geo,geomKey,look,mode,sample,instances} of orderedGroups){
      const dataKey=geomKey+'/'+mode;
      if(!cached.has(dataKey))cached.set(dataKey,meshData(geo,enumerator,mode));
      const data=cached.get(dataKey),{p,index,uv}=data;
      if(!data.coarse){
        data.coarse=index;data.motion=index;
        if(mode==='mesh' && index.length>=240 && MeshoptSimplifier.supported){
          Object.assign(data,await simplify(data));
        }else if(mode==='mesh' && index.length>=72 && MeshoptSimplifier.supported){
          const count=Math.max(18,Math.floor(index.length*.36/3)*3);
          const [lighter]=MeshoptSimplifier.simplify(Uint32Array.from(index),Float32Array.from(p),3,count,.05,['Permissive']);
          if(lighter.length>=3 && lighter.length<index.length)data.motion=lighter;
        }
      }
      const materialKey=mode+'/'+look.key;
      const material=materialFor(mode,look,sample);
      localBox.setFromArray(p);
      instances.forEach(entry=>{placedBox.copy(localBox).applyMatrix4(entry.transform);bounds.union(placedBox);if(entry.focus){core.union(placedBox);}
        (slotBounds[entry.slot]??=new T.Box3()).union(placedBox);
      });
      const g=new T.BufferGeometry();g.setAttribute('position',new T.Float32BufferAttribute(p,3));g.setIndex(index);
      if(uv.length===p.length/3*2)g.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
      if(mode==='mesh'){
        g.computeVertexNormals();
        const rayIndex=index.length>1200?data.coarse:index;
        if(!material.transparent && rayTriangles+rayIndex.length/3<=1100000){
          rayBuilder.add(p,rayIndex,instances);rayTriangles+=rayIndex.length/3;rayFrags+=instances.length;
        }
        triCount+=index.length/3*instances.length;movingTris+=data.motion.length/3*instances.length;
      }
      if(mode==='mesh' && instances.length>=4 && instances.every(x=>x.transform.determinant()>0)){
        instances.sort((a,b)=>world.items[a.slot].rank-world.items[b.slot].rank);
        addLod(g,data.motion);
        g.setAttribute('elementSlot',new T.InstancedBufferAttribute(Float32Array.from(instances,e=>e.slot),1));
        g.setAttribute('color',new T.Uint8BufferAttribute(new Uint8Array(p.length).fill(255),3,true));
        const mesh=new T.InstancedMesh(g,material,instances.length);
        instances.forEach((e,i)=>{mesh.setMatrixAt(i,e.transform);mesh.setColorAt(i,e.color);});
        mesh.computeBoundingSphere();add(mesh,!material.transparent);
        drawBatches.push({obj:mesh,ranks:instances.map(entry=>world.items[entry.slot].rank),slots:instances.map(e=>e.slot)});
      }else{
        if(!bins.has(materialKey))bins.set(materialKey,{mode,material,pos:[],colors:[],normals:[],uv:[],slots:[],index:[],coarse:[]});
        const bin=bins.get(materialKey),normals=g.attributes.normal;
        for(const {slot,transform,color} of instances){
          if(bin.pos.length>150000)flush(bin);
          const base=bin.pos.length/3;
          normalMatrix.getNormalMatrix(transform);
          for(let i=0;i<p.length;i+=3){
            point.fromArray(p,i).applyMatrix4(transform);bin.pos.push(point.x,point.y,point.z);
            bin.colors.push(color.r,color.g,color.b);bin.slots.push(slot);
            if(normals){normal.fromBufferAttribute(normals,i/3).applyNormalMatrix(normalMatrix);bin.normals.push(normal.x,normal.y,normal.z);}
            if(material.map)bin.uv.push(uv[2*i/3]||0,uv[2*i/3+1]||0);
          }
          if(mode==='mesh' && transform.determinant()<0){
            for(let i=0;i<index.length;i+=3)bin.index.push(base+index[i],base+index[i+2],base+index[i+1]);
            for(let i=0;i<data.motion.length;i+=3)bin.coarse.push(base+data.motion[i],base+data.motion[i+2],base+data.motion[i+1]);
          }else for(const i of index)bin.index.push(base+i);
          if(mode!=='mesh' || transform.determinant()>=0)for(const i of data.motion)bin.coarse.push(base+i);
        }
        g.dispose();
      }
      processed++;
      if(performance.now()-yielded>12){report('Preparing materials and shadow geometry · '+Math.round(100*processed/groups.size)+'%');await nextTask();yielded=performance.now();}
    }
    stopWorker();
    for(const bin of bins.values())flush(bin);
    // A shared sweep across all fragments of an element keeps adjacent parts
    // aligned. Tall members grow upwards; slabs and terrain extend in plan.
    slotBounds.forEach((box,slot)=>{
      const span=box.getSize(point);
      const axis=span.y>=Math.max(span.x,span.z)*.55?'y':span.x>=span.z?'x':'z';
      const scale=1/Math.max(.001,span[axis]);
      axes[slot*4+{x:0,y:1,z:2}[axis]]=scale;
      axes[slot*4+3]=-box.min[axis]*scale;
    });
    slotBounds.length=0;sweep.needsUpdate=true;
    cached.clear();groups.clear();
    if(header){
      restoring=true;
      report('Opening prepared Realistic geometry…');
      const restored=header.samples.map(([mode,slot,frag])=>{
        const item=world.items[slot],source=item.source,proxy=viewer.impl.getRenderProxy(source.model,frag);
        return materialFor(mode,appearance(proxy.material,finishLabel(source,item),maps),[mode,slot,frag]);
      });
      axes.set(header.axes);
      core.min.fromArray(header.core,0);core.max.fromArray(header.core,3);
      bounds.min.fromArray(header.bounds,0);bounds.max.fromArray(header.bounds,3);
      [fragCount,triCount,movingTris,rayFrags]=header.counts;
      for(let i=0;i<header.batchCount;i++){
        const data=saved[i+1],batch=unpackBatch(data,restored[data.material]),g=batch.obj.geometry;
        if(data.coarse)lods.push({geometry:g,full:g.index,coarse:new T.BufferAttribute(data.coarse,1)});
        drawBatches.push(batch);add(batch.obj,!batch.obj.material.transparent);
        if(performance.now()-yielded>12){await nextTask();yielded=performance.now();}
      }
      const textures=saved.slice(1+header.batchCount).map(image=>{
        const t=new T.DataTexture(image.data,image.width,image.height,T.RGBAFormat,T.FloatType);
        t.needsUpdate=true;return t;
      });
      ray={root:header.rayRoot,textures,dispose:()=>textures.forEach(t=>t.dispose())};
      saved=null;cache.close();restoring=false;
    }
    if(bounds.isEmpty())throw Error('No published geometry.');
    if(core.isEmpty())core.copy(bounds);
    report('Building the federated ray index…');await nextTask();
    ray??=rayBuilder.finish(renderer.capabilities.maxTextureSize);
    [u.rayNodes.value,u.rayTriangles.value,u.rayInstances.value]=ray.textures;u.rayRoot.value=ray.root;
    if(cache && !header){
      const lodByGeometry=new Map(lods.map(l=>[l.geometry,l])),batchCount=drawBatches.length;
      const metadata={samples,axes,core:[...core.min.toArray(),...core.max.toArray()],bounds:[...bounds.min.toArray(),...bounds.max.toArray()],
        counts:[fragCount,triCount,movingTris,rayFrags],batchCount,rayRoot:ray.root};
      try{
        cache.write(metadata,batchCount+ray.textures.length,i=>i<batchCount
          ?packBatch(drawBatches[i],lodByGeometry.get(drawBatches[i].obj.geometry)):ray.textures[i-batchCount].image);
      }catch{cache.close();}
    }
    const size=core.getSize(new T.Vector3()),target=core.getCenter(new T.Vector3());
    radius=size.length()/2;const overall=bounds.getSize(new T.Vector3()).length()/2;
    u.rayBias.value=Math.max(.001,Math.min(.018,radius*.000035));
    report('Preparing the photographic sky…');await nextTask();
    const hdr=new HDRLoader().parse(skyImage.buffer);
    const panorama=new T.DataTexture(hdr.data,hdr.width,hdr.height,T.RGBAFormat,hdr.type);
    Object.assign(panorama,{mapping:T.EquirectangularReflectionMapping,colorSpace:hdr.colorSpace,minFilter:hdr.minFilter,magFilter:hdr.magFilter,flipY:true,needsUpdate:true});
    maps.set('sky',panorama);
    const backdrop=await new T.TextureLoader().loadAsync(skyBackdrop);
    backdrop.mapping=T.EquirectangularReflectionMapping;backdrop.colorSpace=T.SRGBColorSpace;
    maps.set('photographic-backdrop',backdrop);
    scene.background=backdrop;scene.backgroundRotation.y=-1.03;
    // The directional light models the solar disc. Cap it in the indirect
    // probe so it cannot light the shadow side of walls a second time.
    const indirect=new T.DataTexture(hdr.data.slice(),hdr.width,hdr.height,T.RGBAFormat,hdr.type);
    Object.assign(indirect,{mapping:panorama.mapping,colorSpace:panorama.colorSpace,minFilter:panorama.minFilter,magFilter:panorama.magFilter,flipY:true});
    const cap=T.DataUtils.toHalfFloat(8);
    for(let j=0;j<indirect.image.data.length;j+=4)for(let k=0;k<3;k++)indirect.image.data[j+k]=Math.min(cap,indirect.image.data[j+k]);
    indirect.needsUpdate=true;
    const gen=new T.PMREMGenerator(renderer);environment=gen.fromEquirectangular(indirect);gen.dispose();indirect.dispose();
    scene.environment=environment.texture;scene.environmentRotation.y=scene.backgroundRotation.y;scene.environmentIntensity=.83;
    // Solar disc measured from the Autumn Field HDR panorama.
    const azimuth=T.MathUtils.degToRad(36.2)-scene.backgroundRotation.y,elevation=T.MathUtils.degToRad(29.0);
    const sunDir=new T.Vector3(Math.cos(elevation)*Math.cos(azimuth),Math.sin(elevation),Math.cos(elevation)*Math.sin(azimuth));
    u.raySunDirection.value.copy(sunDir);
    scene.add(new T.HemisphereLight(0xc7d9ff,0x95816c,.43));
    const sun=new T.DirectionalLight(0xffe0b9,2.72);
    sun.position.copy(target).addScaledVector(sunDir,radius*3);sun.target.position.copy(target);scene.add(sun,sun.target);sun.castShadow=true;
    const shadowSize=Math.min(3072,renderer.capabilities.maxTextureSize);
    // Scale the receiver offset to one shadow texel at the campus extent.
    sun.shadow.mapSize.set(shadowSize,shadowSize);sun.shadow.normalBias=radius*2.24/shadowSize*.72;sun.shadow.bias=-.00065;sun.shadow.radius=1.3;
    Object.assign(sun.shadow.camera,{left:-radius*1.12,right:radius*1.12,top:radius*1.12,bottom:-radius*1.12,near:radius*.45,far:radius*5.6});
    sun.shadow.camera.updateProjectionMatrix();renderer.shadowMap.needsUpdate=true;
    floorMaterial=new T.MeshStandardMaterial({color:0x837d57,roughness:1,metalness:0,transparent:true,depthWrite:false});
    floorMaterial.onBeforeCompile=shader=>{
      projectSurface(shader,surfaces.get('vegetation'));
      shader.fragmentShader=shader.fragmentShader.replace('#include <opaque_fragment>',`
        diffuseColor.a*=1.-smoothstep(${(overall*.67).toFixed(2)},${(overall*1.85).toFixed(2)},length(wp.xz));
        #include <opaque_fragment>`);
    };
    const plane=new T.Mesh(new T.PlaneGeometry(overall*9,overall*9),floorMaterial);geometries.add(plane.geometry);
    plane.rotation.x=-Math.PI/2;plane.position.set(target.x,bounds.min.y-.12,target.z);plane.receiveShadow=true;scene.add(plane);
    scene.fog=new T.FogExp2(0xc4c9c8,.42/Math.max(overall,radius));
    const direction=new T.Vector3(.98,.33,.55).normalize();
    camera.position.copy(target).addScaledVector(direction,radius*3);camera.lookAt(target);camera.updateMatrixWorld();
    controls.target.copy(target);controls.zoomToCursor=true;controls.maxPolarAngle=Math.PI*.495;controls.minDistance=.7;controls.maxDistance=overall*3.7;
    camera.near=Math.max(.07,radius*.00055);camera.far=overall*35;
    let lastWidth=0,lastHeight=0;
    function resize(){
      const w=Math.max(1,host.clientWidth),h=Math.max(1,host.clientHeight);
      if(w===lastWidth && h===lastHeight)return;
      lastWidth=w;lastHeight=h;camera.aspect=w/h;
      camera.updateProjectionMatrix();renderer.setSize(w,h,false);interact();
    }
    controls.target.copy(viewer.navigation.getTarget()).applyMatrix4(rebase);
    camera.position.copy(viewer.navigation.getPosition()).applyMatrix4(rebase);
    camera.fov=viewer.navigation.getVerticalFov();controls.update();controls.saveState();
    controls.addEventListener('start',()=>{gesture=true;interact();});
    controls.addEventListener('change',interact);
    controls.addEventListener('end',()=>{gesture=false;interact();});
    resize();observer=new ResizeObserver(()=>{if(active && host.clientWidth)resize();});observer.observe(host);
    const debug=gl.getExtension('WEBGL_debug_renderer_info');
    const device=debug?gl.getParameter(debug.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
    const family=/NVIDIA|Intel|AMD|Radeon|Apple|SwiftShader|llvmpipe/i.exec(device)?.[0];
    const gpuLabel=family || 'WebGL 2';
    const rendererLabel='Three.js · WebGL 2 · ray-traced sunlight and indirect diffuse lighting · '+(/or similar/i.test(device)?gpuLabel+' (browser reports an adapter family)':device)+' · '+fragCount.toLocaleString()+' published fragments · '+Math.round(triCount).toLocaleString()+' triangles · '+Math.round(movingTris).toLocaleString()+' interactive triangles · '+rayFrags.toLocaleString()+' ray-traced fragments';
    console.info(rendererLabel);
    report('Preparing Realistic lighting…');await nextTask();
    detail(true);await renderer.compileAsync(scene,camera);
    report('Preparing the first Realistic frame…');await nextTask();render();
    if(shaderFault)throw Error('This browser could not compile the daylight shaders.');
    // Keep the rasterized sky, physical materials and sun shadows interactive
    // while the driver compiles the much heavier ray-tracing permutations.
    async function prepareRays(){
      const variants=new Set();
      for(const obj of building.children){
        const traced=rayMaterials.get(obj.material);
        if(!traced)continue;
        const signature=traced.id+'/'+Boolean(obj.isInstancedMesh);
        if(variants.has(signature))continue;
        variants.add(signature);
        if(!active || gesture || playing)await new Promise(resolve=>{resumeRayCompile=resolve;});
        if(disposed)return;
        const probe=new T.Mesh(obj.geometry,traced);
        if(obj.isInstancedMesh){probe.isInstancedMesh=true;probe.instanceColor=obj.instanceColor;probe.morphTexture=obj.morphTexture;}
        await renderer.compileAsync(probe,camera,scene);
        if(disposed)return;
        if(shaderFault)throw Error('Ray lighting shader did not compile.');
        await nextTask();
      }
      for(const obj of building.children)if(rayMaterials.has(obj.material))obj.material=rayMaterials.get(obj.material);
      rayReady=true;lightingStatus='';if(active){report('');if(!playing && !gesture)fadeRays(1);}
    }
    startRayCompile=()=>prepareRays().catch(e=>{
      lightingStatus='Sun shadows active · ray lighting unavailable';
      if(active)report(lightingStatus);
      console.warn('Realistic ray lighting',e);
    });
    return {
      dispose,rendererLabel,gpuLabel,
      get lightingStatus(){return lightingStatus;},
      setNavigation(mode){
        const pan=mode==='pan';
        controls.mouseButtons.LEFT=pan?T.MOUSE.PAN:T.MOUSE.ROTATE;
        controls.mouseButtons.RIGHT=pan?T.MOUSE.ROTATE:T.MOUSE.PAN;
        controls.touches.ONE=pan?T.TOUCH.PAN:T.TOUCH.ROTATE;
      },
      getPose(){
        const inverse=rebase.clone().invert();
        return {eye:camera.position.clone().applyMatrix4(inverse),target:controls.target.clone().applyMatrix4(inverse),
          up:new T.Vector3().setFromMatrixColumn(camera.matrixWorld,1).transformDirection(inverse),fov:camera.fov};
      },
      setPose(pose){
        if(!pose)return;
        controls.target.copy(pose.target).applyMatrix4(rebase);
        camera.position.copy(pose.eye).applyMatrix4(rebase);camera.fov=pose.fov;
        camera.updateProjectionMatrix();controls.update();
      },
      suspend(){
        active=false;playing=false;gesture=false;until=0;clearTimeout(refine);cancelAnimationFrame(frame);frame=null;
      },
      resume(){
        active=true;resize();interact();
        if(frame!==null)cancelAnimationFrame(frame);
        render();
      },
      resetSequence(next,enabled){
        playing=false;until=0;u.settledAt.value=clock();u.lastStep.value=next;
        leavingBatches.length=0;seq.fill(0);
        for(const item of world.items)seq[item.slot*4]=enabled(item)?item.rank:1e9;
        for(const batch of drawBatches){
          // A draw prefix may contain hidden instances; the shader masks those.
          // Suffix minima keep that prefix correct under every ordering without
          // copying any instance matrices, mesh indices, or BVH geometry.
          let minimum=Infinity;
          for(let i=batch.slots.length-1;i>=0;i--){
            minimum=Math.min(minimum,world.items[batch.slots[i]].rank);
            if(batch.obj.isInstancedMesh)batch.ranks[i]=minimum;
          }
          batch.ranks[0]=minimum;
        }
        cullBatches(next);tex.needsUpdate=true;renderer.shadowMap.needsUpdate=true;interact();
      },
      beginPlayback(){playing=true;lastMove=clock();interact();},
      settle(){if(!playing)return;playing=false;interact();},
      move(previous,next,animated){
        playing=animated;
        const now=clock();u.lastStep.value=next;
        if(animated && !window.matchMedia('(prefers-reduced-motion: reduce)').matches){
          const span=Math.min(.06,now-lastMove),delta=next-previous,sign=Math.sign(delta);
          for(let i=Math.min(previous,next);i<Math.max(previous,next);i++){
            const stamp=now-(1.-(i+.5-previous)/delta)*span;
            for(const slot of world.steps[i].ids){
              const k=slot*4,old=seq[k+1];
              // A direction change can catch an element midway through its
              // reveal. Continue from its current fraction in either direction.
              const inFlight=Math.abs(old)>u.settledAt.value && now-Math.abs(old)<revealSeconds;
              const from=inFlight?T.MathUtils.clamp(seq[k+2]+Math.sign(old)*(now-Math.abs(old))/revealSeconds,0,1):sign>0?0:1;
              seq[k+1]=sign*(inFlight?now:stamp);seq[k+2]=from;
            }
          }
          tex.needsUpdate=true;until=now+revealSeconds+.002;
          if(sign<0)leavingBatches.push({rank:previous,end:until});
        }else{
          leavingBatches.length=0;until=0;u.settledAt.value=now;
        }
        cullBatches(leavingBatches.reduce((peak,b)=>Math.max(peak,b.rank),next));
        lastMove=now;
        renderer.shadowMap.needsUpdate=true;
        interact();
      },
      setVisible(items,enabled){
        for(const item of items)seq[item.slot*4]=enabled(item)?item.rank:1e9;
        tex.needsUpdate=true;renderer.shadowMap.needsUpdate=true;interact();
      }
    };
  }catch(error){
    stopWorker();cache?.close();dispose();
    if(restoring)return createStudio(host,viewer,sources,world,report,null,true);
    throw error;
  }
}
