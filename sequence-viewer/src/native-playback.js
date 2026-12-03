// Keep the last complete Autodesk frame on screen while the next visibility
// set is drawn. Only the model canvas participates, so the toolbar stays live.
export function nativePlayback(viewer, host) {
  const impl=viewer.impl, source=viewer.canvas;
  const buffered=source && impl.glrenderer?.()?.getContext?.()?.getContextAttributes?.().preserveDrawingBuffer;
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const layers=[];
  const clock=()=>window.performance.now();
  let displayed=null,outgoing=null,blend=null,frame=null,previousProgressive;
  let pending=false,playing=false,navigating=false,navigatedAt=-Infinity;
  let submittedAt=0,readyAt=null,minimumBlend=0,blendStart=0,blendDuration=0,catchupMs=120;
  function clear() {
    if(frame!==null)window.cancelAnimationFrame(frame);
    if(blend){blend.onfinish=null;blend.cancel();blend=null;}
    frame=null;pending=false;displayed=null;outgoing=null;
    for(const layer of layers)layer.canvas.hidden=true;
  }
  function completeFrameMode() {
    // Buffered playback can let APS divide a redraw into short GPU passes:
    // the held image covers all of those passes until convergence.
    if(buffered && !reduced?.matches)return;
    if(previousProgressive===undefined && typeof impl.progressiveRender==='boolean'){
      previousProgressive=impl.progressiveRender;
      if(previousProgressive)impl.toggleProgressive(false);
    }
  }
  function restore() {
    clear();
    if(previousProgressive!==undefined && impl.progressiveRender!==previousProgressive)
      impl.toggleProgressive(previousProgressive);
    previousProgressive=undefined;
  }
  host.addEventListener('pointerdown',()=>{navigating=true;navigatedAt=clock();restore();},true);
  const release=()=>{if(navigating)navigatedAt=clock();navigating=false;};
  window.addEventListener('pointerup',release);window.addEventListener('pointercancel',release);
  window.addEventListener('blur',release);
  host.addEventListener('wheel',()=>{navigatedAt=clock();restore();},{passive:true,capture:true});
  function schedule(){
    if(frame===null)frame=window.requestAnimationFrame(present);
  }
  function newLayer(){
    const canvas=document.createElement('canvas');canvas.className='sequence-frame';
    canvas.hidden=true;canvas.setAttribute('aria-hidden','true');source.after(canvas);
    const layer={canvas,ctx:canvas.getContext('2d',{alpha:false})};
    layers.push(layer);return layer;
  }
  function copyNative(layer){
    const {canvas,ctx}=layer;
    if(canvas.width!==source.width)canvas.width=source.width;
    if(canvas.height!==source.height)canvas.height=source.height;
    ctx.drawImage(source,0,0);
    canvas.style.zIndex='1';canvas.style.opacity='1';canvas.hidden=false;
  }
  function finishBlend(){
    if(blend){blend.onfinish=null;blend.cancel();blend=null;}
    if(outgoing)outgoing.canvas.hidden=true;
    outgoing=null;
    if(pending)schedule();
    else if(!playing)clear();
  }
  function present(now){
    frame=null;
    if(outgoing && !blend){
      const t=Math.min(1,Math.max(0,now-blendStart)/blendDuration);
      outgoing.canvas.style.opacity=String(1-t*t*(3-2*t));
      if(t>=1)finishBlend();
    }
    if(pending){
      const ready=!impl._needsClear && !impl._needsRender && impl.isRenderingConverged!==false;
      if(ready && readyAt===null)readyAt=now;
      if(ready && !outgoing){
        const next=layers.find(l=>l!==displayed) || newLayer();
        if(!next.ctx){clear();return;}
        copyNative(next);outgoing=displayed;displayed=next;pending=false;
        outgoing.canvas.style.zIndex='2';
        // The next APS frame can render behind these two snapshots while
        // the compositor blends them. Match the fade to the measured render
        // time for dense Mark sequences and to the step interval for groups.
        blendDuration=Math.max(minimumBlend,Math.min(320,(readyAt-submittedAt)*.95));
        catchupMs=Math.max(120,Math.min(450,(now-submittedAt)*1.25));
        blendStart=now;
        if(outgoing.canvas.animate){
          blend=outgoing.canvas.animate([{opacity:1},{opacity:0}],{duration:blendDuration,easing:'ease-in-out',fill:'forwards'});
          blend.onfinish=finishBlend;
        }
      }
    }
    if(pending || (outgoing && !blend))schedule();
  }
  function capture(ms) {
    if(navigating || clock()-navigatedAt<180)return;
    completeFrameMode();
    if(!buffered || reduced?.matches || !source.width || !source.height)return;
    if(!displayed){
      displayed=layers[0] || newLayer();
      if(!displayed.ctx){displayed=null;return;}
      copyNative(displayed);
    }
    pending=true;submittedAt=clock();readyAt=null;minimumBlend=ms;schedule();
  }
  return {
    restore,capture,
    begin(){playing=true;},
    finish(){playing=false;if(!pending && !outgoing)clear();},
    get busy(){return pending;},
    get catchupBudget(){return catchupMs;},
    get navigationActive(){return navigating || clock()-navigatedAt<180;},
    seek(){capture(70);}
  };
}
