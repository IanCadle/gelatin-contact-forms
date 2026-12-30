import { HEAVY_JOBS, type HeavyJob, type HeavyResult } from './heavy-worker';

/** Does one job on a thread of its own, or on this one where the page may not start workers. */
export function runHeavy<K extends HeavyJob>(job: K): Promise<HeavyResult<K>> {
  return new Promise<HeavyResult<K>>((resolve, reject) => {
    const worker = new Worker(new URL('./heavy-worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<HeavyResult<K>>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    worker.postMessage(job);
  }).catch(() => HEAVY_JOBS[job]() as HeavyResult<K>);
}
