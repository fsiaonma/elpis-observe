// Run via qa.sh after VITE_BASE=/elpis-observe/demo/ npm run build:demo.
import assert from 'node:assert/strict';
import {cpSync, mkdirSync, readdirSync, readFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import express from 'express';

const qa = process.env.QA;
assert.equal(dirname(qa),resolve('node_modules/.cache/observe-qa'));
const root = resolve(qa,'site/elpis-observe');
mkdirSync(root,{recursive:true});
cpSync('docs',root,{recursive:true});
cpSync('dashboard/dist',`${root}/demo`,{recursive:true});
assert(readFileSync(`${root}/demo/index.html`,'utf8').includes('/elpis-observe/demo/assets/'));
for (const file of readdirSync(root,{recursive:true})) {
  assert(!/\.(db|sqlite|jsonl)$/.test(file), file);
  if (/\.(html|js|css|json)$/.test(file)) {
    assert(!/QA_PRIVATE|\/Users\/samsmile|aiRadarData\.json/.test(readFileSync(resolve(root,file),'utf8')),file);
  }
}
const app = express();
app.use((req,res,next)=>{
  res.on('finish',()=>console.log(res.statusCode,req.path));
  next();
});
app.use('/elpis-observe',express.static(root));
app.listen(Number(process.env.PORT),'127.0.0.1',()=>console.log('Static only, PID',process.pid));
