<script setup lang="ts">
import { onMounted, provide, ref, watch } from 'vue';
import { RouterLink, RouterView, useRouter } from 'vue-router';
import { api, type Project } from '../api';
import { t, type MessageKey } from '../lib/i18n';
import { PROJECT_KEY } from '../lib/project';
import { LAST_PROJECT_KEY } from '../router';
import BrandMark from './BrandMark.vue';
import LangSwitch from './LangSwitch.vue';

const props = defineProps<{ projectId: string }>();
const router = useRouter();

const project = ref<Project | null>(null);
const projects = ref<Project[]>([]);
const error = ref<string | null>(null);

async function reload(): Promise<void> {
  try {
    project.value = await api.projects.get(props.projectId);
    error.value = null;
    localStorage.setItem(LAST_PROJECT_KEY, props.projectId);
  } catch (e) {
    project.value = null;
    error.value = e instanceof Error ? e.message : String(e);
    localStorage.removeItem(LAST_PROJECT_KEY);
  }
}

async function loadProjects(): Promise<void> {
  try {
    projects.value = await api.projects.list();
  } catch {
    projects.value = [];
  }
}

provide(PROJECT_KEY, { project, reload });

onMounted(() => {
  void reload();
  void loadProjects();
});
watch(
  () => props.projectId,
  () => {
    project.value = null;
    void reload();
  },
);

function switchProject(id: string): void {
  void router.push(`/kb/${id}/overview`);
}

const NAV: { to: string; labelKey: MessageKey; icon: string }[] = [
  { to: 'overview', labelKey: 'nav.overview', icon: 'M3 12l4-5 4 3 5-7 5 9M3 20h18' },
  { to: 'documents', labelKey: 'nav.documents', icon: 'M6 3h9l4 4v14H6zM15 3v4h4M9 12h6M9 16h4' },
  { to: 'traces', labelKey: 'nav.traces', icon: 'M4 6h16M4 12h10M4 18h13' },
  { to: 'analytics', labelKey: 'nav.analytics', icon: 'M5 20V10M12 20V4M19 20v-7' },
  { to: 'upload', labelKey: 'nav.upload', icon: 'M12 16V4M7 9l5-5 5 5M4 20h16' },
  { to: 'settings', labelKey: 'nav.settings', icon: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4' },
];
</script>

<template>
  <div class="shell">
    <div class="ambient" aria-hidden="true">
      <div class="ambient-grid" />
      <div class="ambient-orb orb-teal" />
      <div class="ambient-orb orb-violet" />
    </div>

    <aside class="sidebar">
      <RouterLink to="/kbs" class="brand-link"><BrandMark class="brand-glow" /></RouterLink>

      <div class="switcher">
        <label for="project-switcher">{{ t('nav.kb') }}</label>
        <select
          id="project-switcher"
          class="select"
          :value="projectId"
          @change="switchProject(($event.target as HTMLSelectElement).value)"
        >
          <option v-if="!projects.some((p) => p.id === projectId)" :value="projectId">
            {{ project?.name ?? '…' }}
          </option>
          <option v-for="p in projects" :key="p.id" :value="p.id">{{ p.name }}</option>
        </select>
        <div v-if="project?.kbId" class="kb-id-chip mono ellipsis" :title="project.kbId">
          {{ project.kbId }}
        </div>
      </div>

      <nav>
        <RouterLink v-for="item in NAV" :key="item.to" :to="`/kb/${projectId}/${item.to}`" class="nav-item">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="item.icon" />
          </svg>
          <span>{{ t(item.labelKey) }}</span>
        </RouterLink>
      </nav>

      <div class="sidebar-foot">
        <RouterLink :to="{ path: '/compare', query: { ids: projectId } }" class="nav-item">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M12 2v20" />
          </svg>
          <span>{{ t('nav.compare') }}</span>
        </RouterLink>
        <RouterLink to="/kbs" class="nav-item">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v4H4zM14 15h6v4h-6z" />
          </svg>
          <span>{{ t('nav.allKbs') }}</span>
        </RouterLink>
        <div class="lang-wrap"><LangSwitch /></div>
      </div>
    </aside>

    <main class="main">
      <div v-if="error" class="page">
        <div class="alert">{{ error }}</div>
        <p><RouterLink to="/kbs">{{ t('nav.backToKbs') }}</RouterLink></p>
      </div>
      <RouterView v-else-if="project" :key="projectId" />
    </main>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  display: flex;
  height: 100%;
  background: #090b0f;
}

