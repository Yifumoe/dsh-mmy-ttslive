// dsh-mmy-ttslive · 字幕接口层
// 本地 HTTP，默认 7788：POST /caption 入队，窗口 GET /next 拉最新一段。
// 额外保留最近 60 条历史，供窗口做「上一句 / 下一句 / 历史记录」。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { spawn } = require('node:child_process');

const CACHE = path.join(__dirname, '.cache');

const PORTS = [7788, 7789, 7790, 7791];
const HISTORY_MAX = 60;
const instance = randomUUID();
const LOOK_TIMEOUT_MS = 120000;

// 读 .cache/look-last.json 给窗口做「上次看的结果」兜底展示。
function readLookLast() {
  try {
    const p = path.join(__dirname, '..', '.cache', 'look-last.json');
    const j = JSON.parse(fs.readFileSync(p, 'utf8'));
    return { at: j.at || 0, sessionId: j.sessionId || '', lineCount: j.lineCount || 0 };
  } catch {
    return null;
  }
}

let latest = { seq: 0, text: '', index: 0, total: 0, prev: '', next: '', live: false, ts: 0 };
let latestPath;
let history = []; // 最近的已播句子，旧→新
let skin = 'a';

function restoreLatest() {
  try {
    const saved = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
    if (!Number.isSafeInteger(saved?.seq) || saved.seq < 1 || saved.seq >= Number.MAX_SAFE_INTEGER ||
        typeof saved.text !== 'string' || !saved.text.trim()) {
      console.warn('[ttslive] 忽略无效的末句缓存');
      return;
    }
    latest = {
      ...latest,
      seq: saved.seq,
      text: saved.text,
      index: Number.isFinite(saved.index) ? saved.index : 0,
      total: Number.isFinite(saved.total) ? saved.total : 0,
      ts: Number.isFinite(saved.ts) ? saved.ts : 0,
      live: false,
    };
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[ttslive] 读取末句缓存失败:', error.code || error.name);
  }
}

function saveLatest() {
  if (!latestPath || !latest.text) return;
  const temp = latestPath + '.' + process.pid + '.tmp';
  const { seq, text, index, total, ts } = latest;
  try {
    fs.writeFileSync(temp, JSON.stringify({ seq, text, index, total, ts }), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, latestPath);
  } catch (error) {
    console.warn('[ttslive] 保存末句缓存失败:', error.code || error.name);
    try { fs.unlinkSync(temp); } catch {}
  }
}

function send(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 200000) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
    req.on('error', () => resolve({}));
  });
}

function pushHistory(entry) {
  history.push(entry);
  if (history.length > HISTORY_MAX) history = history.slice(-HISTORY_MAX);
}

async function route(req, res, handleLook) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;
  if (p === '/look' || p === '/look-result') return handleLook(req, res, p);

  if (p === '/health') return send(res, 200, { ok: true, seq: latest.seq, skin });

  if (p === '/next') {
    const cursor = Number(url.searchParams.get('since') || 0);
    const since = Number.isSafeInteger(cursor) && cursor >= 0 ? cursor : 0;
    const previousInstance = url.searchParams.get('instance');
    if ((previousInstance && previousInstance !== instance) || latest.seq > since || (latest.seq > 0 && latest.seq < since)) {
      return send(res, 200, { has: true, instance, ...latest });
    }
    return send(res, 200, { has: false, instance, seq: latest.seq });
  }

  if (p === '/history') {
    const limit = Math.max(1, Math.min(HISTORY_MAX, Number(url.searchParams.get('limit') || 20)));
    return send(res, 200, { items: history.slice(-limit), total: history.length });
  }

  if (p === '/caption' && req.method === 'POST') {
    const body = await readBody(req);
    const text = String(body.text || '').trim();
    if (!text) return send(res, 400, { ok: false, error: 'empty text' });
    console.log(`[caption] t=${Date.now()} idx=${Number(body.index || 0)}/${Number(body.total || 0)} dur=${Number(body.duration || 0)} text=${String(body.text || '').slice(0, 16)}`);
    latest = {
      seq: latest.seq + 1,
      text,
      index: Number(body.index || 0),
      total: Number(body.total || 0),
      prev: String(body.prev || ''),
      next: String(body.next || ''),
      duration: Math.max(0, Number(body.duration || 0)),
      breaks: Array.isArray(body.breaks) ? body.breaks.map((x) => Math.max(0, Math.min(1, Number(x) || 0))) : [],
      speed: Math.max(0.1, Number(body.speed || 1.12)),
      live: true,
      ts: Date.now(),
    };
    pushHistory({ seq: latest.seq, text, index: latest.index, total: latest.total, ts: latest.ts });
    saveLatest();
    return send(res, 200, { ok: true, seq: latest.seq });
  }

  // 播放结束：只把 live 置 false，不清文本——字幕窗要留在屏幕上，不消失。
  if (p === '/clear' && req.method === 'POST') {
    latest = { ...latest, seq: latest.seq + 1, live: false, ts: Date.now() };
    saveLatest();
    return send(res, 200, { ok: true, seq: latest.seq });
  }

  if (p === '/skin') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const next = String(body.skin || '').toLowerCase();
      if (next === 'a' || next === 'b') skin = next;
      return send(res, 200, { ok: true, skin });
    }
    return send(res, 200, { skin });
  }

  if (p === '/state') {
    return send(res, 200, {
      skin,
      seq: latest.seq,
      text: latest.text,
      index: latest.index,
      total: latest.total,
      live: latest.live,
      historyTotal: history.length,
    });
  }

  return send(res, 404, { ok: false, error: 'not found' });
}

