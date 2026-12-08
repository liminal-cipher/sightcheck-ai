import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('dev server sends no CORS headers and never serves the data directory',async()=>{
  // Same layout as the default: the data directory inside the Vite root.
  const dir=await mkdtemp(path.join(os.tmpdir(),'sightcheck-test-')),data=path.join(dir,'data');
  await mkdir(path.join(data,'assets'),{recursive:true});await writeFile(path.join(data,'state.json'),'{"schemaVersion":1,"projects":[],"publications":[],"assets":[]}');await writeFile(path.join(dir,'hello.txt'),'hello');
  process.env.SIGHTCHECK_DATA_DIR=data;
  const server=await createServer({configFile:path.join(root,'vite.config.js'),root:dir,logLevel:'silent',clearScreen:false,optimizeDeps:{noDiscovery:true,entries:[]},server:{host:'127.0.0.1',port:0}});
  try {
    await server.listen();const base=`http://127.0.0.1:${server.httpServer.address().port}`;
    assert.equal(await (await fetch(`${base}/hello.txt`)).text(),'hello');
    for(const pathname of ['/data/state.json',`/@fs/${data.replaceAll('\\','/')}/state.json`]) assert.equal((await fetch(base+pathname)).status,403,pathname);
    const response=await fetch(`${base}/api/v1/projects`,{headers:{Origin:'http://localhost:9999'}});
    assert.equal(response.status,200);assert.equal(response.headers.get('access-control-allow-origin'),null);
  }finally{await server.close();delete process.env.SIGHTCHECK_DATA_DIR;await rm(dir,{recursive:true,force:true});}
});
