import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {Repository,geometryHash} from '../server/repository.mjs';
import {createApiHandler} from '../server/api.mjs';

// The operator-only seat plan picture of a show: PUT/DELETE /api/v1/events/:id/plan-image.
const created=[],repositories=[];
after(async()=>{await Promise.allSettled(repositories.map(r=>r.close()));await Promise.all(created.map(dir=>rm(dir,{recursive:true,force:true})));});
async function fixture(options={}){
  const dir=await mkdtemp(path.join(os.tmpdir(),'sightcheck-plan-'));created.push(dir);
  const repository=new Repository(dir);repositories.push(repository);
  const {project}=await repository.createProject({name:'도면 검증용 가상 홀'});const {event}=await repository.createEvent(project.id,{name:'가상 공연'});
  const api=createApiHandler({repository,failureDelayMs:20,...options});const server=http.createServer((req,res)=>api(req,res));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  return {dir,repository,project,event,base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(r=>server.close(r))};
}
const png=await readFile(new URL('../public/engine-plan.png',import.meta.url));
// Only the leading bytes are checked, so a JPEG header with filler stands in for a second picture.
const jpeg=Buffer.concat([Buffer.from([255,216,255,224]),Buffer.alloc(60,7)]);
const dataUrl=(bytes,mime='image/png')=>`data:${mime};base64,${bytes.toString('base64')}`;
const json=(method,value,headers={})=>({method,headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
const assetFiles=dir=>readdir(path.join(dir,'assets'));
const eventOf=async(repository,project)=>(await repository.getProject(project.id)).project.events[0];
const demo=e=>({expectedRevision:e.revision,mode:'demo',seatLabels:['C3','D3'],rightsConfirmed:true,reviewer:'테스트 담당',allowedOrigins:[]});

test('a plan picture is set, served to the operator, replaced and removed',async()=>{
  const {dir,repository,project,event,base,close}=await fixture();
  try {
    let response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:1,dataUrl:dataUrl(png),name:'  오름아트홀-1층-좌석배치도.png ',width:1200,height:900}));
    assert.equal(response.status,200);
    let saved=(await response.json()).event;const first=saved.planImage;
    assert.equal(saved.revision,2);assert.equal(first.name,'오름아트홀-1층-좌석배치도.png');assert.equal(first.mime,'image/png');
    assert.equal(first.bytes,png.length);assert.equal(first.width,1200);assert.equal(first.height,900);assert.ok(Date.parse(first.uploadedAt));
    assert.deepEqual(await assetFiles(dir),[`${first.assetId}.png`]);
    response=await fetch(`${base}/api/v1/assets/${first.assetId}`);
    assert.equal(response.status,200);assert.equal(response.headers.get('content-type'),'image/png');assert.equal(response.headers.get('x-content-type-options'),'nosniff');
    assert.ok(Buffer.from(await response.arrayBuffer()).equals(png));
    // Without width and height the picture is still accepted; they are simply not stored.
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:saved.revision,dataUrl:dataUrl(jpeg,'image/jpeg'),name:'바꾼 도면.jpg'}));
    assert.equal(response.status,200);saved=(await response.json()).event;const second=saved.planImage;
    assert.equal(second.mime,'image/jpeg');assert.equal(second.width,undefined);assert.equal(second.height,undefined);assert.notEqual(second.assetId,first.assetId);
    assert.deepEqual(await assetFiles(dir),[`${second.assetId}.jpg`]);
    assert.equal((await fetch(`${base}/api/v1/assets/${first.assetId}`)).status,404);
    assert.ok(Buffer.from(await (await fetch(`${base}/api/v1/assets/${second.assetId}`)).arrayBuffer()).equals(jpeg));
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('DELETE',{expectedRevision:saved.revision}));
    assert.equal(response.status,200);saved=(await response.json()).event;
    assert.equal(saved.planImage,null);assert.equal(saved.revision,4);assert.deepEqual(await assetFiles(dir),[]);
    assert.equal((await fetch(`${base}/api/v1/assets/${second.assetId}`)).status,404);
    const state=JSON.parse(await readFile(path.join(dir,'state.json'),'utf8'));assert.deepEqual(state.assets,[]);
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('DELETE',{expectedRevision:saved.revision}));
    assert.equal(response.status,404);assert.equal((await response.json()).code,'NOT_FOUND');
    assert.equal((await eventOf(repository,project)).revision,4);
    assert.equal((await fetch(`${base}/api/v1/events/${event.id}/plan-image`)).status,405);
  }finally{await close();}
});
test('invalid plan pictures are refused with a status, code and field, and leave no file',async()=>{
  const {dir,event,base,close}=await fixture();
  const put=value=>fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:1,name:'도면.png',...value}));
  const expect=async(value,status,code,field)=>{
    const response=await put(value),data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));assert.equal(data.code,code);assert.equal(data.field,field);assert.equal(typeof data.error,'string');
    return data;
  };
  try {
    assert.match((await expect({dataUrl:dataUrl(png,'image/gif')},415,'UNSUPPORTED_IMAGE','dataUrl')).error,/PNG·JPEG·WebP/);
    await expect({dataUrl:dataUrl(png,'image/svg+xml')},415,'UNSUPPORTED_IMAGE','dataUrl');
    await expect({dataUrl:dataUrl(jpeg,'image/png')},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:dataUrl(png,'image/webp')},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:`data:image/png;base64,${png.toString('base64').slice(0,-1)}`},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:`data:image/png;base64,${png.toString('base64').replace('A','*')}`},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:`data:image/png,${png.toString('base64')}`},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:'https://example.com/plan.png'},422,'INVALID_IMAGE','dataUrl');
    await expect({dataUrl:dataUrl(png.subarray(0,12))},422,'INVALID_IMAGE','dataUrl');
    await expect({},422,'INVALID_INPUT','dataUrl');
    await expect({dataUrl:dataUrl(png),name:'   '},422,'INVALID_INPUT','name');
    await expect({dataUrl:dataUrl(png),name:'가'.repeat(121)},422,'INVALID_INPUT','name');
    await expect({dataUrl:dataUrl(png),width:0},422,'INVALID_INPUT','width');
    await expect({dataUrl:dataUrl(png),height:1.5},422,'INVALID_INPUT','height');
    await expect({dataUrl:dataUrl(png),width:'800'},422,'INVALID_INPUT','width');
    await expect({dataUrl:dataUrl(png),height:20001},422,'INVALID_INPUT','height');
    // Over 6 MiB decoded is refused by the picture check; the 9 MiB route limit is never reached.
    const oversize=Buffer.concat([png.subarray(0,16),Buffer.alloc(6*1024*1024-15)]);
    assert.match((await expect({dataUrl:dataUrl(oversize)},413,'PLAN_IMAGE_TOO_LARGE','dataUrl')).error,/6MB/);
    const atLimit=Buffer.concat([png.subarray(0,16),Buffer.alloc(6*1024*1024-16)]);
    assert.equal((await put({dataUrl:dataUrl(atLimit),expectedRevision:1})).status,200);
    // Only this route takes such a body; others keep their limits.
    let response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:2,name:'도면.png',dataUrl:'x'.repeat(9*1024*1024)}));
    assert.equal(response.status,413);assert.match((await response.json()).error,/9MB/);
    response=await fetch(`${base}/api/v1/events/${event.id}/evidence`,json('POST',{expectedRevision:2,pad:'x'.repeat(4*1024*1024)}));assert.equal(response.status,413);
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('DELETE',{expectedRevision:2,pad:'x'.repeat(5000)}));assert.equal(response.status,413);
    response=await put({dataUrl:dataUrl(png),expectedRevision:1});assert.equal(response.status,409);assert.equal((await response.json()).code,'REVISION_CONFLICT');
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,{method:'PUT',headers:{'Content-Type':'text/plain'},body:'{}'});assert.equal(response.status,415);
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:2,dataUrl:dataUrl(png),name:'도면.png'},{Origin:'https://evil.example'}));assert.equal(response.status,403);
    response=await fetch(`${base}/api/v1/events/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/plan-image`,json('PUT',{expectedRevision:1,dataUrl:dataUrl(png),name:'도면.png'}));assert.equal(response.status,404);
    assert.equal((await assetFiles(dir)).length,1);
  }finally{await close();}
});
test('site photos answer too large, wrong type and unreadable like plan pictures',async()=>{
  const {dir,event,base,close}=await fixture();
  const post=photoDataUrl=>fetch(`${base}/api/v1/events/${event.id}/evidence`,json('POST',{expectedRevision:1,seatLabel:'C3',photoDataUrl,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'테스트',note:'크기·형식 검증'}));
  const expect=async(value,status,code)=>{
    const response=await post(value),data=await response.json();
    assert.equal(response.status,status,JSON.stringify(data));assert.equal(data.code,code);assert.equal(data.field,'photoDataUrl');assert.equal(typeof data.error,'string');
    return data;
  };
  const sized=bytes=>Buffer.concat([png.subarray(0,16),Buffer.alloc(bytes-16)]);
  try {
    // Just over 1.5 MiB decoded (a shorter data URL than the 2.2 MiB guard) and far over it: both 413.
    assert.match((await expect(dataUrl(sized(1.5*1024*1024+1)),413,'PHOTO_TOO_LARGE')).error,/1\.5MB/);
    assert.match((await expect(dataUrl(sized(1.7*1024*1024)),413,'PHOTO_TOO_LARGE')).error,/1\.5MB/);
    assert.match((await expect(dataUrl(png,'image/gif'),415,'UNSUPPORTED_IMAGE')).error,/JPEG·PNG·WebP/);
    await expect(dataUrl(jpeg,'image/png'),422,'INVALID_IMAGE');
    await expect(dataUrl(png.subarray(0,12)),422,'INVALID_IMAGE');
    await expect(`data:image/png;base64,${png.toString('base64').slice(0,-1)}`,422,'INVALID_IMAGE');
    await expect('https://example.com/photo.png',422,'INVALID_IMAGE');
    await expect(undefined,422,'INVALID_INPUT');
    assert.deepEqual(await assetFiles(dir),[]);
    assert.equal((await post(dataUrl(sized(1.5*1024*1024)))).status,200);
  }finally{await close();}
});
test('a photo date that is not text answers 422 and stores nothing',async()=>{
  const {dir,repository,project,event,base,close}=await fixture();
  try {
    for(const capturedAt of [{toString:1},['2026-10-01'],20261001]) {
      const response=await fetch(`${base}/api/v1/events/${event.id}/evidence`,json('POST',{expectedRevision:1,seatLabel:'C3',photoDataUrl:dataUrl(png),capturedAt,eyeHeightM:1.2,lens:'테스트',note:'날짜 형식 검증'})),data=await response.json();
      assert.equal(response.status,422,JSON.stringify(capturedAt));assert.equal(data.code,'INVALID_INPUT');
    }
    assert.equal((await eventOf(repository,project)).evidence.length,0);assert.deepEqual(await assetFiles(dir),[]);
  }finally{await close();}
});
test('in token mode the plan picture routes and its file need the operator login',async()=>{
  const token='test-only-key-with-more-than-24-characters';
  const {repository,project,event,base,close}=await fixture({adminToken:token});
  const auth={Authorization:`Bearer ${token}`};
  try {
    assert.equal((await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:1,dataUrl:dataUrl(png),name:'도면.png'}))).status,401);
    let response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:1,dataUrl:dataUrl(png),name:'도면.png'},auth));
    assert.equal(response.status,200);const saved=(await response.json()).event;
    response=await fetch(`${base}/api/v1/assets/${saved.planImage.assetId}`);assert.equal(response.status,401);assert.equal((await response.json()).code,'AUTH_REQUIRED');
    assert.equal((await fetch(`${base}/api/v1/assets/${saved.planImage.assetId}`,{headers:auth})).status,200);
    assert.equal((await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('DELETE',{expectedRevision:saved.revision}))).status,401);
    assert.ok((await eventOf(repository,project)).planImage);
  }finally{await close();}
});
test('a published show never exposes its plan picture, and the picture does not mark it stale',async()=>{
  const {dir,repository,project,event,base,close}=await fixture();
  try {
    let current=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'도면 비공개 회차'})).event;
    const {publication}=await repository.publish(event.id,demo(current));current=await eventOf(repository,project);
    const hash=geometryHash(current.model);
    let response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('PUT',{expectedRevision:current.revision,dataUrl:dataUrl(png),name:'비공개-도면.png'}));
    current=(await response.json()).event;const {assetId}=current.planImage;
    assert.equal(current.publication.stale,false);assert.equal(geometryHash(current.model),hash);assert.equal(current.publication.modelHash,hash);
    response=await fetch(`${base}/api/v1/publications/${publication.slug}`);assert.equal(response.status,200);
    const text=await response.text();assert.ok(!text.includes(assetId));assert.ok(!text.includes('planImage'));assert.ok(!text.includes('비공개-도면'));
    assert.equal((await fetch(`${base}/api/v1/publications/${publication.slug}/assets/${assetId}`)).status,404);
    const stored=JSON.parse(await readFile(path.join(dir,'state.json'),'utf8')).publications;assert.ok(!JSON.stringify(stored).includes(assetId));
    // Republishing after the upload copies no plan picture either.
    const again=await repository.publish(event.id,demo(current));
    assert.ok(!JSON.stringify((await repository.publication(again.publication.slug)).publication).includes(assetId));
    current=await eventOf(repository,project);
    response=await fetch(`${base}/api/v1/events/${event.id}/plan-image`,json('DELETE',{expectedRevision:current.revision}));
    assert.equal((await response.json()).event.publication.stale,false);
    assert.equal((await fetch(`${base}/api/v1/publications/${again.publication.slug}`)).status,200);
    // A cloned show starts without the picture, so no two shows share one file.
    assert.equal((await repository.createEvent(project.id,{name:'복제 공연',cloneEventId:event.id})).event.planImage,undefined);
  }finally{await close();}
});
test('a failed commit leaves no orphan plan picture and keeps the old one',async t=>{
  const {dir,repository,project,event,close}=await fixture();
  const failCommits=()=>{t.mock.method(fs.promises,'rename',async()=>{throw Object.assign(new Error('simulated disk failure'),{code:'EIO'});});syncBuiltinESMExports();};
  const restore=()=>{t.mock.restoreAll();syncBuiltinESMExports();};
  try {
    failCommits();
    try {await assert.rejects(repository.setPlanImage(event.id,{expectedRevision:1,dataUrl:dataUrl(png),name:'도면.png'}),{code:'EIO'});}finally{restore();}
    assert.deepEqual(await assetFiles(dir),[]);assert.equal((await eventOf(repository,project)).planImage,undefined);
    const saved=(await repository.setPlanImage(event.id,{expectedRevision:1,dataUrl:dataUrl(png),name:'도면.png'})).event,old=`${saved.planImage.assetId}.png`;
    failCommits();
    try {
      await assert.rejects(repository.setPlanImage(event.id,{expectedRevision:saved.revision,dataUrl:dataUrl(jpeg,'image/jpeg'),name:'새 도면.jpg'}),{code:'EIO'});
      await assert.rejects(repository.removePlanImage(event.id,{expectedRevision:saved.revision}),{code:'EIO'});
    }finally{restore();}
    assert.deepEqual(await assetFiles(dir),[old]);
    assert.deepEqual((await eventOf(repository,project)).planImage,saved.planImage);
    assert.deepEqual((await readdir(dir)).sort(),['assets','state.json','state.json.bak']);
  }finally{await close();}
});
