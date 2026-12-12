import * as store from './store.js';
import { initTheme } from './theme.js';
import { initSidebar } from './sidebar.js';
import { initChat, showChat, newChat } from './chat.js';
import { initModelUI } from './model-ui.js';
import { closePreview } from './preview.js';
import { initSheet } from './sheet.js';
import { initAurora } from './aurora.js';

store.load();
initTheme();
initAurora();
initSidebar({
  onNew: () => newChat(),
  onOpen: (id) => showChat(id),
  onActiveRemoved: () => showChat(null),
});
initChat();
initSheet();
initModelUI();

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePreview(); });
