import fs from 'node:fs';
import { defineConfig } from 'vite';

// `npm run phone` — локальный сайт по https для телефона: без https браузер не даёт доступ к видеокарте (WebGPU).
// Сертификат самодельный и лежит в certs.local/ (в git не попадает).
import { pcModel } from './server/pc-model.js';

// сообщения о сбоях с телефона печатаем в окне сервера
const deviceLog = {
  name: 'device-log',
  apply: 'serve',
  configureServer(server) {
    server.middlewares.use('/__log', (req, res) => {
      let body = '';
      req.on('data', (chunk) => { if (body.length < 4000) body += chunk; });
      req.on('end', () => {
        console.log(`[устройство ${req.socket.remoteAddress}] ${body.replace(/\s+/g, ' ')}`);
        res.end('ok');
      });
    });
  },
};

export default defineConfig(({ mode }) => ({
  base: '/part.ai/',
  plugins: [deviceLog, pcModel()],
  server: mode === 'phone'
    ? { https: { key: fs.readFileSync('certs.local/key.pem'), cert: fs.readFileSync('certs.local/cert.pem') } }
    : {},
}));
