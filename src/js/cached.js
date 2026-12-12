// «Скачана» — только когда в кэше лежат все части модели, а не первые несколько.

/** Есть ли в кэше браузера (cache) полный набор частей модели, чьё имя содержит name. */
export async function fullyCached(cache, name) {
  const urls = (await cache.keys()).map((k) => k.url).filter((u) => u.includes(name));
  const manifest = urls.find((u) => /(ndarray|tensor)-cache\.json/.test(u));
  if (!manifest) return false;
  const { records = [] } = await (await cache.match(manifest)).json();
  const parts = [...new Set(records.map((r) => r.dataPath))];
  return parts.length > 0 && parts.every((p) => urls.some((u) => u.endsWith(`/${p}`)));
}
