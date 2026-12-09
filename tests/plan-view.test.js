import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {fitSize,clampOffset,zoomAt,panBy,fitView,stepZoom,wheelZoom,resizeView,zoomLabel,isFitted,imageKind,planName,readPlanFile,editsChanged,PLAN_IMAGE_MAX_BYTES,PLAN_NAME_MAX} from '../src/plan-view.js';
import {PLAN_IMAGE_MAX_BYTES as SERVER_MAX} from '../server/repository.mjs';

const panel={width:790,height:238},dialog={width:1288,height:630};
const close=(actual,expected,message)=>assert.ok(Math.abs(actual-expected)<1e-9,`${message??''} ${actual} ≠ ${expected}`);

test('fit keeps the aspect ratio inside the box and its margin',()=>{
  assert.deepEqual(fitSize({width:1600,height:1200},dialog),{width:840,height:630,scale:.525});
  const wide=fitSize({width:4000,height:1000},panel);close(wide.width,790);close(wide.height,197.5);
  const framed=fitSize({width:1000,height:1000},{width:300,height:200},10);close(framed.width,180);close(framed.height,180);
  assert.deepEqual(fitSize({width:100,height:50},{width:400,height:400}),{width:400,height:200,scale:4});
  assert.deepEqual(fitSize({width:0,height:50},panel),{width:0,height:0,scale:0});
  assert.deepEqual(fitSize({width:100,height:50},{width:20,height:20},10),{width:0,height:0,scale:0});
});
test('the picture is centered where it fits and cannot be dragged out of view',()=>{
  assert.deepEqual(clampOffset({x:-500,y:900},{width:840,height:630},dialog),{x:224,y:0});
  assert.deepEqual(clampOffset({x:50,y:50},{width:2000,height:1000},panel),{x:0,y:0});
  assert.deepEqual(clampOffset({x:-5000,y:-5000},{width:2000,height:1000},panel),{x:-1210,y:-762});
  assert.deepEqual(clampOffset({x:-300,y:-100},{width:2000,height:1000},panel),{x:-300,y:-100});
  assert.deepEqual(clampOffset({x:-300,y:-100},{width:2000,height:200},panel),{x:-300,y:19});
});
test('zooming keeps the picture point under the pointer',()=>{
  const base={width:840,height:630},view=fitView(base,dialog);
  assert.deepEqual(view,{zoom:1,offset:{x:224,y:0}});
  const point={x:500,y:300},before={x:(point.x-view.offset.x)/(base.width*view.zoom),y:(point.y-view.offset.y)/(base.height*view.zoom)};
  const zoomed=zoomAt(view,2,point,base,dialog);
  assert.equal(zoomed.zoom,2);
  close((point.x-zoomed.offset.x)/(base.width*2),before.x,'x');close((point.y-zoomed.offset.y)/(base.height*2),before.y,'y');
  // Near an edge the clamp wins over the pointer: the picture never leaves a gap.
  const corner=zoomAt(view,2,{x:0,y:0},base,dialog);assert.deepEqual(corner.offset,{x:0,y:0});
  assert.equal(zoomAt(view,9,point,base,dialog).zoom,4);assert.deepEqual(zoomAt(zoomed,.2,point,base,dialog),view);
});
test('panning moves the zoomed picture and stops at its edges',()=>{
  const base={width:790,height:197.5},view={zoom:3,offset:{x:-800,y:-200}};
  assert.deepEqual(panBy(view,{x:100,y:-50},base,panel).offset,{x:-700,y:-250});
  assert.deepEqual(panBy(view,{x:2000,y:2000},base,panel).offset,{x:0,y:0});
  assert.deepEqual(panBy(view,{x:-9999,y:-9999},base,panel).offset,{x:790-2370,y:238-592.5});
  assert.deepEqual(panBy(fitView(base,panel),{x:300,y:300},base,panel),fitView(base,panel));
});
test('buttons step through 100/150/200/300/400% from any zoom; the wheel is continuous',()=>{
  assert.deepEqual([1,1.5,2,3,4].map(z=>stepZoom(z,1)),[1.5,2,3,4,4]);
  assert.deepEqual([1,1.5,2,3,4].map(z=>stepZoom(z,-1)),[1,1,1.5,2,3]);
  assert.equal(stepZoom(1.7,1),2);assert.equal(stepZoom(1.7,-1),1.5);assert.equal(stepZoom(1.0004,-1),1);
  assert.ok(wheelZoom(1,-100)>1.2&&wheelZoom(1,-100)<1.25);assert.equal(wheelZoom(1,100),1);
  assert.equal(wheelZoom(4,-100),4);assert.equal(wheelZoom(1.0001,50),1);
  close(wheelZoom(2,-3,1),wheelZoom(2,-48));
  assert.deepEqual([1,1.5,2.2549,4].map(zoomLabel),['100%','150%','225%','400%']);
  assert.ok(isFitted(1)&&!isFitted(1.01));
});
test('a resize refits at 100% and keeps the centered point when zoomed',()=>{
  const natural={width:1600,height:1200},oldBase=fitSize(natural,panel),base=fitSize(natural,dialog);
  assert.deepEqual(resizeView(fitView(oldBase,panel),oldBase,panel,base,dialog),fitView(base,dialog));
  const zoomed=zoomAt(fitView(oldBase,panel),3,{x:200,y:100},oldBase,panel);
  const fraction=(view,b,box)=>({x:(box.width/2-view.offset.x)/(b.width*view.zoom),y:(box.height/2-view.offset.y)/(b.height*view.zoom)});
  const moved=resizeView(zoomed,oldBase,panel,base,dialog),before=fraction(zoomed,oldBase,panel),after=fraction(moved,base,dialog);
  assert.equal(moved.zoom,3);close(after.x,before.x);close(after.y,before.y);
  assert.deepEqual(resizeView({zoom:2,offset:{x:0,y:0}},{width:0,height:0},{width:0,height:0},base,dialog).zoom,2);
});
test('an upload payload keeps the original bytes and checks type, size and dimensions',async()=>{
  assert.equal(PLAN_IMAGE_MAX_BYTES,SERVER_MAX);
  const png=await readFile(new URL('../public/engine-plan.png',import.meta.url));
  const measure=async()=>({width:1200,height:900});
  const payload=await readPlanFile(new File([png],'오름아트홀-1층.png',{type:'image/png'}),{measure});
  assert.deepEqual(payload,{dataUrl:`data:image/png;base64,${png.toString('base64')}`,name:'오름아트홀-1층.png',width:1200,height:900});
  // The type comes from the bytes, not from the name or the browser's guess.
  const jpeg=Buffer.concat([Buffer.from([255,216,255,224]),Buffer.alloc(40)]);
  assert.match((await readPlanFile(new File([jpeg],'scan.png',{type:'image/png'}),{measure})).dataUrl,/^data:image\/jpeg;base64,/);
  assert.equal(imageKind(Buffer.from('RIFF\0\0\0\0WEBPVP8 \0\0\0\0')),'image/webp');assert.equal(imageKind(Buffer.from('GIF89a..........')),null);
  await assert.rejects(readPlanFile(new File([Buffer.from('GIF89a'+'.'.repeat(20))],'plan.gif',{type:'image/gif'}),{measure}),/PNG, JPG, WebP/);
  await assert.rejects(readPlanFile(new File([new Uint8Array(PLAN_IMAGE_MAX_BYTES+1)],'big.png',{type:'image/png'}),{measure}),{message:'원본 도면은 6MB까지 올릴 수 있어요. 고른 그림은 6.1MB예요.'});
  await assert.rejects(readPlanFile(new File([png],'broken.png',{type:'image/png'}),{measure:async()=>{throw new Error('decode');}}),/그림을 열지 못했어요/);
  await assert.rejects(readPlanFile(new File([png],'huge.png',{type:'image/png'}),{measure:async()=>({width:30000,height:900})}),/20000픽셀/);
  await assert.rejects(readPlanFile(null),/골라 주세요/);
});
test('the display name is cleaned and cut to the server limit, keeping the extension',()=>{
  assert.equal(planName('  도면\u0007.png '),'도면.png');assert.equal(planName(''),'원본 도면');
  const long=planName(`${'가'.repeat(200)}.webp`);assert.equal(long.length,PLAN_NAME_MAX);assert.ok(long.endsWith('.webp'));
});
test('only model, name or session changes count as edits; a picture-only revision does not',()=>{
  const event={revision:4,name:'뮤지컬',sessionLabel:'',model:{stageWidth:8.7,seats:[{label:'A1'}]},planImage:null};
  const base={model:JSON.stringify(event.model),name:'뮤지컬',session:''};
  assert.equal(editsChanged(event,base),false);
  assert.equal(editsChanged({...event,revision:5,planImage:{assetId:'a',name:'도면.png'}},base),false);
  assert.equal(editsChanged({...event,revision:5,evidence:[{id:'e'}],publication:{slug:'s'}},base),false);
  assert.equal(editsChanged({...event,model:{...event.model,stageWidth:9}},base),true);
  assert.equal(editsChanged({...event,name:'연극'},base),true);
  assert.equal(editsChanged({...event,sessionLabel:'1회차'},base),true);
  assert.equal(editsChanged({...event,sessionLabel:undefined},base),false);
});
