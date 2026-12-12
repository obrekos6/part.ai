// Телефоны с видеокартами Qualcomm/ARM/Imagination сбрасывают драйвер (VK_ERROR_DEVICE_LOST),
// если длинный вопрос считается одной большой задачей. Читаем его маленькими порциями.
export const PHONE_CHUNK = 32;

export const isPhoneGpu = (userAgent = '', vendor = '') => /Android/i.test(userAgent) || /qualcomm|arm|img/i.test(vendor);

/** Уменьшает порцию у всех загруженных моделей. Возвращает true, если что-то изменил. */
export function shrinkPrefill(engine, size = PHONE_CHUNK) {
  let changed = false;
  for (const pipeline of (engine && engine.loadedModelIdToPipeline && engine.loadedModelIdToPipeline.values()) || []) {
    if (pipeline.prefillChunkSize > size) { pipeline.prefillChunkSize = size; changed = true; }
  }
  return changed;
}

/**
 * Ждёт видеокарту после каждого шага (задачи не копятся в очереди) и пишет первые шаги в журнал:
 * по последней строке видно, на чём упал телефон.
 */
export function watchSteps(engine, log, limit = 16) {
  for (const pipeline of (engine && engine.loadedModelIdToPipeline && engine.loadedModelIdToPipeline.values()) || []) {
    if (pipeline.stepsWatched) continue;
    pipeline.stepsWatched = true;
    const forward = pipeline.embedAndForward;
    let step = 0;
    pipeline.embedAndForward = async function watched(...args) {
      const n = ++step;
      const start = Date.now();
      if (n <= limit) log(`шаг ${n}: ${args[1]} ток. начат`);
      const logits = await forward.apply(this, args);
      await this.device.sync();
      if (n <= limit) log(`шаг ${n} готов за ${Date.now() - start} мс`);
      return logits;
    };
  }
}
