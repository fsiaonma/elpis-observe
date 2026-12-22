import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { orders, references, repaired, preview, handoff, rag, edges } from './vectors.mjs';

export async function check({ids, api, create, upload}) {
  const [A,B,C] = orders;
  const base = `projects/${ids.orders}`;
  const summary = async id => (await api(`projects/${id}/analytics`)).summary;
  assert.equal((await summary(ids.orders)).cost.status,'unknown');
  await api('settings/pricing/models/qa-model',{inputPerMillion:2,outputPerMillion:4},'PUT');
  const priced = await summary(ids.orders);
  assert(Math.abs(priced.cost.amount-0.00044)<1e-12);
  assert.equal(priced.latencySamples,1);
  assert.equal(priced.executionErrorRate,1);
  const filter = 'source=elpis-agent&name=orders&from=1796112000000&to=1796198400000';
  assert.equal((await api(`${base}/analytics?${filter}`)).summary.totalRequests,1);
  assert.equal((await api(`${base}/traces?${filter}&hasExecutionError=true`)).total,1);
  assert.deepEqual((await api(`${base}/filters`)).names,['orders']);
  assert.equal((await api(`projects/${ids.ops}/traces?hasExecutionError=true`)).total,1);
  const ref = await create('references');
  const get = (id,trace) => api(`projects/${id}/traces/${trace}`);
  await upload(ref,[references[0]]);
  assert.equal((await get(ref,A.runId)).coverage,'missing');
  await upload(ref,references.slice(1));
  const filled = await get(ref,A.runId);
  assert.equal(filled.totalTokens,185);
  assert.equal(filled.executionErrors,1);
  assert.equal((await summary(ref)).stepErrorCount,1);
  await api(`projects/${ref}/traces/${B.runId}`,undefined,'DELETE');
  assert.equal((await summary(ref)).totalRequests,2);
  await upload(ref,[A]);
  assert.equal((await get(ref,C.runId)).parentTraceAvailable,false);
  assert.equal((await summary(ref)).totalRequests,1);
  await upload(ref,[repaired[1]]);
  assert.equal((await get(ref,A.runId)).coverage,'conflict');
  assert.equal((await summary(ref)).totalTokens,185);
  await upload(ref,[{...A,steps:A.steps.slice(0,1)}]);
  assert.equal((await summary(ref)).totalRequests,2);
  console.log('filters, pricing, missing → filled → delete → conflict → replace OK');

  const afterId = await create('orders repaired');
  await upload(afterId,[repaired[0]]);
  for (const [id,fixed] of [[ids.orders,false],[afterId,true]]) {
    const variant = {label:fixed?'after':'before'};
    const url = `projects/${id}/traces/${A.runId}/eval-preview`;
    const {batch,origin,warnings} = await api(url,{...preview,variant});
    assert.deepEqual({batch,origin},handoff(id,fixed));
    assert.deepEqual(warnings,[]);
    assert(!JSON.stringify({batch,origin}).includes('QA_PRIVATE'));
    const noAnswer = await api(url,{...preview,output:undefined});
    assert(!('output' in noAnswer.batch.observations[0]) && noAnswer.warnings.length);
    writeFileSync(`${process.env.QA}/${variant.label}.json`,JSON.stringify(batch));
  }
  const big = { ...preview,input:'\u0001'.repeat(2048),output:'\u0001'.repeat(8192),
    assert:{outputContainsAny:Array(16).fill('\u0001'.repeat(128))} };
  await assert.rejects(api(`${base}/traces/${A.runId}/eval-preview`,big),/400/);
  console.log('actual Eval JSON + origins verified; omitted output & >64 KiB checked',afterId);

  const costs = await create('cost coverage');
  await api(`projects/${costs}`,{defaultModel:'qa-model'},'PATCH');
  const p = A.steps[0];
  const variants = {zero:[{...p,usage:{inputTokens:0,outputTokens:0,totalTokens:0}}],
    partial:[p,{...p,model:'unpriced'}],assumed:[{...p,model:undefined}],total:[{...p,usage:{totalTokens:88}}]};
  await upload(costs,Object.entries(variants).map(([runId,steps])=>({...A,runId,agentName:runId,steps})));
  for (const [name,status] of Object.entries({zero:'complete',partial:'partial',assumed:'complete',total:'unknown'})) {
    const d = await get(costs,name);
    const s = (await api(`projects/${costs}/analytics?name=${name}`)).summary;
    assert.equal(d.cost.status,status,name);
    assert.deepEqual(d.cost,s.cost);
    if (name==='zero') assert.equal(s.cost.amount,0);
    if (name==='assumed') assert(s.cost.assumedModel);
  }
  console.log('cost coverage',costs,'zero / partial / default / total-only OK');
  const form = new FormData();
  form.append('files',new Blob([JSON.stringify({success:true,data:rag})]),'rag.json');
  const routed = await api('uploads/auto',form);
  const kb = routed.routedKbs[0].id;
  const sync = await api('sync',{dataDir:process.env.ELPIS_RAG_DATA_DIR});
  assert.equal(sync.documentsSynced,1);
  assert.equal(sync.chunksSynced,1);
  assert.equal(sync.tracesUnchanged,1);
  assert.equal((await api(`projects/${kb}/documents`)).summary.totalChunks,1);
  assert.equal((await api(`compare?ids=${kb},${ids.mixed}`)).length,2);
  assert.deepEqual(await api(`projects/${kb}/traces/${rag.traceId}/raw`),rag);
  await upload(ids.ops,[edges.unknown,edges.empty,edges.planned]);
  console.log('RAG routed, synced, documents, compare and raw OK',kb);
}
