// Своё окно ввода: window.prompt есть не везде (встроенные браузеры его не показывают).
export function askText(title, { type = 'text', value = '' } = {}) {
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'ask';
    box.innerHTML = '<form method="dialog"><p></p><input autocomplete="off"><div><button value="no" formnovalidate>Отмена</button><button value="ok" class="ok">Готово</button></div></form>';
    box.querySelector('p').textContent = title;
    const input = box.querySelector('input');
    input.type = type;
    input.value = value;
    input.setAttribute('aria-label', title);
    // Enter в поле — это «Готово», а не первая кнопка
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); box.close('ok'); } });
    box.addEventListener('close', () => { resolve(box.returnValue === 'ok' ? input.value : null); box.remove(); });
    document.body.append(box);
    box.showModal();
    input.focus();
  });
}
