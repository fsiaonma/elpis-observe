import { ref, shallowRef, type Ref } from 'vue';

/**
 * 包装一次异步加载：暴露 data / loading / error，并丢弃过期请求的结果
 * （例如快速切换筛选条件时，先发出的慢请求不会覆盖后发出的结果）。
 */
export function useAsync<T>(loader: () => Promise<T>) {
  const data = shallowRef<T | null>(null) as Ref<T | null>;
  const loading = ref(false);
  const error = ref<string | null>(null);
  let ticket = 0;

  async function run(): Promise<void> {
    const mine = (ticket += 1);
    loading.value = true;
    error.value = null;
    try {
      const result = await loader();
      if (mine === ticket) {
        data.value = result;
      }
    } catch (e) {
      if (mine === ticket) {
        error.value = e instanceof Error ? e.message : String(e);
      }
    } finally {
      if (mine === ticket) {
        loading.value = false;
      }
    }
  }

  return { data, loading, error, run };
}
