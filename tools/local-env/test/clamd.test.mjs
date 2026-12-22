// The tool's side of the local virus checker (no Docker needed: a stand-in for clamd on 127.0.0.1).
import assert from 'node:assert/strict';
import net from 'node:net';
import { test } from 'node:test';
import { clamdReady, clamdScan, localDevScannerEnv, waitForClamd } from '../lib/clamd.mjs';

async function standIn(onData) {
  const server = net.createServer((socket) => socket.on('data', (data) => onData(socket, data)));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: server.address().port, close: () => new Promise((resolve) => server.close(resolve)) };
}

test('IMP-19@import FR 6: ready means clamd answered PING; an open port without an answer is not ready', async () => {
  const loaded = await standIn((socket) => socket.end('PONG\0'));
  assert.equal(await clamdReady(loaded.port), true);
  await loaded.close();
  const loading = await standIn((socket) => socket.destroy());
  assert.equal(await clamdReady(loading.port), false);
  await loading.close();
  assert.equal(await clamdReady(loading.port), false); // nothing listens
});

test('IMP-19@import FR 6: a scan sends the bytes over INSTREAM and returns the answer', async () => {
  let received = Buffer.alloc(0);
  const server = await standIn((socket, data) => {
    received = Buffer.concat([received, data]);
    if (received.subarray(-4).equals(Buffer.alloc(4))) socket.end('stream: OK\0');
  });
  assert.equal(await clamdScan(server.port, Buffer.from('synthetic')), 'stream: OK');
  assert.ok(received.toString('latin1').startsWith('zINSTREAM\0\0\0\0\tsynthetic'));
  await server.close();
});

test('the wait ends with «not ready» after its time, or as soon as clamd answers', async () => {
  assert.equal(await waitForClamd(1, 0, { ready: async () => false }), false);
  let asked = 0;
  assert.equal(await waitForClamd(1, 1000, { ready: async () => ++asked === 2, intervalMs: 1 }), true);
});

test('IMP-19@import FR 6: local:dev takes the local clamd unless a checker was chosen', () => {
  const values = { WS_LOCAL_CLAMD_PORT: '3310' };
  assert.deepEqual(localDevScannerEnv({}, values), { WS_CLAMD_ADDRESS: '127.0.0.1:3310' });
  assert.deepEqual(localDevScannerEnv({ WS_CLAMD_ADDRESS: '/run/clamd.sock' }, values), {});
  assert.deepEqual(localDevScannerEnv({ WS_FILE_SCANNER: 'test' }, values), {});
});
