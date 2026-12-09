(function(global){
  'use strict';
  // The widget lives on the server this script came from, which may be another
  // origin than the booking page that loads it.
  const script=document.currentScript,home=script && script.src ? new URL(script.src).origin : location.origin;
  global.SightCheck={create:function(options){
    if(!options || !options.container || !options.publicationId)throw new Error('container와 publicationId가 필요합니다.');
    const base=new URL(options.baseUrl || home),origin=base.origin,frame=document.createElement('iframe');
    frame.src=new URL('/viewer.html?publication='+encodeURIComponent(options.publicationId),base).href;
    // Starts at the empty-state height; the widget reports its real height with `resize`.
    frame.title='좌석 시야 미리보기';frame.style.cssText='display:block;width:100%;height:312px;border:0;';
    frame.setAttribute('loading','lazy');frame.setAttribute('referrerpolicy','strict-origin-when-cross-origin');
    options.container.append(frame);
    let ready=false,pending;
    const send=selection=>{if(ready)frame.contentWindow.postMessage({namespace:'sightcheck',version:1,type:'select-seat',publicationId:options.publicationId,...selection},origin);else pending=selection;};
    const receive=event=>{
      const data=event.data;
      if(event.source!==frame.contentWindow || event.origin!==origin || !data || data.namespace!=='sightcheck' || data.version!==1 || data.publicationId!==options.publicationId)return;
      if(data.type==='ready'){ready=true;if(pending){send(pending);pending=undefined;}}
      if(data.type==='unavailable')ready=false;
      if(data.type==='resize' && Number.isFinite(data.height))frame.style.height=Math.min(Math.max(Math.ceil(data.height),200),1200)+'px';
      if(typeof options.onEvent==='function')options.onEvent(data);
    };
    global.addEventListener('message',receive);
    return {iframe:frame,selectSeat:function(seatLabel){send({seatLabel});},selectExternalSeat:function(externalId){send({externalId});},destroy:function(){global.removeEventListener('message',receive);frame.remove();}};
  }};
  // Copy-paste form: <div data-sightcheck-publication="…"></div> followed by
  // this script. Each such element gets a widget, reachable as
  // `element.sightcheck` (selectSeat, selectExternalSeat), and widget events
  // arrive as `sightcheck` DOM events on the element (`event.detail`).
  const mount=()=>{
    for(const element of document.querySelectorAll('[data-sightcheck-publication]')){
      if(element.sightcheck)continue;
      element.sightcheck=global.SightCheck.create({container:element,publicationId:element.dataset.sightcheckPublication,onEvent:data=>element.dispatchEvent(new CustomEvent('sightcheck',{detail:data}))});
    }
  };
  mount();
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mount);
})(window);
