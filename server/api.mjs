import path from 'node:path';
import {readFile} from 'node:fs/promises';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {convertPlan,calculateSeat,InputError} from '../src/conversion.js';
import {Repository,ServiceError,modelError} from './repository.mjs';

const isLoopback=value=>['127.0.0.1','::1','::ffff:127.0.0.1'].includes(value);
const equal=(a,b)=>timingSafeEqual(createHash('sha256').update(a).digest(),createHash('sha256').update(b).digest());
// Model, photo and conversion routes take up to 3 MiB; login and audience metrics only need a few KB.
const SMALL_BODY=4*1024;
// A 6 MiB seat plan picture is 8 MiB as base64, plus its name and sizes.
const PLAN_BODY=9*1024*1024;
async function body(req,limit=3*1024*1024) {
  if(!(req.headers['content-type'] || '').startsWith('application/json')) throw new ServiceError('application/json이 필요합니다.',415);
  const tooLarge=()=>new ServiceError(`요청은 ${limit>=1024*1024?`${limit/1024/1024}MB`:`${limit/1024}KB`} 이하여야 합니다.`,413);
  if(Number(req.headers['content-length'])>limit) throw tooLarge();
  let bytes=0;const chunks=[];
  for await(const chunk of req) {bytes+=chunk.length;if(bytes>limit) throw tooLarge();chunks.push(chunk);}
  try {const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!input || Array.isArray(input) || typeof input!=='object') throw new Error();return input;} catch {throw new ServiceError('JSON을 읽지 못했습니다.',400);}
}
function convert(input) {
  try {return convertPlan(input);} catch(error) {throw modelError(error);}
}
function sightline(input) {try {return calculateSeat(input);} catch(error) {throw modelError(error);}}
async function readAsset(asset) {
  try {return await readFile(asset.path);} catch(error) {if(error.code!=='ENOENT') throw error;console.error(error);throw new ServiceError('사진을 찾을 수 없습니다.',404,'NOT_FOUND');}
}
export function createApiHandler({repository=new Repository(process.env.SIGHTCHECK_DATA_DIR || path.resolve('data')),adminToken=process.env.SIGHTCHECK_ADMIN_TOKEN || '',failureDelayMs=1000,metricLimit=300}={}) {
  const sessions=new Map();let pendingFailures=0;
  if(adminToken && adminToken.length<24) throw new Error('SIGHTCHECK_ADMIN_TOKEN은 24자 이상이어야 합니다.');
  // Every wrong token waits before its answer and only a few may wait at once. With a 24+ character
  // token this makes guessing hopeless, and unlike a per-address lockout (behind the proxy every
  // client shares one address) the operator's correct token is never refused.
  const rejectToken=async()=> {
    if(pendingFailures>=10) throw new ServiceError('잠시 후 다시 로그인하세요.',429,'RATE_LIMITED');
    pendingFailures++;try {await new Promise(resolve=>setTimeout(resolve,failureDelayMs));} finally {pendingFailures--;}
  };
  // Audience metrics need no login, so each publication accepts at most metricLimit per minute.
  // The key is the publication, not the client: behind the proxy every client has one address.
  const metricWindows=new Map();
  const metricAllowed=slug=> {
    const now=Date.now();let entry=metricWindows.get(slug);
    if(!entry || entry.until<=now) {
      if(metricWindows.size>=1000) for(const [key,value] of metricWindows) if(value.until<=now) metricWindows.delete(key);
      if(metricWindows.size>=1000) return false;
      entry={count:0,until:now+60000};metricWindows.set(slug,entry);
    }
    return ++entry.count<=metricLimit;
  };
  return async function api(req,res) {
    const send=(status,data,headers={})=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers});res.end(JSON.stringify(data));};
    try {
      let pathname;try {pathname=new URL(req.url,'http://localhost').pathname;} catch {throw new ServiceError('요청 주소를 읽지 못했습니다.',400);}
      if(!pathname.startsWith('/api/')) return false;
      if(pathname==='/api/health' && req.method==='GET') {send(200,{ok:true,engineVersion:'0.3.0',storage:'filesystem',maxSeats:300,maxVenueSeats:5000,authMode:adminToken?'token':'local'});return true;}
      const isPublic=/^\/api\/v1\/publications\/[a-f0-9-]+(?:\/assets\/[a-f0-9-]+|\/metrics)?$/.test(pathname);
      let host='';try {host=new URL(`http://${req.headers.host || 'invalid'}`).hostname;} catch {}
      // A proxy on the same PC also connects from loopback, so a forwarded request is never local.
      const proxied=Object.keys(req.headers).some(name=>name==='forwarded'||name==='via'||name.startsWith('x-forwarded-'));
      const local=!proxied&&isLoopback(req.socket.remoteAddress)&&['127.0.0.1','localhost','[::1]'].includes(host);
      const cookies=Object.fromEntries((req.headers.cookie || '').split(';').map(p=>p.trim().split('=')));
      const session=sessions.get(cookies.sightcheck_session),bearer=(req.headers.authorization || '').replace(/^Bearer /,'');
      const authenticated=adminToken?(!!session&&session>Date.now())|| (!!bearer&&equal(bearer,adminToken)):local;
      if(!['GET','HEAD'].includes(req.method)) {
        const origin=req.headers.origin;
        if((origin&&origin!==`http://${req.headers.host}`&&origin!==`https://${req.headers.host}`)||req.headers['sec-fetch-site']==='cross-site') throw new ServiceError('다른 출처의 브라우저 요청은 허용하지 않습니다.',403);
      }
      if(pathname==='/api/v1/auth') {
        if(req.method==='GET') {send(200,{mode:adminToken?'token':'local',authenticated});return true;}
        if(req.method==='DELETE') {sessions.delete(cookies.sightcheck_session);send(200,{ok:true},{'Set-Cookie':'sightcheck_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0'});return true;}
        if(req.method!=='POST') throw new ServiceError('허용하지 않는 요청입니다.',405);
        if(!adminToken) {if(!local) throw new ServiceError('로컬 모드는 이 PC에서만 사용할 수 있습니다.',403);send(200,{authenticated:true});return true;}
        const input=await body(req,SMALL_BODY);
        if(typeof input.token!=='string'||!equal(input.token,adminToken)) {await rejectToken();throw new ServiceError('운영자 접근 키가 올바르지 않습니다.',401,'AUTH_FAILED');}
        for(const [id,expiry] of sessions)if(expiry<Date.now())sessions.delete(id);
        const id=randomBytes(32).toString('hex');sessions.set(id,Date.now()+8*3600000);
        // Token mode is only for use behind HTTPS, so the session cookie is always Secure.
        send(200,{authenticated:true},{'Set-Cookie':`sightcheck_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800; Secure`});return true;
      }
      if(!isPublic&&!authenticated&&adminToken&&bearer) await rejectToken();
      if(!isPublic&&!authenticated) throw new ServiceError(adminToken?'운영자 로그인이 필요합니다.':'로컬 모드는 이 PC에서만 사용할 수 있습니다.',adminToken?401:403,'AUTH_REQUIRED');
      if(pathname==='/api/v1/convert'||pathname==='/api/v1/sightline') {if(req.method!=='POST') throw new ServiceError('POST 요청이 필요합니다.',405);const input=await body(req);send(200,pathname.endsWith('/convert')?convert(input):sightline(input));return true;}
      if(pathname==='/api/v1/projects') {if(req.method==='GET')send(200,await repository.listProjects());else if(req.method==='POST')send(201,await repository.createProject(await body(req)));else throw new ServiceError('허용하지 않는 요청입니다.',405);return true;}
      let match=pathname.match(/^\/api\/v1\/projects\/([a-f0-9-]+)(\/events)?$/);
      if(match) {if(!match[2]&&req.method==='GET')send(200,await repository.getProject(match[1]));else if(match[2]&&req.method==='POST')send(201,await repository.createEvent(match[1],await body(req)));else throw new ServiceError('허용하지 않는 요청입니다.',405);return true;}
      match=pathname.match(/^\/api\/v1\/events\/([a-f0-9-]+)\/plan-image$/);
      if(match) {
        if(req.method==='PUT')send(200,await repository.setPlanImage(match[1],await body(req,PLAN_BODY)));
        else if(req.method==='DELETE')send(200,await repository.removePlanImage(match[1],await body(req,SMALL_BODY)));
        else throw new ServiceError('허용하지 않는 요청입니다.',405);return true;
      }
      match=pathname.match(/^\/api\/v1\/events\/([a-f0-9-]+)(?:\/(evidence|reviews|publish|unpublish|stats))?$/);
      if(match) {
        const id=match[1],action=match[2];
        if(action==='stats'&&req.method==='GET')send(200,await repository.eventStats(id));
        else if(!action&&req.method==='PATCH')send(200,await repository.updateEvent(id,await body(req)));
        else if(action&&req.method==='POST'&&action!=='stats') {const method={evidence:'addEvidence',reviews:'addReview',publish:'publish',unpublish:'unpublish'}[action];send(200,await repository[method](id,await body(req)));}
        else throw new ServiceError('허용하지 않는 요청입니다.',405);return true;
      }
      match=pathname.match(/^\/api\/v1\/publications\/([a-f0-9-]+)(?:\/(assets\/([a-f0-9-]+)|metrics))?$/);
      if(match) {
        if(!match[2]&&req.method==='GET')send(200,await repository.publication(match[1]));
        else if(match[2]==='metrics'&&req.method==='POST') {
          const input=await body(req,SMALL_BODY);
          // Only a live publication gets a window: made-up slugs (404) and stopped ones (410) must
          // not fill the table, which would refuse every real publication for a minute.
          await repository.publication(match[1]);
          if(!metricAllowed(match[1])) throw new ServiceError('사용 기록 요청이 너무 많습니다. 잠시 후 다시 시도하세요.',429,'RATE_LIMITED');
          send(200,await repository.metric(match[1],input));
        }
        else if(match[3]&&req.method==='GET') {const asset=await repository.asset(match[3],match[1]),data=await readAsset(asset);res.writeHead(200,{'Content-Type':asset.mime,'Content-Length':data.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);}
        else throw new ServiceError('허용하지 않는 요청입니다.',405);return true;
      }
      match=pathname.match(/^\/api\/v1\/assets\/([a-f0-9-]+)$/);
      if(match&&req.method==='GET') {const asset=await repository.asset(match[1]),data=await readAsset(asset);res.writeHead(200,{'Content-Type':asset.mime,'Content-Length':data.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(data);return true;}
      throw new ServiceError('API를 찾을 수 없습니다.',404,'NOT_FOUND');
    } catch(error) {
      // Only the project's own errors carry text meant for users; anything else may hold paths or internals.
      if(error instanceof ServiceError||error instanceof InputError) {send(error.status||422,{error:error.message,code:error.code||'INVALID_INPUT',field:error.field||undefined});return true;}
      console.error(error);
      const storage=typeof error?.code==='string'&&/^E[A-Z]+$/.test(error.code);
      send(500,{error:storage?'저장소 처리에 실패했습니다. 서버 로그와 저장 경로를 확인하세요.':'서버에서 요청을 처리하지 못했습니다. 서버 로그를 확인하세요.',code:storage?'STORAGE_ERROR':'SERVER_ERROR'});
    }
    return true;
  };
}
export const dataDirectory=path.resolve(process.env.SIGHTCHECK_DATA_DIR || 'data');
const defaultRepository=new Repository(dataDirectory);
export const handleApi=createApiHandler({repository:defaultRepository});
// Writes buffered audience metrics; call before the process exits.
export function closeApi() {return defaultRepository.close();}
export async function publicationPolicy(slug) {return (await defaultRepository.publication(slug)).publication.allowedOrigins;}
