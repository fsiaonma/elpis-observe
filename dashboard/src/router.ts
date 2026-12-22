import {
  createRouter,
  createWebHashHistory,
  createWebHistory,
  type RouteLocationGeneric,
  type RouteRecordRaw,
} from 'vue-router';

export const LAST_PROJECT_KEY = 'observe.lastProject';

/** 旧链接（/kb/:id/*、/p/:id/*）原样转到 /projects/:id/*，保留查询参数与 hash。 */
function legacyProjectRedirect(to: RouteLocationGeneric) {
  const raw = to.params.rest;
  const rest = (Array.isArray(raw) ? raw.join('/') : raw) || 'overview';
  return {
    path: `/projects/${encodeURIComponent(String(to.params.projectId))}/${rest}`,
    query: to.query,
    hash: to.hash,
  };
}

const keepLocation = (path: string) => (to: RouteLocationGeneric) => ({ path, query: to.query, hash: to.hash });

export const routes: RouteRecordRaw[] = [
  { path: '/', redirect: keepLocation('/projects') },
  { path: '/projects', name: 'projects', component: () => import('./pages/ProjectsPage.vue') },
  { path: '/kbs', redirect: keepLocation('/projects') },
  { path: '/compare', name: 'compare', component: () => import('./pages/ComparePage.vue') },
  {
    path: '/projects/:projectId',
    component: () => import('./components/ProjectLayout.vue'),
    props: true,
    children: [
      {
        path: '',
        redirect: (to) => ({ name: 'overview', params: { projectId: to.params.projectId }, query: to.query, hash: to.hash }),
      },
      { path: 'overview', name: 'overview', component: () => import('./pages/OverviewPage.vue') },
      { path: 'documents', name: 'documents', component: () => import('./pages/DocumentsPage.vue') },
      { path: 'traces', name: 'traces', component: () => import('./pages/TracesPage.vue') },
      {
        path: 'traces/:traceId',
        name: 'trace',
        component: () => import('./pages/TraceDetailPage.vue'),
        props: true,
      },
      {
        path: 'traces/:traceId/eval',
        name: 'eval',
        component: () => import('./pages/EvalPage.vue'),
        props: true,
      },
      { path: 'analytics', name: 'analytics', component: () => import('./pages/AnalyticsPage.vue') },
      { path: 'upload', name: 'upload', component: () => import('./pages/UploadPage.vue') },
      { path: 'settings', name: 'settings', component: () => import('./pages/SettingsPage.vue') },
    ],
  },
  { path: '/kb/:projectId/:rest(.*)*', redirect: legacyProjectRedirect },
  { path: '/p/:projectId/:rest(.*)*', redirect: legacyProjectRedirect },
  { path: '/:rest(.*)*', redirect: '/projects' },
];

const history =
  import.meta.env.VITE_ROUTER_MODE === 'hash'
    ? createWebHashHistory(import.meta.env.BASE_URL)
    : createWebHistory(import.meta.env.BASE_URL);

export const router = createRouter({ history, routes });
