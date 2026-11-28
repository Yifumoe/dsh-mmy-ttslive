const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

async function start(t) {
  const serverPath = require.resolve('../server.js');
  delete require.cache[serverPath];
  const { createCaptionServer } = require(serverPath);
  const server = createCaptionServer();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return requester(server.address().port);
}

function requester(port) {
  const base = 'http://127.0.0.1:' + port;
  return async (path, body) => {
    const options = { headers: { connection: 'close' } };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers['content-type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await fetch(base + path, options);
    assert.equal(response.status, 200);
    return response.json();
  };
}

function processFixture(t) {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ttslive-cache-'));
  const stops = [];
  t.after(async () => {
    await Promise.all(stops.map((stop) => stop()));
    fs.rmSync(cacheDir, { recursive: true, force: true });
  });
  return {
    snapshot: path.join(cacheDir, 'ttslive-latest.json'),
    async start() {
      const child = spawn(process.execPath, ['-e',
        'require(process.argv[1]).startCaptionService({ cacheDir: process.argv[2], ports: [0] })',
        require.resolve('../server.js'), cacheDir,
      ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
      const exit = once(child, 'exit');
      const stop = async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exit;
      };
      stops.push(stop);
      const [ready] = await Promise.race([
        once(child.stdout, 'data', { signal: AbortSignal.timeout(5000) }),
        exit.then(() => { throw new Error('Caption server exited before ready: ' + stderr); }),
      ]);
      assert.match(String(ready), /127\.0\.0\.1:\d+/);
      const port = Number(fs.readFileSync(path.join(cacheDir, 'ttslive-port.txt'), 'utf8'));
      return { request: requester(port), stop };
    },
  };
}

test('new window sees current caption and clear keeps the text', async (t) => {
  const request = await start(t);
  await request('/caption', { text: 'caption', duration: 4, index: 1 });
  const first = await request('/next?since=0');
  assert.equal(first.has, true);
  assert.equal(first.text, 'caption');
  assert.equal(first.live, true);
  assert.ok(first.instance);
  const same = await request('/next?since=' + first.seq + '&instance=' + first.instance);
  assert.deepEqual(same, { has: false, seq: first.seq, instance: first.instance });

  await request('/clear', {});
  const done = await request('/next?since=' + first.seq);
  assert.equal(done.has, true);
  assert.equal(done.seq, first.seq + 1);
  assert.equal(done.text, first.text);
  assert.equal(done.live, false);
});

test('a replacement server resets the cursor before and after its first caption', async (t) => {
  const first = await start(t);
  await first('/caption', { text: 'old caption' });
  const old = await first('/next');
  const second = await start(t);
  const oldCursor = '/next?since=' + old.seq + '&instance=' + old.instance;
  const reset = await second(oldCursor);
  assert.notEqual(reset.instance, old.instance);
  assert.equal(reset.seq, 0);
  assert.equal(reset.has, true);
  assert.equal(reset.live, false);
  assert.equal(reset.text, '');

  await second('/caption', { text: 'new caption' });
  const latest = await second(oldCursor);
  assert.equal(latest.seq, old.seq);
  assert.equal(latest.has, true);
  assert.equal(latest.text, 'new caption');
  assert.equal((await second('/next?since=1000')).text, 'new caption');
});

test('real process restart restores the last caption as inactive and accepts the next live caption', async (t) => {
  const fixture = processFixture(t);
  const first = await fixture.start();
  await first.request('/caption', { text: 'earlier sentence' });
  await first.request('/caption', { text: '最后一句', index: 2, total: 3, prev: 'earlier sentence', next: 'future sentence' });
  const playing = await first.request('/next');
  assert.equal(playing.live, true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(fixture.snapshot, 'utf8'))).sort(), [
    'index', 'seq', 'text', 'total', 'ts',
  ]);
  await first.stop();

  const second = await fixture.start();
  const reopened = await second.request('/next?since=' + playing.seq + '&instance=' + playing.instance);
  assert.equal(reopened.has, true);
  assert.notEqual(reopened.instance, playing.instance);
  assert.equal(reopened.seq, playing.seq);
  assert.equal(reopened.text, '最后一句');
  assert.equal(reopened.index, 2);
  assert.equal(reopened.live, false);
  assert.equal((await second.request('/history')).total, 0);
  const fresh = await second.request('/next?since=0');
  assert.equal(fresh.text, reopened.text);
  assert.equal(fresh.live, false);

  await second.request('/caption', { text: '下一句' });
  const next = await second.request('/next?since=' + reopened.seq + '&instance=' + reopened.instance);
  assert.equal(next.has, true);
  assert.equal(next.seq, reopened.seq + 1);
  assert.equal(next.text, '下一句');
  assert.equal(next.live, true);
  const clear = await second.request('/clear', {});
  await second.stop();

  const third = await fixture.start();
  const ended = await third.request('/next?since=0');
  assert.equal(ended.seq, clear.seq);
  assert.equal(ended.text, next.text);
  assert.equal(ended.live, false);
});

test('a corrupt caption cache does not prevent playback or replacement of the cache', async (t) => {
  const fixture = processFixture(t);
  fs.writeFileSync(fixture.snapshot, '{"seq":');
  const service = await fixture.start();
  const empty = await service.request('/next?since=0');
  assert.equal(empty.has, false);
  assert.equal(empty.seq, 0);
  await service.request('/caption', { text: 'usable again' });
  assert.equal(JSON.parse(fs.readFileSync(fixture.snapshot, 'utf8')).text, 'usable again');
});
