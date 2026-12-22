// HTTP acceptance against a fresh, isolated Observe instance started with qa.sh.
import assert from 'node:assert/strict';
import {orders,classify,rag,edges,expected} from './vectors.mjs';

const [port,phase] = process.argv.slice(2);
assert(process.env.QA && /^\d+$/.test(port), 'Use qa.sh node …/check.mjs <QA port> [full]');
export async function api(path, body, method = body ? 'POST' : 'GET') {
  const form = body instanceof FormData;
  const res = await fetch(`http://127.0.0.1:${port}/api/${path}`, {
    method,redirect:'error',headers:form?{}:{'Content-Type':'application/json'},
    body:form ? body : JSON.stringify(body),
  });
  const data = await res.json();
  if (path.endsWith('/raw')) return data;
  assert(res.ok && data.success, `${path} ${res.status}: ${data.message}`);
  return data.data;
}
export async function upload(id, records, mode = 'interval') {
  const files = new FormData();
  files.append('timingMode', mode);
  files.append('files', new Blob([records.map(r => JSON.stringify(r)).join('\n')]),'fixture.jsonl');
  return api(`projects/${id}/uploads`,files);
}
export const create = async name => (await api('projects',{name})).id;
const [A,B,C] = orders;
const ids = {};
for (const [name,input] of Object.entries({orders:[C,A,B],classify:[classify],mixed:[classify,rag]})) {
  const id = ids[name] = await create(name);
  const base = `projects/${id}`;
  assert.equal((await api(base)).kbId,null);
  const first = await upload(id,input);
  assert.equal(first.created,input.length,JSON.stringify(first.files));
  assert.equal((await upload(id,input)).unchanged,input.length);
  const project = await api(base);
  assert(project.hasAgent && project.hasRag === (name==='mixed'));
  const list = await api(`${base}/traces`);
  const {summary:s} = await api(`${base}/analytics`);
  const roots = name==='mixed'?2:1;
  assert.equal(list.total,roots);
  assert.equal(s.totalRequests,roots);
  assert.equal(project.stats.rootTraceCount,roots);
  const detail = `${base}/traces/${A.runId}`;
  const a = await api(detail);
  assert.deepEqual(await api(`${detail}/raw`),name==='orders'?A:classify);
  if (name==='orders') {
    for (const k of ['inputTokens','outputTokens','totalTokens','stepErrorCount']) assert.equal(s[k],expected[k],k);
    assert.equal(s.executionErrorRequests,1);
    assert.equal(s.errorCount,0);
    assert.equal(a.hasOutput,true);
    const tool = a.spans.find(x=>x.name==='lookup_order');
    assert(tool.mcp && tool.execution==='failed' && tool.elapsedMs===0 && tool.timing==='recorded');
    for (const [child,parent] of [[C,B],[B,A]]) {
      assert.equal((await api(`${base}/traces/${child.runId}`)).parentTraceId,parent.runId);
    }
  } else {
    assert.equal(a.name,'classify');
    assert.equal(a.totalTokens,null);
    assert.equal(a.cost.amount,null);
    assert.equal(a.cost.status,'no_usage');
    if (name==='mixed') for (const source of ['elpis-agent','elpis-rag']) {
      assert.equal((await api(`${base}/analytics?source=${source}`)).summary.totalRequests,1);
      assert.equal((await api(`${base}/traces?source=${source}`)).total,1);
    }
  }
  console.log(name,id,roots,'roots',s.totalTokens,'tokens',s.executionErrors,'execution errors');
}
const ops = ids.ops = await create('operations');
await upload(ops,[edges.point,edges.corrected,edges.parallel,edges.retry,edges.invalid]);
const step = name => api(`projects/${ops}/traces/${name}`);
assert.equal((await step('point')).spans[0].elapsedMs,0);
assert.equal((await upload(ops,[edges.point],'legacy-point')).updated,1);
assert.equal((await step('point')).spans[0].elapsedMs,50);
assert.equal((await step('corrected')).blockedSteps,1);
assert.equal((await step('retry')).retries,1);
const parallel = await step('parallel');
assert.equal(parallel.durationMs,100);
assert.equal(parallel.spans.reduce((n,x)=>n+x.elapsedMs,0),160);
assert(parallel.spans[0].sandbox && !parallel.spans[1].sandbox && !parallel.spans[1].mcp);
console.log('operations',ops,'point 0 → ~50, parallel 100/160, provenance + rejection + retry OK');
if (phase==='full') await (await import('./full.mjs')).check({ids,api,create,upload});
