<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { api, type TraceFilters } from '../api';
import { SOURCE_LABEL } from '../lib/format';
import { t } from '../lib/i18n';
import { queryValue } from '../lib/links';
import RangePicker from './RangePicker.vue';

/**
 * 总览与分析页的筛选范围：时间、来源、Agent / 请求名称。
 * 与列表页使用同一组 URL 参数（range / from / to / source / name），三处的根请求数因此可以对上。
 */
const props = defineProps<{ projectId: string }>();
const route = useRoute();
const router = useRouter();

const filters = ref<TraceFilters | null>(null);
onMounted(async () => {
  const id = props.projectId;
  const loaded = await api.traces.filters(id).catch(() => null);
  if (id === props.projectId) {
    filters.value = loaded;
  }
});

function patch(key: 'source' | 'name', value: string): void {
  void router.replace({ query: { ...route.query, [key]: value || undefined, page: undefined } });
}
</script>

<template>
  <div class="scope row wrap" role="group" :aria-label="t('scope.aria')">
    <select
      v-if="(filters?.sources.length ?? 0) > 1 || queryValue(route.query, 'source')"
      class="select"
      data-scope="source"
      :aria-label="t('traces.filter.sourceAria')"
      :value="queryValue(route.query, 'source')"
      @change="patch('source', ($event.target as HTMLSelectElement).value)"
    >
      <option value="">{{ t('traces.filter.allSources') }}</option>
      <option v-for="s in filters?.sources ?? []" :key="s" :value="s">{{ SOURCE_LABEL[s] ?? s }}</option>
      <option v-if="queryValue(route.query, 'source') && !(filters?.sources ?? []).includes(queryValue(route.query, 'source'))" :value="queryValue(route.query, 'source')">
        {{ SOURCE_LABEL[queryValue(route.query, 'source')] ?? queryValue(route.query, 'source') }}
      </option>
    </select>
    <select
      v-if="(filters?.names.length ?? 0) > 1 || queryValue(route.query, 'name')"
      class="select name-select"
      data-scope="name"
      :aria-label="t('traces.filter.nameAria')"
      :value="queryValue(route.query, 'name')"
      @change="patch('name', ($event.target as HTMLSelectElement).value)"
    >
      <option value="">{{ t('traces.filter.allNames') }}</option>
      <option v-for="n in filters?.names ?? []" :key="n" :value="n">{{ n }}</option>
      <option v-if="queryValue(route.query, 'name') && !(filters?.names ?? []).includes(queryValue(route.query, 'name'))" :value="queryValue(route.query, 'name')">
        {{ queryValue(route.query, 'name') }}
      </option>
    </select>
    <RangePicker />
  </div>
</template>

<style scoped>
.scope {
  justify-content: flex-end;
  max-width: 100%;
}
.name-select {
  max-width: 220px;
  text-overflow: ellipsis;
}
@media (max-width: 760px) {
  .scope {
    justify-content: flex-start;
    width: 100%;
  }
  .scope .select {
    flex: 1 1 calc(50% - 4px);
    min-width: 0;
    max-width: 100%;
  }
}
</style>
