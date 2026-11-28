const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');

async function start(t) {
  const serverPath = require.resolve('../server.js');
  delete require.cache[serverPath];
  const { createCaptionServer } = require(serverPath);
  const server = createCaptionServer();
  t.after(() => new Promise((resolve) => server.close(resolve)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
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
