import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm,writeFile,utimes} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {Repository} from '../server/repository.mjs';
import {calculateSeat} from '../src/conversion.js';
import {createApiHandler} from '../server/api.mjs';
import {DEFAULT_MODEL,toVenueModel,getSeats,getTargets,analyzeSightline,validateModel} from '../src/model.js';
const created=[],repositories=[];
async function tempDir(){const dir=await mkdtemp(path.join(os.tmpdir(),'sightcheck-test-'));created.push(dir);return dir;}
after(async()=>{await Promise.allSettled(repositories.map(r=>r.close()));await Promise.all(created.map(dir=>rm(dir,{recursive:true,force:true})));});
async function fixture(options){const dir=await tempDir();const repository=new Repository(dir,options);repositories.push(repository);const {project}=await repository.createProject({name:'검증용 가상 홀'});const {event}=await repository.createEvent(project.id,{name:'가상 공연'});return {dir,repository,project,event};}
async function listen(api){const server=http.createServer((req,res)=>api(req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));return {server,base:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(r=>server.close(r))};}
function raw(server,request){return new Promise((resolve,reject)=>{const socket=net.connect(server.address().port,'127.0.0.1',()=>socket.end(request));let data='';socket.on('data',d=>data+=d).on('end',()=>resolve(data)).on('error',reject);});}
const demoInput=e=>({expectedRevision:e.revision,mode:'demo',seatLabels:['C3','D3'],rightsConfirmed:true,reviewer:'테스트 담당',allowedOrigins:[]});

