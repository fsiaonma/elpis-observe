import { createRouter, createWebHashHistory, createWebHistory, type RouteRecordRaw } from 'vue-router';

export const LAST_PROJECT_KEY = 'observe.lastProject';

export const routes: RouteRecordRaw[] = [
  {
    path: '/',
    redirect: '/kbs',
  },
  { path: '/kbs', name: 'kbs', component: () => import('./pages/ProjectsPage.vue') },
  { path: '/projects', redirect: '/kbs' },
  { path: '/compare', name: 'compare', component: () => import('./pages/ComparePage.vue') },
  {
    path: '/kb/:projectId',
    component: () => import('./components/ProjectLayout.vue'),
    props: true,
    children: [
      { path: '', redirect: (to) => `/kb/${String(to.params.projectId)}/overview` },
      { path: 'overview', name: 'overview', component: () => import('./pages/OverviewPage.vue') },
      { path: 'documents', name: 'documents', component: () => import('./pages/DocumentsPage.vue') },
      { path: 'traces', name: 'traces', component: () => import('./pages/TracesPage.vue') },
      {
        path: 'traces/:traceId',
        name: 'trace',
        component: () => import('./pages/TraceDetailPage.vue'),
        props: true,
      },
      { path: 'analytics', name: 'analytics', component: () => import('./pages/AnalyticsPage.vue') },
      { path: 'upload', name: 'upload', component: () => import('./pages/UploadPage.vue') },
      { path: 'settings', name: 'settings', component: () => import('./pages/SettingsPage.vue') },
    ],
  },
  // 兼容旧的 /p/:projectId/* 链接
  {
    path: '/p/:projectId/:rest(.*)*',
    redirect: (to) => {
      const rest = Array.isArray(to.params.rest) ? to.params.rest.join('/') : to.params.rest || 'overview';
      return { path: `/kb/${String(to.params.projectId)}/${rest}`, query: to.query };
    },
  },
  { path: '/:rest(.*)*', redirect: '/kbs' },
];

const history =
  import.meta.env.VITE_ROUTER_MODE === 'hash'
    ? createWebHashHistory(import.meta.env.BASE_URL)
    : createWebHistory(import.meta.env.BASE_URL);

export const router = createRouter({ history, routes });
