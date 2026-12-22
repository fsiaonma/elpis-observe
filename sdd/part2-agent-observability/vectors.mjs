// Synthetic only. Import in tests, or run via qa.sh to materialize example files.
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const t = Date.parse('2026-12-01T08:00:00Z');
const at = (start, end = start) => ({ startedAt: t + start, endedAt: t + end });
const iso = n => new Date(t + n).toISOString();
const run = (runId, agentName, steps, output = '已发货', start = 0) =>
  ({ runId, agentName, input: 'QA_PRIVATE_input', createdAt: iso(start), steps, output });
const plan = (n, i, o) => ({ type: 'plan', iteration: 1, ...at(n, n+5),
  ...(i == null ? {} : { model: 'qa-model', usage: { inputTokens:i, outputTokens:o, totalTokens:i+o } }) });
const delegate = (child, start, end) => ({ type:'delegation', agent:child.agentName,
  childRunId:child.runId, status:'done', ...at(start,end), steps:child.steps });
const lookup = { type:'tool', name:'lookup_order', source:'mcp', args:{id:'QA_PRIVATE_id'},
  ...at(22), error:{code:'TOOL_ERROR', message:'QA_PRIVATE_error'} };
const success = { type:'tool', name:'lookup_order', ...at(24,26), result:'QA_PRIVATE_result' };
const final = { type:'final', output:'已发货', ...at(90) };
function order(fixed) {
  const C = run('order-grand','shipping',[plan(32,10,5)],'sent',30);
  const B = run('order-child','warehouse',[plan(12,40,10),fixed ? success : lookup,delegate(C,30,42)],'sent',10);
  const A = run('order-root','orders',[plan(0,100,20),delegate(B,10,70),final]);
  return [A,B,C];
}
export const orders = order(false), repaired = order(true);
const [A,B,C] = orders;
export const references = orders.map(r => ({...r,steps:r.steps.map(s =>
  s.type === 'delegation' ? {...s,steps:undefined} : s)}));
export const classify = run(A.runId,'classify',[plan(0),{...final,output:'positive'}],'positive');
export const rag = { traceId:'rag-1', knowledgeBaseId:'qa-kb', kind:'retrieval', requestId:'qa',
  createdAt:iso(100), steps:[{name:'Retrieval',stepId:'r',status:'ok',startTime:iso(0),endTime:iso(100),
    durationMs:100,input:{question:'Delivery?'},output:{hits:[{chunkId:'q1',documentId:'doc',score:0.91}]}}] };
export const edges = {
  parallel:run('parallel','ops',[{...success,...at(0,100),sandbox:{operation:'read',executionId:'qa-1',status:'success'}},
    {...success,name:'sandbox_guess',...at(20,80)}]),
  point:run('point','ops',[{...success,...at(50)}]),
  invalid:run('invalid','ops',[{...success,...at(80,10)},{type:'skill',name:'missing_time'}]),
  corrected:run('corrected','ops',[{...lookup,error:{code:'GUARDRAIL_BLOCKED'}},success,final]),
  retry:run('retry','ops',[lookup,success,final]),
  unknown:run('unknown','ops',[{...lookup,error:'QA_PRIVATE_unknown'}]),
  empty:run('empty','ops',[],''),
  planned:{runId:'planned',steps:[{type:'plan',action:{type:'tool',name:'lookup_order'}}]},
  tooMany:run('too-many','ops',Array(101).fill(success)),
};
export const expected = {totalRequests:1,inputTokens:150,outputTokens:35,totalTokens:185,
  amount:0.00044,stepErrorCount:1,wall:100,cumulative:160,legacy:50,interval:0};
export const preview = { suite:'shipping',variant:{label:'before'},caseId:'shipping-1',input:'查询合成订单',
  assert:{stepsCalled:['lookup_order'],stepsSucceeded:['lookup_order'],outputContainsAny:['已发货']},output:'已发货' };
export function handoff(projectId, fixed) {
  const {suite,caseId,input,assert,output} = preview;
  const variant = {label:fixed?'after':'before'};
  const p = {type:'plan'};
  const action = {type:'tool',name:'lookup_order',...(fixed ? {} : {error:{code:'TOOL_ERROR'}})};
  const steps = [p,{type:'delegation',steps:[p,action,{type:'delegation',steps:[p]}]}];
  return {batch:{schemaVersion:1,suite,variant,cases:[{caseId,input,assert}],observations:[{caseId,output,steps}]},
    origin:{projectId,runId:A.runId,suite,variant,caseId}};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const qa = process.env.QA;
  if (!qa || dirname(qa) !== resolve('node_modules/.cache/observe-qa')) throw Error('Use qa.sh');
  const save = (file, value) => {
    const path = resolve(qa,file+'.json');
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,JSON.stringify(value,null,2));
  };
  for (const r of [A,B,C]) save('orders/'+r.runId,r);
  for (const [k,r] of Object.entries(edges)) save('edges/'+k,r);
  save('classify',classify);
  save('fixed',repaired[0]);
  save('rag/knowledge-bases/qa-kb',{id:'qa-kb',name:'Shipping KB'});
  save('rag/documents/doc/meta',{knowledgeBaseId:'qa-kb',id:'doc',name:'Guide.txt'});
  save('rag/documents/doc/chunks',[{chunkId:'q1',content:'Synthetic delivery guide'}]);
  save('rag/rag-traces/qa',rag);
  console.log('Synthetic fixtures:',qa);
}
