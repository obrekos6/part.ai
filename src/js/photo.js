// Уменьшает картинку перед отправкой: модели хватает 1280 точек, в истории остаётся маленькая копия.
export async function shrink(file, max, quality = 0.85) {
  const img = await createImageBitmap(file);
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(img.width * k);
  cv.height = Math.round(img.height * k);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; // прозрачный фон в JPEG стал бы чёрным
  ctx.fillRect(0, 0, cv.width, cv.height);
  ctx.drawImage(img, 0, 0, cv.width, cv.height);
  img.close();
  return cv.toDataURL('image/jpeg', quality);
}
