<script setup lang="ts">
import { BarChart, LineChart, PieChart } from 'echarts/charts';
import { GridComponent, LegendComponent, TooltipComponent } from 'echarts/components';
import { init, use, type EChartsCoreOption, type EChartsType } from 'echarts/core';
import { CanvasRenderer } from 'echarts/renderers';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { lang, t } from '../lib/i18n';
import { cssVar } from '../lib/theme';

use([BarChart, LineChart, PieChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer]);

/**
 * ECharts 的薄封装：option 由调用方用一个函数给出，函数拿到当前主题的配色，
 * 主题切换或数据变化时重新计算并重绘。
 */
export interface ChartColors {
  text: string;
  text2: string;
  text3: string;
  border: string;
  surface: string;
  accent: string;
  ok: string;
  err: string;
  warn: string;
  info: string;
  palette: string[];
}

const props = withDefaults(
  defineProps<{ option: (colors: ChartColors) => EChartsCoreOption; height?: number; empty?: boolean; emptyText?: string }>(),
  { height: 220, empty: false },
);

const el = ref<HTMLDivElement | null>(null);
let chart: EChartsType | null = null;
let observer: ResizeObserver | null = null;

function colors(): ChartColors {
  return {
    text: cssVar('--text'),
    text2: cssVar('--text-2'),
    text3: cssVar('--text-3'),
    border: cssVar('--border'),
    surface: cssVar('--surface'),
    accent: cssVar('--accent'),
    ok: cssVar('--ok'),
    err: cssVar('--err'),
    warn: cssVar('--warn'),
    info: cssVar('--info'),
    palette: ['--c-retrieval', '--c-llm', '--c-tool', '--c-skill', '--c-delegation', '--c-context', '--c-rerank', '--c-observe'].map(cssVar),
  };
}

function render(): void {
  if (!el.value || props.empty) {
    return;
  }
  chart ??= init(el.value);
  const c = colors();
  chart.setOption(
    {
      color: c.palette,
      textStyle: { fontFamily: 'inherit', color: c.text2 },
      animationDuration: 250,
      ...props.option(c),
    },
    { notMerge: true },
  );
}

onMounted(() => {
  render();
  if (el.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => chart?.resize());
    observer.observe(el.value);
  }
});

watch([() => props.option, lang, () => props.empty], () => {
  if (props.empty) {
    chart?.dispose();
    chart = null;
    return;
  }
  // 等空状态切走、容器重新出现后再绘制
  requestAnimationFrame(render);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  chart?.dispose();
  chart = null;
});
</script>

<template>
  <div v-if="empty" class="chart-empty muted" :style="{ height: `${height}px` }">{{ emptyText ?? t('chart.empty') }}</div>
  <div v-else ref="el" class="chart" :style="{ height: `${height}px` }" />
</template>

<style scoped>
.chart {
  width: 100%;
}
.chart-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
}
</style>
