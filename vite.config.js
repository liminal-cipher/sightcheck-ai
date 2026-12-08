import { defineConfig, normalizePath } from 'vite';
import { handleApi, dataDirectory, closeApi } from './server/api.mjs';
// The default data directory sits under the Vite root, so keep it away from the static file server.
// Setting fs.deny replaces Vite's own list, so its 8.3 defaults are repeated here.
const dataGlob = `${normalizePath(dataDirectory).replace(/[()[\]{}*?!+@]/g, '\\$&')}/**`;
export default defineConfig({server:{cors:false,fs:{deny:['.env','.env.*','*.{crt,pem,key,p12,pfx,cer,der}','.npmrc','.yarnrc.yml','**/.git/**',dataGlob]}},build:{rollupOptions:{input:{main:'index.html',operator:'operator.html',viewer:'viewer.html',integration:'integration.html'}}},plugins:[{name:'sightcheck-api', configureServer(server) {
  server.middlewares.use((req,res,next) => {handleApi(req,res).then(handled => {if (!handled) next();}).catch(next);});
}, buildEnd() {return closeApi();}}]});
