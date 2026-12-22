// Read only the pinned Eval modules. Transpile in memory; resolve framework and zod in Eval.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const cwd = resolve('../elpis-eval');
const git = (...args) => execFileSync('git',args,{cwd,encoding:'utf8'}).trim();
const version = 'a968e5dc3e626c024163213f72c28589aff26a55';
assert.equal(git('rev-parse','HEAD'),version);
const req = createRequire(resolve(cwd,'package.json'));
assert.equal(req('./node_modules/@fsiaonma/elpis/package.json').version,'2.2.0');
const cache = new Map();
function load(path) {
  const source = git('show',`${version}:app/${path}.ts`);
  const {outputText} = ts.transpileModule(source,{compilerOptions:{
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,
  }});
  const exports = {};
  const imports = name => name.startsWith('.') ? cache.get('domain/agent-eval') : req(name);
  new Function('exports','require',outputText)(exports,imports);
  cache.set(path,exports);
  return exports;
}
const {SCORER} = load('domain/agent-eval');
const {preflightAgent} = load('domain/agent-import');
const {snapshotOf} = load('domain/agent-snapshot');
const {evaluateAgent} = load('engine/agent-eval');
const {compareAgent} = load('engine/agent-compare');
const runs = ['before','after'].map(label=>{
  const text = readFileSync(`${process.env.QA}/${label}.json`,'utf8');
  const {batch,missing} = preflightAgent(text);
  assert.deepEqual(missing,[]);
  const result = evaluateAgent(batch);
  const verdicts = result.cases[0].rules.map(r=>r.status);
  assert.deepEqual(verdicts,['passed',label==='before'?'failed':'passed','passed']);
  console.log(label,verdicts);
  // Local comparison context only, never part of the export or a persisted Eval run.
  return {...result,projectId:'qa',suite:batch.suite,variant:batch.variant,
    status:'completed',snapshot:snapshotOf(batch),scorer:SCORER};
});
const comparison = compareAgent(...runs);
assert.equal(comparison.counts.fixed,1);
console.log(version,SCORER,comparison.counts,comparison.common);
