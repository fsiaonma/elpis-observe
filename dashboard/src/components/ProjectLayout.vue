<script setup lang="ts">
import { computed, onMounted, provide, ref, watch } from 'vue';
import { RouterLink, RouterView, useRoute, useRouter } from 'vue-router';
import { IS_MOCK, api, type Project } from '../api';
import { t, type MessageKey } from '../lib/i18n';
import { projectRoute, scopeQuery, type ProjectRouteName } from '../lib/links';
import { PROJECT_KEY, capabilitiesOf } from '../lib/project';
import { LAST_PROJECT_KEY } from '../router';
import BrandMark from './BrandMark.vue';
import LangSwitch from './LangSwitch.vue';

const props = defineProps<{ projectId: string }>();
const route = useRoute();
const router = useRouter();

const project = ref<Project | null>(null);
const projects = ref<Project[]>([]);
const error = ref<string | null>(null);
const loading = ref(false);

/** 每次加载领一张票：切换应用后，上一个应用迟到的响应不会覆盖当前应用。 */
let ticket = 0;

async function reload(): Promise<void> {
  const mine = (ticket += 1);
  const id = props.projectId;
  loading.value = true;
  try {
    const loaded = await api.projects.get(id);
    if (mine !== ticket || id !== props.projectId) {
      return;
    }
    project.value = loaded;
    error.value = null;
    localStorage.setItem(LAST_PROJECT_KEY, id);
  } catch (e) {
    if (mine !== ticket || id !== props.projectId) {
      return;
    }
    project.value = null;
    error.value = e instanceof Error ? e.message : String(e);
    localStorage.removeItem(LAST_PROJECT_KEY);
  } finally {
    if (mine === ticket) {
      loading.value = false;
    }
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
    error.value = null;
    void reload();
  },
);

/** 切换应用只带应用 ID：上一个应用的筛选、选中步骤和详情都不沿用。 */
function switchProject(id: string): void {
  if (id !== props.projectId) {
    void router.push(projectRoute(id, 'overview'));
  }
}

const caps = computed(() => capabilitiesOf(project.value));
const scope = computed(() => scopeQuery(route.query));

interface NavItem {
  name: ProjectRouteName;
  labelKey: MessageKey;
  icon: string;
  /** 总览、列表、分析之间切换时保留同一组筛选范围。 */
  scoped?: boolean;
}

const MAIN_NAV: NavItem[] = [
  { name: 'overview', labelKey: 'nav.overview', icon: 'M3 12l4-5 4 3 5-7 5 9M3 20h18', scoped: true },
  { name: 'traces', labelKey: 'nav.traces', icon: 'M4 6h16M4 12h10M4 18h13', scoped: true },
  { name: 'analytics', labelKey: 'nav.analytics', icon: 'M5 20V10M12 20V4M19 20v-7', scoped: true },
  { name: 'upload', labelKey: 'nav.upload', icon: 'M12 16V4M7 9l5-5 5 5M4 20h16' },
  { name: 'settings', labelKey: 'nav.settings', icon: 'M4 7h10M18 7h2M4 17h4M12 17h8M16 5v4M10 15v4' },
];
</script>

<template>
  <div class="shell">
    <a class="skip-link" href="#main-content">{{ t('nav.skipToContent') }}</a>
    <div class="ambient" aria-hidden="true">
      <div class="ambient-grid" />
      <div class="ambient-orb orb-teal" />
      <div class="ambient-orb orb-violet" />
    </div>

    <aside class="sidebar">
      <div class="side-top">
        <BrandMark class="brand-glow" />
        <span v-if="IS_MOCK" class="demo-chip" :title="t('demo.chipTitle')">{{ t('demo.chip') }}</span>
      </div>

      <div class="switcher">
        <label for="project-switcher">{{ t('nav.app') }}</label>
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
        <div v-if="project" class="caps">
          <span v-if="caps.hasAgent" class="cap agent">Agent</span>
          <span v-if="caps.hasRag" class="cap rag">RAG</span>
          <span v-if="caps.kind === 'empty'" class="cap">{{ t('apps.kind.empty') }}</span>
          <span v-if="project.kbId" class="kb-id-chip mono ellipsis" :title="project.kbId">{{ project.kbId }}</span>
        </div>
      </div>

      <nav :aria-label="t('nav.appNav')">
        <RouterLink
          v-for="item in MAIN_NAV"
          :key="item.name"
          :to="projectRoute(projectId, item.name, item.scoped ? scope : undefined)"
          class="nav-item"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path :d="item.icon" />
          </svg>
          <span>{{ t(item.labelKey) }}</span>
        </RouterLink>

        <!-- RAG 功能单独成组：只有存在 RAG 数据的应用才显示，Agent 应用不出现空的知识库面板 -->
        <template v-if="caps.hasRag">
          <div class="nav-group">{{ t('nav.ragGroup') }}</div>
          <RouterLink :to="projectRoute(projectId, 'documents')" class="nav-item">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M6 3h9l4 4v14H6zM15 3v4h4M9 12h6M9 16h4" />
            </svg>
            <span>{{ t('nav.documents') }}</span>
          </RouterLink>
          <RouterLink :to="{ name: 'compare', query: { ids: projectId } }" class="nav-item">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M9 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h4M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M12 2v20" />
            </svg>
            <span>{{ t('nav.compare') }}</span>
          </RouterLink>
        </template>
      </nav>

      <div class="sidebar-foot">
        <RouterLink :to="{ name: 'projects' }" class="nav-item">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v4H4zM14 15h6v4h-6z" />
          </svg>
          <span>{{ t('nav.allApps') }}</span>
        </RouterLink>
        <div class="lang-wrap"><LangSwitch /></div>
      </div>
    </aside>

    <main id="main-content" class="main" tabindex="-1">
      <div v-if="error" class="page">
        <div class="alert" role="alert">{{ error }}</div>
        <div class="row" style="margin-top: 12px">
          <button type="button" class="btn" @click="reload">{{ t('common.retry') }}</button>
          <RouterLink class="btn ghost" :to="{ name: 'projects' }">{{ t('nav.backToApps') }}</RouterLink>
        </div>
      </div>
      <RouterView v-else-if="project && project.id === projectId" :key="projectId" />
      <div v-else class="page" aria-busy="true" :aria-label="t('common.loading')">
        <div class="skeleton" style="height: 34px; width: 240px" />
        <div class="skeleton" style="height: 120px; margin-top: 16px" />
      </div>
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

