// Воркер для Core: тяжёлые вычисления Qwen идут в отдельном потоке, интерфейс не подвисает.
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';

const handler = new WebWorkerMLCEngineHandler();
self.onmessage = (msg) => handler.onmessage(msg);