function authorized(req, token) {
  if (typeof req.headers.authorization !== 'string' || !token) return false;
  const actual = Buffer.from(req.headers.authorization);
  const expected = Buffer.from('Bearer ' + token);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function launchLook({ requestId, resultToken, port, onError }) {
  const host = path.resolve(__dirname, '..');
  const child = spawn(process.execPath, [path.join(host, 'tools', 'look-now.mjs')], {
    cwd: host,
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, TTSLIVE_LOOK_REQUEST_ID: requestId,
      TTSLIVE_LOOK_RESULT_TOKEN: resultToken, TTSLIVE_LOOK_RESULT_PORT: String(port) },
  });
  child.once('error', onError);
  child.once('exit', (code, signal) => { if (code !== 0 || signal) onError(); });
  child.unref();
}

function createLookHandler({ lookWindowToken, runLook = launchLook, now = Date.now } = {}) {
  const enabled = typeof lookWindowToken === 'string' && /^[0-9a-f]{64}$/.test(lookWindowToken);
  let current = { state: 'idle', requestId: null, deadline: 0, message: '' };
  let resultToken = null;

  function finish(state, message) {
    current = { ...current, state, message };
    resultToken = null;
  }

  function expire() {
    if (current.state === 'running' && now() >= current.deadline) finish('timeout', '超时没回话');
  }

  return async (req, res, pathname) => {
    if (!enabled) return send(res, 403, { ok: false, error: 'look disabled' });
    if (pathname === '/look-result' && req.method === 'POST') {
      expire();
      const token = resultToken;
      if (!authorized(req, token)) return send(res, 401, { ok: false, error: 'unauthorized' });
      const body = await readBody(req);
      // Recheck after reading the body: expiry, a new request or another callback may have won.
      expire();
      if (token !== resultToken || body?.requestId !== current.requestId) {
        return send(res, 409, { ok: false, error: 'request is no longer current' });
      }
      if (typeof body.ok !== 'boolean' || typeof body.message !== 'string') {
        return send(res, 400, { ok: false, error: 'invalid result' });
      }
      finish(body.ok ? 'ok' : 'error', body.message.slice(0, 1000));
      return send(res, 200, { ok: true });
    }

    if (pathname !== '/look' || !['GET', 'POST'].includes(req.method)) {
      return send(res, 405, { ok: false, error: 'method not allowed' });
    }
    if (!authorized(req, lookWindowToken)) return send(res, 401, { ok: false, error: 'unauthorized' });
    expire();
    if (req.method === 'GET') {
      return send(res, 200, { ok: current.state === 'ok', ...current, last: readLookLast() });
    }
    if (current.state === 'running') return send(res, 200, { ok: true, ...current });

    const requestId = randomUUID();
    resultToken = randomBytes(32).toString('hex');
    current = { state: 'running', requestId, deadline: now() + LOOK_TIMEOUT_MS, message: '开始看' };
    const onError = () => {
      if (current.requestId === requestId && current.state === 'running') finish('error', '看屏助手启动或执行失败');
    };
    try {
      runLook({ requestId, resultToken, port: req.socket.localPort, onError });
    } catch {
      onError();
    }
    const ok = current.state === 'running';
    return send(res, ok ? 200 : 500, { ok, ...current });
  };
}

function createCaptionServer(options) {
  const handleLook = createLookHandler(options);
  return http.createServer((req, res) => {
    route(req, res, handleLook).catch((err) => {
      try {
        send(res, 500, { ok: false, error: String(err && err.message) });
      } catch {}
    });
  });
}

function listen(ports, cacheDir, options, i = 0) {
  if (i >= ports.length) {
    console.error('[ttslive] 7788-7791 全被占用，放弃');
    process.exit(1);
  }
  const server = createCaptionServer(options);
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') return listen(ports, cacheDir, options, i + 1);
    console.error('[ttslive] 监听失败：', err && err.message);
    process.exit(1);
  });
  server.listen(ports[i], '127.0.0.1', () => {
    const port = server.address().port;
    fs.writeFileSync(path.join(cacheDir, 'ttslive-port.txt'), String(port), 'utf8');
    console.log('[ttslive] 字幕接口在 http://127.0.0.1:' + port);
  });
}

function startCaptionService({ cacheDir = CACHE, ports = PORTS } = {}) {
  fs.mkdirSync(cacheDir, { recursive: true });
  latestPath = path.join(cacheDir, 'ttslive-latest.json');
  restoreLatest();
  const lookWindowToken = process.env.TTSLIVE_ENABLE_LOOK === '1' ? process.env.TTSLIVE_LOOK_WINDOW_TOKEN : undefined;
  delete process.env.TTSLIVE_LOOK_WINDOW_TOKEN;
  listen(ports, cacheDir, { lookWindowToken });
}

if (require.main === module) startCaptionService();

module.exports = { createCaptionServer, startCaptionService };
