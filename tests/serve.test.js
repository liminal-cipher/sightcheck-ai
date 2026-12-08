import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {fileURLToPath} from 'node:url';

// scripts/serve.mjs runs the built bundle, so this test needs `npm run build` first.
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const built=existsSync(path.join(root,'dist/server/api.mjs'));
const freePort=()=>new Promise(resolve=>{const server=net.createServer().listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});});
function raw(port,request){return new Promise((resolve,reject)=>{const socket=net.connect(port,'127.0.0.1',()=>socket.end(request));let data='';socket.on('data',d=>data+=d).on('end',()=>resolve(data)).on('error',reject);});}

test('serve.mjs refuses the server bundle and survives malformed URLs',{skip:!built&&'needs npm run build'},async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'sightcheck-test-')),port=await freePort();
  const child=spawn(process.execPath,['scripts/serve.mjs'],{cwd:root,env:{...process.env,SIGHTCHECK_PORT:String(port),SIGHTCHECK_HOST:'127.0.0.1',SIGHTCHECK_DATA_DIR:dir,SIGHTCHECK_ADMIN_TOKEN:''},stdio:['ignore','pipe','pipe']});
  try {
    await new Promise((resolve,reject)=>{child.stdout.on('data',d=>{if(String(d).includes(`:${port}/`))resolve();});child.once('exit',code=>reject(new Error(`serve.mjs exited with ${code}`)));});
    const base=`http://127.0.0.1:${port}`;
    for(const pathname of ['/server/api.mjs','/server/demo.mjs','/Server/api.mjs','/server%2Fapi.mjs']) assert.equal((await fetch(base+pathname)).status,404,pathname);
    assert.equal((await fetch(`${base}/operator.html`)).status,200);
    assert.match(await raw(port,'GET //[ HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n'),/^HTTP\/1\.1 400 /);
    assert.equal((await fetch(`${base}/api/health`)).status,200);assert.equal(child.exitCode,null);
  }finally{
    if(child.exitCode===null) {const exited=new Promise(resolve=>child.once('exit',resolve));child.kill();await exited;}
    await rm(dir,{recursive:true,force:true});
  }
});