.skip-link {
  position: absolute;
  left: 8px;
  top: -48px;
  z-index: 50;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--accent);
  color: var(--on-accent);
  font-weight: 600;
}
.skip-link:focus {
  top: 8px;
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
  overflow-y: auto;
}

.side-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.brand-glow {
  padding: 2px 6px;
}
.brand-glow :deep(svg) {
  filter: drop-shadow(0 0 8px rgba(45, 212, 191, 0.35));
}

.demo-chip {
  flex: none;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid rgba(251, 191, 36, 0.4);
  background: rgba(251, 191, 36, 0.1);
  color: #fcd34d;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: help;
}

.switcher {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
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
  min-width: 0;
  background-color: rgba(17, 21, 28, 0.9);
  text-overflow: ellipsis;
}
.caps {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding-top: 2px;
}
.cap {
  flex: none;
  padding: 0 6px;
  border-radius: 5px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  color: var(--text-3);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 16px;
}
.cap.agent {
  border-color: rgba(56, 189, 248, 0.35);
  color: #7dd3fc;
}
.cap.rag {
  border-color: rgba(45, 212, 191, 0.35);
  color: #5eead4;
}
.kb-id-chip {
  min-width: 0;
  font-size: 10.5px;
  color: var(--text-3);
}

nav {
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.nav-group {
  margin-top: 10px;
  padding: 0 10px 3px;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-3);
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
  white-space: nowrap;
  transition: background-color 0.14s ease, color 0.14s ease;
}
.nav-item:hover {
  background: rgba(255, 255, 255, 0.05);
  color: var(--text);
  text-decoration: none;
}
.nav-item:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: -2px;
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
  outline: none;
}

/* 窄屏：侧栏变成顶部两行，导航横向滚动，375px 下不换行挤压内容 */
@media (max-width: 760px) {
  .shell {
    flex-direction: column;
    height: auto;
    min-height: 100%;
  }
  .sidebar {
    position: relative;
    width: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: center;
    gap: 8px 10px;
    padding: 10px 12px 8px;
    border-right: none;
    border-bottom: 1px solid rgba(255, 255, 255, 0.065);
    overflow: visible;
  }
  .side-top {
    grid-column: 1;
    justify-content: flex-start;
  }
  .sidebar-foot {
    grid-column: 2;
    grid-row: 1;
    flex-direction: row;
    align-items: center;
    margin: 0;
    padding-top: 0;
    border-top: none;
  }
  .sidebar-foot .nav-item {
    width: auto;
    padding: 0 8px;
  }
  .sidebar-foot .nav-item span {
    display: none;
  }
  .lang-wrap {
    padding: 0;
  }
  .switcher {
    grid-column: 1 / -1;
    flex-direction: row;
    align-items: center;
    padding: 6px 8px;
  }
  .switcher label {
    flex: none;
  }
  .caps {
    flex: none;
    padding-top: 0;
  }
  .kb-id-chip {
    display: none;
  }
  nav {
    grid-column: 1 / -1;
    flex-direction: row;
    align-items: center;
    overflow-x: auto;
    scrollbar-width: none;
    margin: 0 -12px;
    padding: 0 12px 2px;
  }
  nav::-webkit-scrollbar {
    display: none;
  }
  .nav-group {
    flex: none;
    margin: 0 0 0 6px;
    padding: 0 4px;
  }
  .nav-item {
    flex: none;
  }
  .main {
    overflow: visible;
  }
}
</style>
