import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { isDue, isNewer, latestVersion, updateAddress } from './update.ts';

test('only a higher version is newer', () => {
  assert.ok(isNewer('0.3.1', '0.3.0'));
  assert.ok(isNewer('0.10.0', '0.9.9'));
  assert.ok(isNewer('1.0.0', '0.99.99'));
  for (const v of ['0.3.0', '0.2.9', '0.3', 'v0.4.0', '9.9.9-beta', '', null, 7]) assert.ok(!isNewer(v, '0.3.0'), String(v));
});

test('the check runs once a day, and again when the clock was set back', () => {
  const now = new Date('2026-12-27T12:00:00Z');
  assert.ok(isDue(null, now));
  assert.ok(!isDue({ at: '2026-12-27T01:00:00Z', version: null }, now));
  assert.ok(isDue({ at: '2026-12-26T11:00:00Z', version: null }, now));
  assert.ok(isDue({ at: '2027-06-01T00:00:00Z', version: null }, now));
  assert.ok(isDue({ at: 'x', version: null }, now));
});

test('the installed app asks GitHub only; a test copy asks this PC only', () => {
  assert.match(updateAddress({ packaged: true, testServer: 'http://127.0.0.1:1' })!, /^https:\/\/github\.com\//);
  assert.equal(updateAddress({ packaged: false, testServer: undefined }), null);
  assert.equal(updateAddress({ packaged: false, testServer: 'http://evil.example' }), null);
});

test('the version comes from the address of the latest release, and trouble is quiet', async (t) => {
  let location: string | undefined = 'https://github.com/x/y/releases/tag/v1.2.3';
  let asked: string | undefined;
  const server = createServer((q, r) => {
    asked = q.headers['user-agent'];
    r.writeHead(location ? 302 : 200, location ? { location } : {}).end('body');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}/releases/latest`;
  assert.equal(await latestVersion(at), '1.2.3');
  assert.equal(asked, 'Atuwa', 'nothing about the PC is told');
  for (const bad of ['https://github.com/x/y/releases', 'https://x/releases/tag/v1.2.3-beta', 'https://x/releases/tag/v1.2.3<script>', undefined]) {
    location = bad;
    assert.equal(await latestVersion(at), null);
  }
  assert.equal(await latestVersion('http://127.0.0.1:9/'), null);
});