test('storage survives a new repository instance; cloned events are independent',async()=>{
  const {dir,repository,project,event}=await fixture();
  const {event:copy}=await repository.createEvent(project.id,{name:'복제 공연',cloneEventId:event.id});
  const changed=structuredClone(copy.model);changed.obstacles[0].size[1]=.4;
  await repository.updateEvent(copy.id,{expectedRevision:copy.revision,model:changed});
  const fresh=new Repository(dir);const loaded=(await fresh.getProject(project.id)).project;
  assert.equal(loaded.events.length,2);assert.equal(loaded.events[0].model.obstacles[0].size[1],1);assert.equal(loaded.events[1].model.obstacles[0].size[1],.4);
});
test('simultaneous edits reject stale revisions without losing the accepted edit',async()=>{
  const {repository,event}=await fixture();
  const responses=await Promise.allSettled([repository.updateEvent(event.id,{expectedRevision:1,name:'첫 수정'}),repository.updateEvent(event.id,{expectedRevision:1,name:'두 번째 수정'})]);
  assert.equal(responses.filter(r=>r.status==='fulfilled').length,1);assert.equal(responses.find(r=>r.status==='rejected').reason.status,409);
});
test('publication only exposes selected seats and approved data; edit and stop revoke old links',async()=>{
  const {repository,project,event}=await fixture();
  const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'10월 2일 19시'})).event;
  const {publication}=await repository.publish(event.id,demoInput(saved));
  assert.deepEqual(publication.seatLabels,['C3','D3']);
  const data=(await repository.publication(publication.slug)).publication;
  assert.deepEqual(data.model.seats.map(s=>s.label),['C3','D3']);assert.equal(data.reviewer,undefined);assert.equal(data.stats,undefined);
  const loaded=(await repository.getProject(project.id)).project.events[0],model=structuredClone(loaded.model);model.obstacles[0].size[1]=.5;
  const edited=(await repository.updateEvent(event.id,{expectedRevision:loaded.revision,model})).event;
  await assert.rejects(repository.publication(publication.slug),e=>e.status===410);
  const next=await repository.publish(event.id,demoInput(edited));
  await repository.unpublish(event.id,{expectedRevision:next.event.revision});
  await assert.rejects(repository.publication(next.publication.slug),e=>e.status===410);
});
test('reviewed publish requires photo, current geometry, matching review and camera height',async()=>{
  const {repository,project,event}=await fixture();let current=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'사진 검증용 회차'})).event;
  const reviewed=()=>({...demoInput(current),mode:'reviewed',seatLabels:['C3']});
  await assert.rejects(repository.publish(event.id,reviewed()),/C3/);
  const photo=await readFile(new URL('../public/engine-plan.png',import.meta.url));
  let added=await repository.addEvidence(event.id,{expectedRevision:current.revision,seatLabel:'C3',photoDataUrl:`data:image/png;base64,${photo.toString('base64')}`,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'가상 입력 사진 · 테스트',note:'테스트용 합성 도면이며 실제 현장 사진은 아님',sharePhoto:false});current=added.event;
  await assert.rejects(repository.publish(event.id,reviewed()),/C3/);
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:added.evidence.id,status:'matched',note:'검수 흐름 검증용 합성 이미지'})).event;
  const p=await repository.publish(event.id,reviewed());assert.equal((await repository.publication(p.publication.slug)).publication.evidence[0].assetId,null);
  const changed=structuredClone(p.event.model);changed.seats[12].floor+=.1;
  current=(await repository.updateEvent(event.id,{expectedRevision:p.event.revision,model:changed})).event;
  await assert.rejects(repository.publish(event.id,reviewed()),/현재 배치/);
  await assert.rejects(repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:added.evidence.id,status:'matched',note:'이전 사진 재사용 시도'}),e=>e.status===409);
  const copy=(await repository.createEvent(project.id,{name:'다른 회차',cloneEventId:event.id})).event;assert.equal(copy.evidence.length,0);assert.equal(copy.reviews.length,0);
});
test('last mismatch review blocks publication; image assets remain private until explicitly shared',async()=>{
  const {repository,event}=await fixture();let current=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'공개 검증 회차'})).event;
  const photo=await readFile(new URL('../public/engine-plan.png',import.meta.url));const added=await repository.addEvidence(event.id,{expectedRevision:current.revision,seatLabel:'C3',photoDataUrl:`data:image/png;base64,${photo.toString('base64')}`,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'검증용',note:'가상 도면 테스트 사진',sharePhoto:true});current=added.event;
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:added.evidence.id,status:'matched',note:'가상 테스트 일치 기록'})).event;
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:added.evidence.id,status:'mismatch',note:'최신 결과가 불일치하므로 공개 금지'})).event;
  await assert.rejects(repository.publish(event.id,{...demoInput(current),mode:'reviewed',seatLabels:['C3']}),/대조 기록/);
  await assert.rejects(repository.addEvidence(event.id,{expectedRevision:current.revision,seatLabel:'C3',photoDataUrl:'data:image/png;base64,YWJj',capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'테스트',note:'잘못된 이미지'}),/형식/);
});
test('metric totals persist and never imply purchase conversion',async()=>{
  const {repository,event}=await fixture();const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'가상 회차'})).event;
  const p=await repository.publish(event.id,demoInput(saved));await repository.metric(p.publication.slug,{kind:'view'});await repository.metric(p.publication.slug,{kind:'compare'});
  assert.deepEqual((await repository.eventStats(event.id)).stats,{view:1,compare:1,ticket_out:0});await assert.rejects(repository.metric(p.publication.slug,{kind:'purchase'}));
});