.ambient {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 0;
}

.ambient-grid {
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(rgba(148, 163, 184, 0.04) 1px, transparent 1px),
    linear-gradient(90deg, rgba(148, 163, 184, 0.04) 1px, transparent 1px);
  background-size: 40px 40px;
  -webkit-mask-image: radial-gradient(ellipse 85% 55% at 60% 0%, #000 5%, transparent 75%);
  mask-image: radial-gradient(ellipse 85% 55% at 60% 0%, #000 5%, transparent 75%);
}

.ambient-orb {
  position: absolute;
  border-radius: 50%;
  filter: blur(120px);
  opacity: 0.3;
}

.orb-teal {
  top: -200px;
  left: 160px;
  width: 520px;
  height: 380px;
  background: radial-gradient(circle, rgba(45, 212, 191, 0.3), transparent 70%);
}

.orb-violet {
  top: -180px;
  right: -100px;
  width: 480px;
  height: 380px;
  background: radial-gradient(circle, rgba(99, 102, 241, 0.22), transparent 70%);
}

.sidebar {
  position: relative;
  z-index: 10;
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: var(--sidebar-width);
  padding: 16px 12px 14px;
  border-right: 1px solid rgba(255, 255, 255, 0.065);
  background: rgba(12, 15, 21, 0.82);
  backdrop-filter: blur(14px);
}

.brand-link {
  padding: 2px 6px;
}
.brand-link:hover {
  text-decoration: none;
}
.brand-glow :deep(svg) {
  filter: drop-shadow(0 0 8px rgba(45, 212, 191, 0.35));
}

.switcher {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.065);
  background: rgba(9, 12, 17, 0.6);
}
.switcher label {
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-3);
}
.switcher .select {
  width: 100%;
  background-color: rgba(17, 21, 28, 0.9);
}
.kb-id-chip {
  font-size: 10.5px;
  color: var(--text-3);
  padding-top: 2px;
}

nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.nav-item {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  height: 34px;
  padding: 0 10px;
  border-radius: 8px;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.nav-item:hover {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text);
  text-decoration: none;
}
.nav-item.router-link-active {
  background: rgba(45, 212, 191, 0.12);
  color: #5eead4;
  box-shadow: inset 0 0 0 1px rgba(45, 212, 191, 0.24);
}

.sidebar-foot {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 3px;
  margin-top: auto;
  padding-top: 10px;
  border-top: 1px solid rgba(255, 255, 255, 0.06);
}
.sidebar-foot .nav-item {
  width: 100%;
}
.lang-wrap {
  padding: 6px 4px 0;
}

.main {
  position: relative;
  z-index: 1;
  flex: 1;
  min-width: 0;
  overflow-y: auto;
}

@media (max-width: 760px) {
  .shell {
    flex-direction: column;
  }
  .sidebar {
    width: 100%;
    flex-direction: row;
    align-items: center;
    flex-wrap: wrap;
    border-right: none;
    border-bottom: 1px solid rgba(255, 255, 255, 0.065);
  }
  nav {
    flex-direction: row;
    flex-wrap: wrap;
  }
  .sidebar-foot {
    flex-direction: row;
    margin: 0 0 0 auto;
    padding-top: 0;
    border-top: none;
  }
  .sidebar-foot .nav-item {
    width: auto;
  }
}
</style>
