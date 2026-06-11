import { test, before, after } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.GAME_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lc-test-'));
const { app } = await import('../server.js');

let server, base;
before(() => new Promise(res => {
  server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; res(); });
}));
after(() => server.close());

test('POST /events assigns increasing seq and GET /events?since filters', async () => {
  const r1 = await (await fetch(base + '/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'newgame', gameId: 'g1', fen: 'startpos' }) })).json();
  const r2 = await (await fetch(base + '/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'move', gameId: 'g1', san: 'e4' }) })).json();
  assert.equal(r1.seq, 1);
  assert.equal(r2.seq, 2);
  const all = await (await fetch(base + '/events?since=0')).json();
  assert.equal(all.length, 2);
  const tail = await (await fetch(base + '/events?since=1')).json();
  assert.equal(tail.length, 1);
  assert.equal(tail[0].san, 'e4');
});

test('GET /mentor reads out-of-band file appends', async () => {
  const mentorFile = path.join(process.env.GAME_DIR, 'mentor.jsonl');
  fs.appendFileSync(mentorFile, JSON.stringify({ seq: 1, type: 'coach', text: 'hi' }) + '\n');
  const msgs = await (await fetch(base + '/mentor?since=0')).json();
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, 'hi');
});

test('corrupt lines are skipped, not fatal', async () => {
  fs.appendFileSync(path.join(process.env.GAME_DIR, 'mentor.jsonl'), 'not json\n');
  const msgs = await (await fetch(base + '/mentor?since=0')).json();
  assert.equal(msgs.length, 1);
});
