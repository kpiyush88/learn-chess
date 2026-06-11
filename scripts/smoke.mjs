const base = process.env.BASE || 'http://localhost:3000';
const post = (type, payload) => fetch(base + '/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, gameId: 'smoke', ...payload }) }).then(r => r.json());

const assert = (cond, msg) => { if (!cond) { console.error('FAIL:', msg); process.exit(1); } };

const g = await post('newgame', { fen: 'start' });
assert(g.ok && g.seq > 0, 'newgame accepted');
const m1 = await post('move', { player: 'user', san: 'e4', fen: 'x', candidates: [] });
assert(m1.seq === g.seq + 1, 'seq increments');
const events = await (await fetch(base + '/events?since=' + (g.seq - 1))).json();
assert(events.length >= 2, 'events readable');
assert(events.every(e => e.seq && e.ts && e.type), 'event schema: seq/ts/type present');
const mentor = await (await fetch(base + '/mentor?since=0')).json();
assert(Array.isArray(mentor), 'mentor endpoint returns array');
console.log('SMOKE PASS');
