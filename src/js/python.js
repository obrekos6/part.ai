// Python в браузере (Pyodide) в отдельном потоке: считает и рисует, но до файлов и программ компьютера не дотягивается.
const BASE = 'https://cdn.jsdelivr.net/pyodide/v314.0.8/full/';

const WORKER = `
let out = '';
const ready = import('${BASE}pyodide.mjs').then((m) => m.loadPyodide({ indexURL: '${BASE}' }));
ready.catch(() => {});
const RUN = \`
import os, sys, io, base64, shutil, tempfile, warnings
sys.set_int_max_str_digits(0)  # огромные числа тоже можно превратить в текст
warnings.filterwarnings('ignore', message='.*non-interactive.*')
os.environ['MPLBACKEND'] = 'Agg'
folder = tempfile.mkdtemp(); os.chdir(folder)  # каждый запуск — в своей пустой папке
try:
    exec(compile(CODE, 'code.py', 'exec'), {'__name__': '__main__'})
finally:
    images = []
    if 'matplotlib.pyplot' in sys.modules:
        plt = sys.modules['matplotlib.pyplot']
        for n in plt.get_fignums():
            buf = io.BytesIO(); plt.figure(n).savefig(buf, format='png', bbox_inches='tight', dpi=110)
            images.append(base64.b64encode(buf.getvalue()).decode())
        plt.close('all')
    if not images:
        for name in sorted(os.listdir('.')):
            if name.lower().endswith(('.png', '.jpg', '.jpeg', '.gif')):
                with open(name, 'rb') as f: images.append(base64.b64encode(f.read()).decode())
    IMAGES = images[:4]
    os.chdir('/'); shutil.rmtree(folder, ignore_errors=True)
\`;
onmessage = async ({ data: code }) => {
  out = '';
  let py, globals, error = '';
  try {
    py = await ready;
    const add = (line) => { if (out.length < 8000) out += line + '\\n'; };
    py.setStdout({ batched: add });
    py.setStderr({ batched: add });
    await py.loadPackagesFromImports(code, { messageCallback: () => {} }); // без служебных строк «Loading…»
    postMessage({ started: true });
    globals = py.toPy({ CODE: code });
    try { await py.runPythonAsync(RUN, { globals }); }
    catch (e) { error = String(e.message || e).trim().split('\\n').slice(-3).join('\\n'); }
    const images = globals.has('IMAGES') ? globals.get('IMAGES').toJs() : [];
    postMessage({ done: true, out, error, images });
  } catch (e) {
    postMessage({ done: true, out, error: String(e.message || e), images: [], broken: !py });
  }
  globals?.destroy();
};
`;

let worker = null;
let cancel = null;

/** «Стоп»: прерываем то, что выполняется прямо сейчас. */
export const stopPython = () => cancel?.('Остановлено.');
let queue = Promise.resolve();

function once(code) {
  return new Promise((resolve) => {
    worker ||= new Worker(URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' })), { type: 'module' });
    const stop = (error) => { clearTimeout(timer); cancel = null; worker.terminate(); worker = null; resolve({ out: '', error, images: [] }); };
    cancel = stop;
    // первый раз Python скачивается (десятки мегабайт), сам код — не дольше 30 секунд
    let timer = setTimeout(() => stop('Python не загрузился. Проверьте интернет и нажмите «Запустить».'), 120_000);
    worker.onerror = () => { clearTimeout(timer); stop('Python не загрузился. Проверьте интернет и нажмите «Запустить».'); };
    worker.onmessage = ({ data }) => {
      clearTimeout(timer);
      if (data.started) timer = setTimeout(() => stop('Код работал дольше 30 секунд и остановлен.'), 30_000);
      else {
        cancel = null;
        if (data.broken) { worker.terminate(); worker = null; } // не загрузился — в следующий раз заново
        resolve(data);
      }
    };
    worker.postMessage(code);
  });
}

const done = new Map(); // последние запуски

/** Запуски идут по очереди: поток один. fresh — выполнить заново (нажали «Запустить» ещё раз). */
export function runPython(code, fresh = false) {
  if (!fresh && done.has(code)) return done.get(code);
  const result = queue.then(() => once(code));
  queue = result.catch(() => {});
  done.set(code, result);
  result.then((r) => { if (r.broken || (!r.out && !r.images.length && r.error)) done.delete(code); });
  if (done.size > 12) done.delete(done.keys().next().value);
  return result;
}
