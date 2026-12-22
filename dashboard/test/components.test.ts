import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import CostText from '../src/components/CostText.vue';
import HitsTable from '../src/components/HitsTable.vue';
import JsonNode from '../src/components/JsonNode.vue';
import LangSwitch from '../src/components/LangSwitch.vue';
import SpanTree from '../src/components/SpanTree.vue';
import ValueView from '../src/components/ValueView.vue';
import { lang, LANGUAGE_STORAGE_KEY, setLang } from '../src/lib/i18n';
import { extractHits } from '../src/lib/trace';
import { cost, detail, span } from './helpers';

afterEach(() => {
  setLang('en');
  localStorage.removeItem(LANGUAGE_STORAGE_KEY);
});

describe('LangSwitch', () => {
  it('switches between English and Chinese and reflects active state', async () => {
    const w = mount(LangSwitch);
    const enBtn = w.find('[data-lang="en"]');
    const zhBtn = w.find('[data-lang="zh"]');
    expect(enBtn.attributes('aria-pressed')).toBe('true');
    expect(zhBtn.attributes('aria-pressed')).toBe('false');

    await zhBtn.trigger('click');
    expect(lang.value).toBe('zh');
    expect(zhBtn.attributes('aria-pressed')).toBe('true');
    expect(enBtn.attributes('aria-pressed')).toBe('false');

    await enBtn.trigger('click');
    expect(lang.value).toBe('en');
  });
});

describe('CostText', () => {
  it('marks unknown cost instead of printing zero', () => {
    const w = mount(CostText, { props: { cost: cost({ status: 'unknown', unpricedTokens: 1700 }), currency: 'USD' } });
    expect(w.text()).toBe('Unknown');
    expect(w.classes()).toContain('unknown');
    expect(w.text()).not.toContain('0');
  });

  it('flags amounts priced with the project default model as estimates', () => {
    const w = mount(CostText, {
      props: { cost: cost({ status: 'complete', amount: 0.0125, pricedTokens: 1700, assumedModel: true }), currency: 'CNY' },
    });
    expect(w.text()).toBe('¥0.0125est.');
    expect(w.classes()).not.toContain('unknown');
  });
});

describe('JsonNode', () => {
  it('renders nested data and collapses below the expand depth', async () => {
    const w = mount(JsonNode, { props: { value: { a: 1, list: [{ deep: 'x' }], s: 'hi', n: null }, expandDepth: 1 } });
    expect(w.findAll('.key').map((k) => k.text())).toEqual(['a', 'list', 's', 'n']);
    expect(w.text()).toContain('"hi"');
    expect(w.text()).toContain('null');
    expect(w.text()).not.toContain('deep');

    await w.find('.summary').trigger('click');
    await w.find('.summary').trigger('click');
    expect(w.text()).toContain('deep');
    expect(w.text()).toContain('"x"');
  });

  it('truncates very long strings until asked', async () => {
    const long = 'x'.repeat(5000);
    const w = mount(JsonNode, { props: { value: long } });
    expect(w.find('.string').text().length).toBeLessThan(2000);
    await w.find('.more').trigger('click');
    expect(w.find('.string').text()).toContain(long);
  });
});

describe('ValueView', () => {
  it('explains collector-side redaction instead of showing an empty value', () => {
    const w = mount(ValueView, { props: { value: { redacted: true } } });
    expect(w.find('.value-redacted').exists()).toBe(true);
    expect(w.text()).toContain('redacted at collection time');
  });

  it('shows the empty text for missing values and plain text for strings', () => {
    expect(mount(ValueView, { props: { value: undefined, emptyText: '这一步没有记录输入' } }).text()).toBe('这一步没有记录输入');
    const w = mount(ValueView, { props: { value: '最终答案 <b>不是 HTML</b>' } });
    expect(w.find('pre').text()).toBe('最终答案 <b>不是 HTML</b>');
    expect(w.find('pre b').exists()).toBe(false);
  });
});

describe('HitsTable', () => {
  it('lists hits in rank order with document, page, score and content', async () => {
    const hits = extractHits({
      hits: [
        { chunkId: 'c1', documentId: 'd1', documentName: '员工手册.pdf', content: '年假 15 天', score: 0.91, page: 3 },
        { chunkId: 'c2', documentId: 'd2', documentName: '考勤制度.md', content: '打卡规则', score: 0.455, page: null },
      ],
    })!;
    const w = mount(HitsTable, { props: { hits } });
    const rows = w.findAll('.hit');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain('员工手册.pdf');
    expect(rows[0]!.text()).toContain('p.3');
    expect(rows[0]!.text()).toContain('0.9100');
    expect(rows[0]!.text()).toContain('年假 15 天');
    expect(rows[1]!.text()).toContain('0.4550');
    expect(rows[1]!.text()).not.toContain('p.');
    expect(rows[1]!.find('.bar span').attributes('style')).toContain('width: 50%');

    expect(w.text()).not.toContain('Chunk ID');
    await rows[0]!.find('.hit-head').trigger('click');
    expect(rows[0]!.text()).toContain('c1');
  });
});

