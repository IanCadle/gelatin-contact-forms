import fs from 'node:fs';
import path from 'node:path';

/** A second DevTools connection to the page a browser shows, for input, emulation and pictures. */
export async function connect(userDir) {
  const [port, address] = fs.readFileSync(path.join(userDir, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
  const ws = new WebSocket(`ws://127.0.0.1:${port}${address}`);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const waiting = new Map();
  let id = 0;
  let sessionId;
  ws.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const p = waiting.get(m.id);
    waiting.delete(m.id);
    if (m.error) p?.reject(new Error(m.error.message)); else p?.resolve(m.result);
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetInfos } = await send('Target.getTargets');
  const page = targetInfos.filter((t) => t.type === 'page').at(-1);
  ({ sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true }));
  await send('Page.enable');
  return { send, close: () => ws.close() };
}
