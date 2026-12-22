// Requires the synthetic SQLite backup v2.db and 3abfe74 server/dist snapshot
// in $QA/baseline, captured before the implementation. Never opens a user database.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import {copyFileSync} from 'node:fs';
import {resolve, dirname} from 'node:path';
import request from 'supertest';
import {edges} from './vectors.mjs';
import {loadConfig} from '../../server/dist/src/config.js';

const qa = process.env.QA;
assert.equal(dirname(qa),resolve('node_modules/.cache/observe-qa'));
const databasePath = `${qa}/roundtrip.db`;
copyFileSync(`${qa}/v2.db`,databasePath);
for (const src of [resolve('server/dist'),resolve('server/dist'),`${qa}/baseline`]) {
  const {createApp} = await import(`${src}/src/bootstrap.js`);
  const app = await createApp({...loadConfig(),databasePath},{logger:false});
  try {
    await app.listen(Number(process.env.PORT),'127.0.0.1');
    const http = request(app.getHttpServer());
    const get = async p => (await http.get(`/api/${p}`).expect(200)).body.data;
    const projects = await get('projects');
    const old = projects.find(p=>p.name==='legacy');
    assert.equal(old.stats.rootTraceCount,2);
    const path = `projects/${old.id}/traces/point`;
    const d = await get(path);
    assert.equal(d.spans[0].timing,'inferred');
    assert.equal(d.spans[0].elapsedMs,50);
    const raw = await http.get(`/api/${path}/raw`).expect(200);
    assert.deepEqual(JSON.parse(raw.text),edges.point);
    assert.equal((await get('projects/qa-kb/documents')).summary.totalChunks,1);
    assert.equal((await get(`compare?ids=qa-kb,${old.id}`)).length,2);
    const created = projects.find(p=>p.name==='new');
    if (created || src.endsWith('/baseline')) {
      assert.equal((await get(`projects/${created.id}/traces/added`)).name,'classify');
    } else {
      const added = {runId:'added',agentName:'classify',steps:[],output:'QA'};
      const project = (await http.post('/api/projects').send({name:'new'}).expect(201)).body.data;
      await http.post(`/api/projects/${project.id}/uploads`).attach('files',Buffer.from(JSON.stringify(added)),'a.json').expect(200);
    }
    console.log(src,'legacy roots=2, 50 inferred, raw, docs, compare OK');
  } finally { await app.close(); }
}
