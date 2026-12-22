<script setup lang="ts">
import { RouterLink, type RouteLocationRaw } from 'vue-router';

defineProps<{
  label: string;
  value: string;
  sub?: string;
  hint?: string;
  tone?: 'ok' | 'err' | 'warn' | 'info' | 'accent' | 'muted';
  loading?: boolean;
  /** 给出时整张卡片是一个链接，通常指向同一筛选范围下的列表。 */
  to?: RouteLocationRaw;
  linkLabel?: string;
}>();

function onMove(e: PointerEvent): void {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
}
</script>

<template>
  <component
    :is="to ? RouterLink : 'div'"
    class="stat"
    :class="[tone ? `tone-${tone}` : undefined, { linked: !!to }]"
    :to="to"
    :title="hint"
    @pointermove="onMove"
  >
    <div class="stat-glow" aria-hidden="true" />
    <div class="stat-beam" aria-hidden="true" />
    <div class="stat-inner">
      <div class="label">{{ label }}</div>
      <div v-if="loading" class="skeleton" style="height: 28px; width: 62%; margin-top: 8px" />
      <div v-else class="value num" :class="tone">{{ value }}</div>
      <div v-if="sub && !loading" class="sub ellipsis" :title="sub">{{ sub }}</div>
      <div v-if="to && linkLabel && !loading" class="go">{{ linkLabel }} →</div>
    </div>
  </component>
</template>

<style scoped>
.stat.linked {
  display: block;
  color: inherit;
  text-decoration: none;
  cursor: pointer;
}
.stat.linked:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
.go {
  margin-top: 4px;
  color: var(--accent);
  font-size: 11.5px;
}
.stat {
  --mx: 50%;
  --my: 0%;
  --tone-rgb: 45, 212, 191;
  position: relative;
  min-height: 94px;
  padding: 14px 16px;
  border-radius: 13px;
  border: 1px solid rgba(255, 255, 255, 0.075);
  background:
    linear-gradient(165deg, rgba(255, 255, 255, 0.03) 0%, rgba(255, 255, 255, 0) 45%),
    rgba(17, 21, 28, 0.84);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.04) inset,
    0 10px 26px -18px rgba(0, 0, 0, 0.85);
  overflow: hidden;
  transition: transform 0.2s cubic-bezier(0.22, 1, 0.36, 1), border-color 0.2s ease, box-shadow 0.2s ease;
}
.stat.tone-ok { --tone-rgb: 74, 222, 128; }
.stat.tone-err { --tone-rgb: 248, 113, 113; }
.stat.tone-warn { --tone-rgb: 251, 191, 36; }
.stat.tone-info { --tone-rgb: 56, 189, 248; }
.stat.tone-accent { --tone-rgb: 45, 212, 191; }
.stat.tone-muted { --tone-rgb: 148, 163, 184; }

.stat:hover {
  transform: translateY(-2px);
  border-color: rgba(var(--tone-rgb), 0.3);
  box-shadow:
    0 1px 0 rgba(255, 255, 255, 0.06) inset,
    0 16px 32px -20px rgba(0, 0, 0, 0.92),
    0 0 24px -14px rgba(var(--tone-rgb), 0.28);
}

.stat-glow {
  position: absolute;
  inset: 0;
  background: radial-gradient(220px circle at var(--mx) var(--my), rgba(var(--tone-rgb), 0.12), transparent 60%);
  opacity: 0;
  transition: opacity 0.24s ease;
  pointer-events: none;
}
.stat:hover .stat-glow {
  opacity: 1;
}

.stat-beam {
  position: absolute;
  top: 0;
  left: 16px;
  right: 16px;
  height: 1.5px;
  background: linear-gradient(90deg, transparent, rgba(var(--tone-rgb), 0.65), transparent);
  opacity: 0.35;
  transition: opacity 0.2s ease, left 0.2s ease, right 0.2s ease;
  pointer-events: none;
}
.stat:hover .stat-beam {
  opacity: 0.9;
  left: 0;
  right: 0;
}

.stat-inner {
  position: relative;
  z-index: 1;
}
.label {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-3);
  letter-spacing: 0.02em;
}
.value {
  margin-top: 5px;
  font-size: 24px;
  font-weight: 650;
  letter-spacing: -0.025em;
  line-height: 1.2;
  color: #f1f5f9;
}
.value.ok { color: #4ade80; }
.value.err { color: #fca5a5; }
.value.warn { color: #fcd34d; }
.value.info { color: #7dd3fc; }
.value.accent { color: #5eead4; }
.value.muted { color: var(--text-3); font-size: 18px; }
.sub {
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text-3);
}
</style>
