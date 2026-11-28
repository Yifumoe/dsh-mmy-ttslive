// dsh-mmy-ttslive · 字幕接口层
// 本地 HTTP，默认 7788：POST /caption 入队，窗口 GET /next 拉最新一段。
// 额外保留最近 60 条历史，供窗口做「上一句 / 下一句 / 历史记录」。
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');

const CACHE = path.join(__dirname, '.cache');

const PORTS = [7788, 7789, 7790, 7791];
const HISTORY_MAX = 60;
const instance = randomUUID();
const LOOK_TIMEOUT_MS = 120000;
let look = { state: 'idle', at: 0, result: null, error: null };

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
let history = []; // 最近的已播句子，旧→新
let skin = 'a';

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

async function route(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const p = url.pathname;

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
    return send(res, 200, { ok: true, seq: latest.seq });
  }

  // 播放结束：只把 live 置 false，不清文本——字幕窗要留在屏幕上，不消失。
  if (p === '/clear' && req.method === 'POST') {
    latest = { ...latest, seq: latest.seq + 1, live: false, ts: Date.now() };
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

  // 待机条「看」按钮：起一个后台脚本，往当前桌面会话排一条看屏幕请求。
  // 2026-11-22：原来 spawn 完立刻回 200、窗口 3 秒后一律复原，导致「点完看不出成没成」。
  // 现在把这一拍的状态记在 look 里，窗口轮询 /look 拿真实结果（ok/error/running）。
  if (p === '/look' && req.method === 'POST') {
    if (look.state === 'running' && Date.now() - look.at < LOOK_TIMEOUT_MS) {
      return send(res, 200, { ok: true, state: 'running', message: '还在看' });
    }
    const script = path.resolve(__dirname, '..', 'tools', 'look-now.mjs');
    look = { state: 'running', at: Date.now(), result: null, error: null };
    try {
      const child = spawn(process.execPath, [script], {
        cwd: path.resolve(__dirname, '..'),
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
      });
      child.unref();
      look.at = Date.now();
      console.log('[look] requested t=' + look.at);
      return send(res, 200, { ok: true, state: 'running', message: '开始看' });
    } catch (e) {
      look = { state: 'error', at: Date.now(), result: null, error: String(e?.message ?? e) };
      return send(res, 500, { ok: false, state: 'error', error: look.error });
    }
  }

  if (p === '/look' && req.method === 'GET') {
    let state = look.state;
    if (state === 'running' && Date.now() - look.at > LOOK_TIMEOUT_MS) {
      state = 'timeout';
      look = { ...look, state: 'timeout', error: '超时没回话' };
    }
    return send(res, 200, {
      ok: state === 'ok',
      state,
      message: look.result || look.error || '',
      at: look.at,
      elapsed: look.at ? Date.now() - look.at : 0,
      last: readLookLast(),
    });
  }

  // 后台脚本回填结果：POST /look-result { ok, message }
  if (p === '/look-result' && req.method === 'POST') {
    const body = await readBody(req);
    const okFlag = body.ok !== false;
    look = {
      state: okFlag ? 'ok' : 'error',
      at: Date.now(),
      result: okFlag ? String(body.message || '看完了') : null,
      error: okFlag ? null : String(body.message || '失败'),
    };
    console.log('[look] result ok=' + okFlag + ' msg=' + String(body.message || '').slice(0, 60));
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { ok: false, error: 'not found' });
}

function createCaptionServer() {
  return http.createServer((req, res) => {
    route(req, res).catch((err) => {
      try {
        send(res, 500, { ok: false, error: String(err && err.message) });
      } catch {}
    });
  });
}

function listen(i) {
  if (i >= PORTS.length) {
    console.error('[ttslive] 7788-7791 全被占用，放弃');
    process.exit(1);
  }
  const port = PORTS[i];
  const server = createCaptionServer();
  server.on('error', (err) => {
    if (err && err.code === 'EADDRINUSE') return listen(i + 1);
    console.error('[ttslive] 监听失败：', err && err.message);
    process.exit(1);
  });
  server.listen(port, '127.0.0.1', () => {
    fs.writeFileSync(path.join(CACHE, 'ttslive-port.txt'), String(port), 'utf8');
    console.log('[ttslive] 字幕接口在 http://127.0.0.1:' + port);
  });
}

if (require.main === module) {
  fs.mkdirSync(CACHE, { recursive: true });
  listen(0);
}

module.exports = { createCaptionServer };
