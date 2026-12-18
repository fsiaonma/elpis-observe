import type { EChartsCoreOption } from 'echarts/core';
import type { ChartColors } from '../components/EChart.vue';

/** 各趋势图共用的坐标轴 / 暗色玻璃提示框样式。 */
export function cartesian(
  c: ChartColors,
  labels: string[],
  options: { yFormatter?: (v: number) => string; legend?: boolean; yMax?: number; horizontal?: boolean } = {},
): EChartsCoreOption {
  const catAxis = {
    type: 'category' as const,
    data: labels,
    axisLine: { lineStyle: { color: 'rgba(255,255,255,0.08)' } },
    axisTick: { show: false },
    axisLabel: { color: c.text3, fontSize: 11, hideOverlap: true },
  };
  const valAxis = {
    type: 'value' as const,
    max: options.yMax,
    splitLine: { lineStyle: { color: 'rgba(255,255,255,0.06)', type: 'dashed' as const } },
    axisLabel: { color: c.text3, fontSize: 11, formatter: options.yFormatter },
  };
  return {
    grid: { left: 10, right: 14, top: options.legend ? 32 : 14, bottom: 4, containLabel: true },
    legend: options.legend
      ? { top: 0, left: 0, itemWidth: 10, itemHeight: 10, icon: 'roundRect', textStyle: { color: c.text2, fontSize: 11 } }
      : undefined,
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(45, 212, 191, 0.06)' } },
      backgroundColor: 'rgba(13, 17, 24, 0.94)',
      borderColor: 'rgba(255, 255, 255, 0.12)',
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { color: '#eef2f7', fontSize: 12 },
      valueFormatter: (v: unknown) =>
        v === null || v === undefined || v === '-' ? '—' : options.yFormatter ? options.yFormatter(Number(v)) : String(v),
    },
    xAxis: options.horizontal ? valAxis : catAxis,
    yAxis: options.horizontal ? { ...catAxis, inverse: true } : valAxis,
  };
}

export function donut(
  c: ChartColors,
  data: { name: string; value: number; color?: string }[],
  valueFormatter: (v: number) => string,
): EChartsCoreOption {
  return {
    tooltip: {
      trigger: 'item',
      backgroundColor: 'rgba(13, 17, 24, 0.94)',
      borderColor: 'rgba(255, 255, 255, 0.12)',
      borderWidth: 1,
      padding: [8, 12],
      textStyle: { color: '#eef2f7', fontSize: 12 },
      formatter: (p: { name: string; value: number; percent: number; marker: string }) =>
        `${p.marker}${p.name}<br/><b>${valueFormatter(p.value)}</b> · ${p.percent}%`,
    },
    legend: {
      orient: 'vertical',
      right: 4,
      top: 'middle',
      itemWidth: 10,
      itemHeight: 10,
      icon: 'roundRect',
      textStyle: { color: c.text2, fontSize: 11 },
    },
    series: [
      {
        type: 'pie',
        radius: ['56%', '80%'],
        center: ['32%', '50%'],
        label: { show: false },
        itemStyle: { borderColor: '#11151c', borderWidth: 3, borderRadius: 4 },
        data: data.map((d) => ({ name: d.name, value: d.value, itemStyle: d.color ? { color: d.color } : undefined })),
      },
    ],
  };
}