describe('SpanTree', () => {
  const trace = detail(
    [
      span({ spanId: 's1', seq: 0, name: 'plan', type: 'plan', category: 'llm', timing: 'inferred', elapsedMs: 2340, startedAt: 3340, endedAt: 3340, output: { type: 'tool', name: 'parse_resume' }, metadata: { iteration: 1 } }),
      span({ spanId: 's2', seq: 1, name: 'parse_resume', type: 'tool', category: 'tool', status: 'error', timing: 'inferred', elapsedMs: 10, startedAt: 3350, endedAt: 3350, metadata: { iteration: 1 } }),
      span({ spanId: 's3', seq: 2, name: 'resume-analyst', type: 'delegation', category: 'delegation', startedAt: 3400, endedAt: 5400, durationMs: 2000, elapsedMs: 2000, metadata: { iteration: 2 } }),
      span({ spanId: 's3.1', seq: 3, parentSpanId: 's3', depth: 1, name: 'read_resume_brief', startedAt: 4000, endedAt: 4000, elapsedMs: 600, timing: 'inferred' }),
      span({ spanId: 's4', seq: 4, name: 'final', type: 'final', category: 'final', status: 'running', startedAt: 5500, endedAt: null, durationMs: null, elapsedMs: null }),
    ],
    { startedAt: 1000, endedAt: 6000, durationMs: 5000 },
  );
  const names = (w: ReturnType<typeof mount>) => w.findAll('.row[data-span-id]').map((r) => r.attributes('data-span-id'));

  it('renders the trace row plus one row per span, indented by depth', () => {
    const w = mount(SpanTree, { props: { trace, selected: null } });
    expect(w.find('.row.root').text()).toContain('studio-supervisor');
    expect(w.find('.row.root').attributes('aria-selected')).toBe('true');
    expect(names(w)).toEqual(['s1', 's2', 's3', 's3.1', 's4']);
    expect(w.find('[data-span-id="s3"]').attributes('aria-level')).toBe('2');
    expect(w.find('[data-span-id="s3.1"]').attributes('aria-level')).toBe('3');
  });

  it('marks failed steps, inferred timing, planned action and unfinished steps', () => {
    const w = mount(SpanTree, { props: { trace, selected: 's2' } });
    const failed = w.find('[data-span-id="s2"]');
    expect(failed.classes()).toEqual(expect.arrayContaining(['error', 'selected']));
    expect(failed.find('[aria-label="Error"]').exists()).toBe(true);
    expect(failed.find('.col-dur').text()).toBe('~10 ms');
    expect(w.find('[data-span-id="s1"]').text()).toContain('→ parse_resume');
    expect(w.find('[data-span-id="s3"]').find('.col-dur').text()).toBe('2.00 s');
    expect(w.find('[data-span-id="s4"]').find('.col-dur').text()).toBe('Running');
    expect(w.text()).toContain('estimated');
  });

  it('positions waterfall bars relative to the trace', () => {
    const w = mount(SpanTree, { props: { trace, selected: null } });
    const style = w.find('[data-span-id="s3"] .col-time .bar').attributes('style')!;
    // 宽度用 CSS max() 保证最小可见宽度，jsdom 不解析它；宽度的计算由 lib 的 timelineBar 测试覆盖。
    expect(style).toContain('left: 48%');
    expect(style).toContain('--c-delegation');
  });

  it('emits selection, collapses children and supports arrow keys', async () => {
    const w = mount(SpanTree, { props: { trace, selected: 's3' } });
    await w.find('[data-span-id="s2"]').trigger('click');
    await w.find('.row.root').trigger('click');
    await w.find('.tree').trigger('keydown', { key: 'ArrowDown' });
    await w.find('.tree').trigger('keydown', { key: 'ArrowUp' });
    expect(w.emitted('select')).toEqual([['s2'], [null], ['s3.1'], ['s2']]);

    await w.find('[data-span-id="s3"] .chev').trigger('click');
    expect(names(w)).toEqual(['s1', 's2', 's3', 's4']);
    expect(w.emitted('select')).toHaveLength(4);
  });
});
