import type Database from 'better-sqlite3';
import { persistDerivedRollups } from '../traces/tree.js';

interface AgentTrace {
  id: number;
  trace_id: string;
  metadata: string;
  parent_trace_id: string | null;
}

interface DelSpan {
  owner: string;
  span_id: string;
  parent_span_id: string | null;
  depth: number;
  linked_trace_id: string;
  type: string;
}

/**
 * 同项目、同源 Agent 直接父子。
 * 嵌套 delegation 的父 ID 取该层实际 childRunId，不把孙运行挂到祖先文件。
 * 中间文件缺失时仍把子运行记为实际父 runId，以便去重；详情跳转只看文件是否存在。
 * 多父 / 自指 / 环：拒绝歧义边，涉及文件独立成根并标 conflict。
 */
export function rebuildAgentGraph(db: Database.Database, projectId: string): void {
  const traces = db
    .prepare(
      `SELECT id, trace_id, metadata, parent_trace_id FROM traces WHERE project_id = ? AND source = 'elpis-agent'`,
    )
    .all(projectId) as AgentTrace[];
  const byId = new Map(traces.map((t) => [t.trace_id, t]));

  const spans = db
    .prepare(
      `SELECT t.trace_id AS owner, s.span_id, s.parent_span_id, s.depth, s.linked_trace_id, s.type
         FROM spans s JOIN traces t ON t.id = s.trace_pk
        WHERE t.project_id = ? AND t.source = 'elpis-agent'`,
    )
    .all(projectId) as DelSpan[];

  const spanKey = (owner: string, spanId: string) => `${owner}\0${spanId}`;
  const spanMap = new Map(spans.map((s) => [spanKey(s.owner, s.span_id), s]));

  const parentCandidates = new Map<string, Set<string>>();
  const conflictIds = new Set<string>();

  for (const s of spans) {
    if (s.type !== 'delegation' || !s.linked_trace_id) continue;
    const parentRun = actualParentRun(s, spanMap);
    if (!parentRun) continue;
    if (parentRun === s.linked_trace_id) {
      conflictIds.add(s.owner);
      if (byId.has(s.linked_trace_id)) conflictIds.add(s.linked_trace_id);
      continue;
    }
    const set = parentCandidates.get(s.linked_trace_id) ?? new Set<string>();
    set.add(parentRun);
    parentCandidates.set(s.linked_trace_id, set);
  }

  const parentOf = new Map<string, string | null>();
  for (const t of traces) {
    const owners = parentCandidates.get(t.trace_id);
    if (!owners || owners.size === 0) {
      parentOf.set(t.trace_id, null);
      continue;
    }
    if (owners.size > 1) {
      parentOf.set(t.trace_id, null);
      conflictIds.add(t.trace_id);
      for (const p of owners) conflictIds.add(p);
      continue;
    }
    parentOf.set(t.trace_id, [...owners][0]!);
  }

  for (const t of traces) {
    const seen = new Set<string>();
    let cur: string | null = t.trace_id;
    while (cur) {
      if (seen.has(cur)) {
        for (const id of seen) {
          parentOf.set(id, null);
          conflictIds.add(id);
        }
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur) ?? null;
    }
  }

  const updateParent = db.prepare(
    'UPDATE traces SET parent_trace_id = ? WHERE project_id = ? AND trace_id = ?',
  );

  for (const t of traces) {
    const next = parentOf.get(t.trace_id) ?? null;
    if (t.parent_trace_id !== next) {
      updateParent.run(next, projectId, t.trace_id);
    }
  }

  persistDerivedRollups(db, projectId);
}

function actualParentRun(span: DelSpan, spanMap: Map<string, DelSpan>): string | null {
  if (span.depth === 0 || !span.parent_span_id) return span.owner;
  let parentId: string | null = span.parent_span_id;
  while (parentId) {
    const parent = spanMap.get(`${span.owner}\0${parentId}`);
    if (!parent) return span.owner;
    if (parent.type === 'delegation' && parent.linked_trace_id) return parent.linked_trace_id;
    parentId = parent.parent_span_id;
  }
  return span.owner;
}