test('reviews apply only to their target and a new mismatch revokes an existing publication',async()=>{
  const {repository,event}=await fixture();const model=structuredClone(event.model);
  model.targets.push({id:'board',name:'전광판',position:[0,10,0],size:[5,3],rotation:[0,0,0]});
  let current=(await repository.updateEvent(event.id,{expectedRevision:1,model,sessionLabel:'대상별 검수 테스트'})).event;
  const photo=await readFile(new URL('../public/engine-plan.png',import.meta.url));
  const input=()=>({expectedRevision:current.revision,seatLabel:'C3',photoDataUrl:`data:image/png;base64,${photo.toString('base64')}`,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'테스트 합성 이미지',note:'현장 정확도 검증 아님',sharePhoto:false});
  const wrong=await repository.addEvidence(event.id,{...input(),targetId:'board'});current=wrong.event;
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:wrong.evidence.id,status:'matched',note:'전광판 대조 테스트'})).event;
  const publish=()=>({...demoInput(current),mode:'reviewed',seatLabels:['C3']});
  await assert.rejects(repository.publish(event.id,publish()),/대조 기록/);
  const correct=await repository.addEvidence(event.id,input());current=correct.event;
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:correct.evidence.id,status:'matched',note:'무대 대조 테스트'})).event;
  const published=await repository.publish(event.id,publish());current=published.event;
  assert.deepEqual((await repository.publication(published.publication.slug)).publication.model.targets.map(t=>t.id),[model.activeTargetId]);
  current=(await repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:correct.evidence.id,status:'mismatch',note:'게시 이후 발견한 오차 테스트'})).event;
  await assert.rejects(repository.publication(published.publication.slug),e=>e.status===410);
  await repository.updateEvent(event.id,{expectedRevision:current.revision,name:'이름만 변경'});
  await assert.rejects(repository.publication(published.publication.slug),e=>e.status===410);
  assert.equal(calculateSeat({model,seatLabel:'C3',targetId:'board'}).targetId,'board');
  assert.throws(()=>calculateSeat({model,seatLabel:'C3',targetId:'unknown'}),/관람 대상/);
});
test('screen and horizontal field targets preserve metric coordinates; rotated obstacles affect correct rays',()=>{
  const model=toVenueModel(DEFAULT_MODEL);model.targets=[{id:'field',name:'수평 그라운드',position:[0,.05,0],size:[100,60],rotation:[-90,0,0]}];model.activeTargetId='field';model.venueType='stadium';
  const valid=validateModel(model),points=getTargets(valid);assert.ok(points.every(p=>Math.abs(p.y-.05)<1e-12));assert.equal(Math.max(...points.map(p=>p.x)),50);assert.ok(Math.abs(Math.max(...points.map(p=>p.z))-30)<1e-12);
  const near=toVenueModel(DEFAULT_MODEL);near.seats=[{label:'다층 A구역 1열 1번',x:0,z:10,floor:0,row:0,section:'A구역',yaw:0}];near.targets=[{id:'screen',name:'스크린',position:[0,1.2,0],size:[1,1],rotation:[0,0,0]}];near.activeTargetId='screen';near.venueType='cinema';near.obstacles=[{id:'post',name:'회전 구조물',position:[1,1.2,5],size:[.2,3,4],rotation:[0,0,0],layout:'all'}];
  assert.equal(analyzeSightline(near,getSeats(near)[0]).visible,100);near.obstacles[0].rotation=[0,45,0];assert.ok(analyzeSightline(near,getSeats(near)[0]).visible<100);
});
test('HTTP operator authentication, cookie attributes, origin guard, public reads and asset protection',async()=>{
  const {repository,event}=await fixture(),token='test-only-key-with-more-than-24-characters';
  const api=createApiHandler({repository,adminToken:token});const server=http.createServer((req,res)=>api(req,res));await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
  try {
    assert.equal((await fetch(`${base}/api/v1/projects`)).status,401);
    const login=await fetch(`${base}/api/v1/auth`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})});assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie');assert.ok(cookie.includes('HttpOnly'));assert.ok(cookie.includes('SameSite=Strict'));assert.match(cookie,/; Secure/);
    assert.equal((await fetch(`${base}/api/v1/projects`,{headers:{Cookie:cookie.split(';')[0]}})).status,200);
    const options={method:'PATCH',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`,Origin:base},body:JSON.stringify({expectedRevision:1,sessionLabel:'HTTP 검증 회차'})};
    assert.equal((await fetch(`${base}/api/v1/events/${event.id}`,{...options,headers:{...options.headers,Origin:'https://evil.example'}})).status,403);
    const saved=(await (await fetch(`${base}/api/v1/events/${event.id}`,options)).json()).event;
    const p=await repository.publish(event.id,demoInput(saved));assert.equal((await fetch(`${base}/api/v1/publications/${p.publication.slug}`)).status,200);
    assert.equal((await fetch(`${base}/api/v1/assets/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`)).status,401);
  }finally{await new Promise(r=>server.close(r));}
});
test('malformed request URLs get 400 and the server keeps answering',async()=>{
  const {repository}=await fixture(),{server,base,close}=await listen(createApiHandler({repository}));
  try {
    const answer=await raw(server,'GET //[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n');
    assert.match(answer,/^HTTP\/1\.1 400 /);assert.match(answer,/"code":"INVALID_INPUT"/);
    assert.equal((await fetch(`${base}/api/health`)).status,200);
  }finally{await close();}
});
test('local mode refuses requests that came through a proxy',async()=>{
  const {repository}=await fixture(),{base,close}=await listen(createApiHandler({repository}));
  try {
    assert.equal((await fetch(`${base}/api/v1/projects`)).status,200);
    assert.equal((await (await fetch(`${base}/api/v1/auth`)).json()).authenticated,true);
    for(const header of [{'X-Forwarded-For':'203.0.113.9'},{'X-Forwarded-Proto':'https'},{Forwarded:'for=203.0.113.9'},{Via:'1.1 proxy'}]) {
      const response=await fetch(`${base}/api/v1/projects`,{headers:header});assert.equal(response.status,403);assert.equal((await response.json()).code,'AUTH_REQUIRED');
      assert.equal((await fetch(`${base}/api/v1/auth`,{method:'POST',headers:{...header,'Content-Type':'application/json'},body:'{}'})).status,403);
    }
  }finally{await close();}
});
test('wrong tokens are slowed down but never lock out the operator',async()=>{
  const {repository}=await fixture(),token='test-only-key-with-more-than-24-characters';
  const quick=await listen(createApiHandler({repository,adminToken:token,failureDelayMs:20})),slow=await listen(createApiHandler({repository,adminToken:token,failureDelayMs:400}));
  const login=(base,value)=>fetch(`${base}/api/v1/auth`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:value})});
  try {
    for(let i=0;i<12;i++) assert.equal((await login(quick.base,`wrong-${i}`)).status,401);
    assert.equal((await login(quick.base,token)).status,200);
    const started=Date.now();assert.equal((await fetch(`${slow.base}/api/v1/projects`,{headers:{Authorization:'Bearer wrong-token'}})).status,401);assert.ok(Date.now()-started>=350);
    const waiting=Array.from({length:10},(_,i)=>login(slow.base,`guess-${i}`));await new Promise(r=>setTimeout(r,150));
    const limited=await login(slow.base,'one-more-guess');assert.equal(limited.status,429);assert.equal((await limited.json()).code,'RATE_LIMITED');
    assert.equal((await fetch(`${slow.base}/api/v1/projects`,{headers:{Authorization:'Bearer wrong-token'}})).status,429);
    assert.equal((await login(slow.base,token)).status,200);assert.equal((await fetch(`${slow.base}/api/v1/projects`,{headers:{Authorization:`Bearer ${token}`}})).status,200);
    assert.deepEqual((await Promise.all(waiting)).map(r=>r.status),Array(10).fill(401));
  }finally{await quick.close();await slow.close();}
});
test('every 404 answers NOT_FOUND; a wrong login token answers AUTH_FAILED',async()=>{
  const {repository,project,event}=await fixture(),token='test-only-key-with-more-than-24-characters';
  const local=await listen(createApiHandler({repository})),guarded=await listen(createApiHandler({repository,adminToken:token,failureDelayMs:20}));
  const missing='aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',json=body=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  try {
    const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'404 검증 회차'})).event;
    const {publication}=await repository.publish(event.id,demoInput(saved));
    for(const [route,options] of [['/api/v1/no-such-route'],[`/api/v1/projects/${missing}`],[`/api/v1/events/${missing}/stats`],[`/api/v1/assets/${missing}`],
      [`/api/v1/publications/${missing}`],[`/api/v1/publications/${publication.slug}/assets/${missing}`],[`/api/v1/projects/${project.id}/events`,json({name:'복제 공연',cloneEventId:missing})]]) {
      const response=await fetch(`${local.base}${route}`,options),data=await response.json();
      assert.equal(response.status,404,route);assert.equal(data.code,'NOT_FOUND',route);assert.equal(typeof data.error,'string');
    }
    const login=await fetch(`${guarded.base}/api/v1/auth`,json({token:'wrong-token'})),data=await login.json();
    assert.equal(login.status,401);assert.equal(data.code,'AUTH_FAILED');assert.match(data.error,/접근 키/);
    assert.equal((await (await fetch(`${guarded.base}/api/v1/projects`)).json()).code,'AUTH_REQUIRED');
  }finally{await local.close();await guarded.close();}
});
test('the API refuses an out-of-range v3 stage size with 422 and its field',async()=>{
  const {repository,event}=await fixture(),{base,close}=await listen(createApiHandler({repository}));
  const patch=body=>fetch(`${base}/api/v1/events/${event.id}`,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  try {
    for(const [field,value] of [['stageWidth',250],['stageDepth',.5],['stageHeight',4],['targetHeight',25]]) {
      const response=await patch({expectedRevision:1,model:{...event.model,[field]:value}}),data=await response.json();
      assert.equal(response.status,422,field);assert.equal(data.code,'INVALID_INPUT');assert.equal(data.field,field);assert.match(data.error,/범위의 숫자여야 합니다/);
    }
    const stored=(await repository.getProject(event.projectId)).project.events[0];
    assert.equal(stored.revision,1);assert.equal(stored.model.stageWidth,8.6);
    // A model without the optional stage fields is still accepted with defaults.
    const {stageHeight,targetHeight,...older}=event.model,response=await patch({expectedRevision:1,model:{...older,stageWidth:9.5}}),saved=(await response.json()).event;
    assert.equal(response.status,200);assert.deepEqual([saved.model.stageWidth,saved.model.stageHeight,saved.model.targetHeight],[9.5,.6,2.4]);
  }finally{await close();}
});
test('login and metrics accept only small bodies; model routes keep the 3MB limit',async()=>{
  const {repository}=await fixture(),token='test-only-key-with-more-than-24-characters';
  const local=await listen(createApiHandler({repository})),guarded=await listen(createApiHandler({repository,adminToken:token,failureDelayMs:20}));
  const post=(base,route,value)=>fetch(`${base}${route}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  try {
    const login=await post(guarded.base,'/api/v1/auth',{token:'x'.repeat(5000)});assert.equal(login.status,413);assert.match((await login.json()).error,/4KB/);
    assert.equal((await post(local.base,'/api/v1/publications/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/metrics',{kind:'view',pad:'x'.repeat(5000)})).status,413);
    assert.notEqual((await post(local.base,'/api/v1/convert',{pad:'x'.repeat(1024*1024)})).status,413);
    const large=await post(local.base,'/api/v1/convert',{pad:'x'.repeat(3*1024*1024)});assert.equal(large.status,413);assert.match((await large.json()).error,/3MB/);
  }finally{await local.close();await guarded.close();}
});
test('errors expose only validation messages, never paths or runtime details',async t=>{
  const {dir,repository,event}=await fixture(),{base,close}=await listen(createApiHandler({repository}));
  const logged=t.mock.method(console,'error',()=>{});
  const post=(route,value)=>fetch(`${base}${route}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(value)});
  try {
    const plan={inputType:'rectified_plan',rightsConfirmed:true,positionsReviewed:true,measurementsReviewed:true,image:{width:1000,height:800},calibration:{stageLeft:[300,100],stageRight:[700,100],stageWidthM:10,audienceSide:1}};
    let response=await post('/api/v1/convert',{...plan,seats:[null]}),data=await response.json();
    assert.equal(response.status,422);assert.equal(data.field,'seats[0]');assert.doesNotMatch(data.error,/null|undefined|Cannot/);
    response=await post('/api/v1/sightline',{model:{schemaVersion:1},seatLabel:'C3'});data=await response.json();
    assert.equal(response.status,422);assert.equal(data.code,'INVALID_INPUT');assert.match(data.error,/seatSpacing 값은/);
    response=await post('/api/v1/projects',{name:'잘못된 모델',model:{schemaVersion:3,name:'잘못된 모델',venueType:'theatre',seats:[null]}});data=await response.json();
    assert.equal(response.status,422);assert.match(data.error,/좌석 이름/);
    const photo=await readFile(new URL('../public/engine-plan.png',import.meta.url));
    const added=await repository.addEvidence(event.id,{expectedRevision:1,seatLabel:'C3',photoDataUrl:`data:image/png;base64,${photo.toString('base64')}`,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'테스트',note:'경로 노출 검증용 합성 이미지',sharePhoto:true});
    await rm(path.join(dir,'assets',`${added.evidence.assetId}.png`));
    response=await fetch(`${base}/api/v1/assets/${added.evidence.assetId}`);data=await response.json();
    assert.equal(response.status,404);assert.equal(data.code,'NOT_FOUND');assert.ok(!JSON.stringify(data).includes(path.basename(dir)));
    const broken=await listen(createApiHandler({repository:{listProjects:async()=>{throw Object.assign(new Error(`EACCES: permission denied, open '${dir}'`),{code:'EACCES'});},getProject:async()=>{throw new TypeError('Cannot read properties of undefined')}}}));
    try {
      response=await fetch(`${broken.base}/api/v1/projects`);data=await response.json();
      assert.equal(response.status,500);assert.equal(data.code,'STORAGE_ERROR');assert.ok(!JSON.stringify(data).includes(path.basename(dir)));
      response=await fetch(`${broken.base}/api/v1/projects/${event.projectId}`);data=await response.json();
      assert.equal(response.status,500);assert.equal(data.code,'SERVER_ERROR');assert.doesNotMatch(data.error,/Cannot/);
    }finally{await broken.close();}
    assert.ok(logged.mock.callCount()>=3);
  }finally{await close();}
});
test('writes from several processes on one data directory are all kept',async()=>{
  const {dir,repository}=await fixture(),module=new URL('../server/repository.mjs',import.meta.url).href;
  const script=`const {Repository}=await import(${JSON.stringify(module)});const r=new Repository(process.argv[1]);for(let i=0;i<15;i++)await r.createProject({name:process.argv[2]+i});`;
  const child=name=>new Promise((resolve,reject)=>spawn(process.execPath,['--input-type=module','-e',script,dir,name],{stdio:'inherit'}).on('exit',code=>code===0?resolve():reject(new Error(`exit ${code}`))));
  await Promise.all([child('a'),child('b'),(async()=>{for(let i=0;i<15;i++)await repository.createProject({name:`c${i}`});})()]);
  assert.equal((await new Repository(dir).listProjects()).projects.length,46);
  assert.deepEqual((await readdir(dir)).sort(),['assets','state.json','state.json.bak']);
});
test('a lock left by a crashed process expires',async()=>{
  const {dir,repository}=await fixture(),lock=path.join(dir,'state.lock');
  await writeFile(lock,'99999\n');const old=new Date(Date.now()-60000);await utimes(lock,old,old);
  await repository.createProject({name:'잠금 만료 후 저장'});
  assert.equal((await repository.listProjects()).projects.length,2);await assert.rejects(readFile(lock),{code:'ENOENT'});
});
test('writers that find the same stale lock still write one at a time',async()=>{
  const {dir}=await fixture(),lock=path.join(dir,'state.lock'),old=new Date(Date.now()-60000);
  for(let round=0;round<5;round++) {
    await writeFile(lock,'99999\n');await utimes(lock,old,old);
    // Each repository has its own queue, like a separate process.
    const results=await Promise.allSettled(Array.from({length:4},(_,i)=>new Repository(dir).createProject({name:`만료 잠금 ${round}-${i}`})));
    assert.deepEqual(results.map(r=>r.status),Array(4).fill('fulfilled'));
  }
  assert.equal((await new Repository(dir).listProjects()).projects.length,21);
  assert.deepEqual((await readdir(dir)).sort(),['assets','state.json','state.json.bak']);
});
test('a failed commit leaves no temp file and no orphan photo',async t=>{
  const {dir,repository,event}=await fixture(),photo=await readFile(new URL('../public/engine-plan.png',import.meta.url));
  t.mock.method(fs.promises,'rename',async()=>{throw Object.assign(new Error('simulated disk failure'),{code:'EIO'});});syncBuiltinESMExports();
  try {
    await assert.rejects(repository.addEvidence(event.id,{expectedRevision:1,seatLabel:'C3',photoDataUrl:`data:image/png;base64,${photo.toString('base64')}`,capturedAt:'2026-10-01',eyeHeightM:1.2,lens:'테스트',note:'저장 실패 검증용 합성 이미지'}),{code:'EIO'});
  }finally{t.mock.restoreAll();syncBuiltinESMExports();}
  assert.deepEqual((await readdir(dir)).sort(),['assets','state.json','state.json.bak']);assert.deepEqual(await readdir(path.join(dir,'assets')),[]);
  assert.equal((await repository.getProject(event.projectId)).project.events[0].evidence.length,0);
});
test('a corrupt store answers a generic 500, is never overwritten and has a last-good copy',async t=>{
  const {dir,repository,project}=await fixture(),{base,close}=await listen(createApiHandler({repository}));
  t.mock.method(console,'error',()=>{});
  try {
    const saved=await readFile(path.join(dir,'state.json'),'utf8'),backup=JSON.parse(await readFile(path.join(dir,'state.json.bak'),'utf8'));
    assert.equal(backup.projects[0].events.length,0);assert.equal(JSON.parse(saved).projects[0].events.length,1);
    await writeFile(path.join(dir,'state.json'),'{"schemaVersion":1,"projects":[');
    for(const [route,options] of [['/api/v1/publications/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',{}],['/api/v1/projects',{}],['/api/v1/projects',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name:'덮어쓰기 시도'})}]]) {
      const response=await fetch(`${base}${route}`,options),data=await response.json();
      assert.equal(response.status,500);assert.equal(data.code,'STORE_UNREADABLE');assert.doesNotMatch(data.error,/JSON|position|Unexpected/);
    }
    await assert.rejects(repository.createEvent(project.id,{name:'덮어쓰기 시도'}),{code:'STORE_UNREADABLE'});
    assert.equal(await readFile(path.join(dir,'state.json'),'utf8'),'{"schemaVersion":1,"projects":[');
  }finally{await close();}
});
test('audience metrics are counted in memory and written in batches',async t=>{
  const {dir,repository,event}=await fixture({metricFlushMs:200}),file=path.join(dir,'state.json');
  const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'사용 기록 회차'})).event,{publication}=await repository.publish(event.id,demoInput(saved));
  const before=await readFile(file,'utf8');
  for(let i=0;i<20;i++) await repository.metric(publication.slug,{kind:i%4?'view':'compare'});
  assert.ok(await readFile(file,'utf8')===before,'metrics must not rewrite state.json one by one');
  assert.deepEqual((await repository.eventStats(event.id)).stats,{view:15,compare:5,ticket_out:0});
  await new Promise(r=>setTimeout(r,400));
  assert.deepEqual(JSON.parse(await readFile(file,'utf8')).publications[0].stats,{view:15,compare:5,ticket_out:0});
  await repository.metric(publication.slug,{kind:'ticket_out'});await repository.close();
  assert.deepEqual((await new Repository(dir).eventStats(event.id)).stats,{view:15,compare:5,ticket_out:1});
  await assert.rejects(repository.metric('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',{kind:'view'}),e=>e.status===404);
  // Public reads parse the store again only when state.json changed, here or in another process.
  const reads=t.mock.method(fs.promises,'readFile');syncBuiltinESMExports();
  try {
    for(let i=0;i<5;i++) await repository.publication(publication.slug);
    assert.equal(reads.mock.callCount(),0);
    await new Repository(dir).unpublish(event.id,{expectedRevision:(await new Repository(dir).getProject(event.projectId)).project.events[0].revision});
    await assert.rejects(repository.publication(publication.slug),e=>e.status===410);
  }finally{t.mock.restoreAll();syncBuiltinESMExports();}
});
test('close waits for a metrics write that is already running',async()=>{
  const {dir,repository,event}=await fixture({metricFlushMs:20}),lock=path.join(dir,'state.lock');
  const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'종료 회차'})).event,{publication}=await repository.publish(event.id,demoInput(saved));
  // Another process holds the store, so the timed batch write is still waiting when close is called.
  await writeFile(lock,'1\n');await repository.metric(publication.slug,{kind:'view'});await new Promise(r=>setTimeout(r,100));
  let closed=false;const closing=repository.close().then(()=>{closed=true;});
  await new Promise(r=>setTimeout(r,100));assert.equal(closed,false,'close must not resolve before the running write');
  await rm(lock);await closing;
  assert.deepEqual(JSON.parse(await readFile(path.join(dir,'state.json'),'utf8')).publications[0].stats,{view:1,compare:0,ticket_out:0});
});
test('the metrics route is rate limited per publication',async()=>{
  const {repository,event}=await fixture(),{base,close}=await listen(createApiHandler({repository,metricLimit:3}));
  const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'제한 회차'})).event,{publication}=await repository.publish(event.id,demoInput(saved));
  const send=slug=>fetch(`${base}/api/v1/publications/${slug}/metrics`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'view'})});
  try {
    for(let i=0;i<3;i++) assert.equal((await send(publication.slug)).status,200);
    const limited=await send(publication.slug);assert.equal(limited.status,429);assert.equal((await limited.json()).code,'RATE_LIMITED');
    assert.equal((await repository.eventStats(event.id)).stats.view,3);
  }finally{await close();}
});
test('metrics for made-up publications never use up the limit of real ones',async()=>{
  const {repository,event}=await fixture(),{base,close}=await listen(createApiHandler({repository}));
  const saved=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'가짜 주소 회차'})).event,{publication}=await repository.publish(event.id,demoInput(saved));
  const send=slug=>fetch(`${base}/api/v1/publications/${slug}/metrics`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kind:'view'})}).then(r=>r.status);
  try {
    for(let batch=0;batch<20;batch++) assert.deepEqual(await Promise.all(Array.from({length:50},(_,i)=>send(`${(batch*50+i).toString(16).padStart(8,'0')}-0000`))),Array(50).fill(404));
    assert.equal(await send(publication.slug),200);
  }finally{await close();}
});
test('stopped publications keep only a small stub; reviews per event are capped',async()=>{
  const {dir,repository,event}=await fixture(),file=path.join(dir,'state.json');
  let current=(await repository.updateEvent(event.id,{expectedRevision:1,sessionLabel:'보관 회차'})).event;
  const first=await repository.publish(event.id,demoInput(current));await repository.metric(first.publication.slug,{kind:'view'});await repository.close();
  const second=await repository.publish(event.id,demoInput(first.event));
  const stored=JSON.parse(await readFile(file,'utf8')).publications;
  assert.equal(stored[0].active,false);assert.equal(stored[0].model,undefined);assert.equal(stored[0].evidence,undefined);assert.equal(stored[0].seatMapping,undefined);assert.equal(stored[0].slug,first.publication.slug);
  assert.ok(stored[1].active&&stored[1].model);
  await assert.rejects(repository.publication(first.publication.slug),e=>e.status===410&&e.code==='PUBLICATION_STOPPED');
  assert.equal((await repository.publication(second.publication.slug)).publication.model.seats.length,2);
  current=(await repository.unpublish(event.id,{expectedRevision:second.event.revision})).event;
  assert.equal(JSON.parse(await readFile(file,'utf8')).publications.filter(p=>p.model).length,0);
  await assert.rejects(repository.publication(second.publication.slug),e=>e.status===410);
  assert.equal((await repository.eventStats(event.id)).stats.view,1);
  const state=JSON.parse(await readFile(file,'utf8')),stale={id:'old',evidenceId:'old',seatLabel:'C3',targetId:'stage',modelHash:'old',status:'matched',note:'이전 기록',createdAt:'2026-10-01T00:00:00.000Z'};
  state.projects[0].events[0].reviews=Array.from({length:1000},()=>stale);await writeFile(file,JSON.stringify(state));
  await assert.rejects(repository.addReview(event.id,{expectedRevision:current.revision,evidenceId:'old',status:'matched',note:'한도 초과 시도'}),e=>e.status===422&&/1000개/.test(e.message));
});
