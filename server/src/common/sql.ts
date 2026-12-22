/** 避免超大 IN 参数列表。 */
export const SQL_IN_CHUNK = 200;

export function chunkIds<T>(ids: T[], size = SQL_IN_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}
