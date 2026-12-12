import * as store from './store.js';
import { initSidebar } from './sidebar.js';
import { initChat, showChat, newChat } from './chat.js';
import { initModelUI } from './model-ui.js';
import { closePreview } from './preview.js';
import { initAurora } from './aurora.js';

store.load();
initAurora();
initSidebar({
  onNew: () => newChat(),
  onOpen: (id) => showChat(id),
  onActiveRemoved: () => showChat(null),
});
initChat();
initModelUI();

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePreview(); });
