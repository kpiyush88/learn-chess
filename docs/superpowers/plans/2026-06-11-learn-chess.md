# learn-chess Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A local chess-mentor app: the user plays on a visual board, Stockfish (WASM) provides correct analysis, and the live Claude Code session subscribes to a file-based event bus to play replies and coach.

**Architecture:** Express server serves a no-build vanilla-JS frontend and a JSONL event bus (`game/events.jsonl` in, `game/mentor.jsonl` out). The frontend validates moves with chess.js, analyzes every position with a Stockfish web worker (MultiPV 3), publishes events, and polls for mentor messages. Claude Code appends mentor messages out-of-band. If the mentor is silent, the frontend auto-plays an engine candidate so the game never stalls.

**Tech Stack:** Node 18+, Express, chess.js (ESM, served from node_modules), stockfish (npm, single-threaded WASM build), vanilla JS/HTML/CSS. No bundler — the spec's Vite+TS was dropped as YAGNI to keep DevTools iteration instant; everything else follows the spec.

**File structure:**

```
server.js                 # Express: static + /events + /mentor endpoints
package.json
public/index.html         # Layout A: board left, mentor sidebar right
public/style.css
public/js/app.js          # Game orchestration (events, polling, fallback, takeback)
public/js/board.js        # Board renderer: squares, pieces, arrows, ghost preview
public/js/engine.js       # Stockfish worker wrapper (UCI, MultiPV parse)
public/engine/            # Stockfish files copied by setup script (gitignored)
scripts/setup-engine.mjs  # Copies single-threaded stockfish build into public/engine
scripts/mentor-say.mjs    # Appends a mentor message with next seq
scripts/smoke.mjs         # Scripted game through the bus, asserts schemas
test/server.test.mjs      # Event-bus endpoint tests (node:test)
MENTOR.md                 # Protocol doc for the Claude Code mentor session
game/                     # Runtime state (gitignored)
```

---

### Task 1: Scaffold + event-broker server (TDD)

**Files:**
- Create: `package.json`, `server.js`, `test/server.test.mjs`

- [ ] **Step 1: Init project and install deps**

```bash
npm init -y
npm pkg set name=learn-chess type=commonjs scripts.start="node server.js" scripts.test="node --test test/"
npm install express chess.js stockfish
```

- [ ] **Step 2: Write the failing test**

`test/server.test.mjs`:

```js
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
```

- [ ] **Step 3: Run test to verify it fails**

Run: `node --test test/` — Expected: FAIL (cannot find `../server.js`).

- [ ] **Step 4: Write the server**

`server.js`:

```js
const express = require('express');
const fs = require('fs');
const path = require('path');

const GAME_DIR = process.env.GAME_DIR || path.join(__dirname, 'game');
const EVENTS = path.join(GAME_DIR, 'events.jsonl');
const MENTOR = path.join(GAME_DIR, 'mentor.jsonl');
fs.mkdirSync(GAME_DIR, { recursive: true });

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  res.set('Cross-Origin-Opener-Policy', 'same-origin');
  res.set('Cross-Origin-Embedder-Policy', 'require-corp');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/chessjs', express.static(path.join(__dirname, 'node_modules/chess.js/dist/esm')));

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .map(l => { try { return JSON.parse(l); } catch { return null; } })
    .filter(Boolean);
}

app.post('/events', (req, res) => {
  const lines = readLines(EVENTS);
  const seq = lines.length ? lines[lines.length - 1].seq + 1 : 1;
  fs.appendFileSync(EVENTS, JSON.stringify({ ...req.body, seq, ts: Date.now() }) + '\n');
  res.json({ ok: true, seq });
});

app.get('/events', (req, res) => {
  res.json(readLines(EVENTS).filter(e => e.seq > Number(req.query.since || 0)));
});

app.get('/mentor', (req, res) => {
  res.json(readLines(MENTOR).filter(e => e.seq > Number(req.query.since || 0)));
});

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`learn-chess on http://localhost:${port}`));
}
module.exports = { app, GAME_DIR, EVENTS, MENTOR };
```

- [ ] **Step 5: Run tests to verify they pass** — `node --test test/` → 3 pass.

- [ ] **Step 6: Commit** — `git add -A && git commit -m "feat: event-broker server with JSONL bus"`

---

### Task 2: Stockfish engine setup + worker wrapper

**Files:**
- Create: `scripts/setup-engine.mjs`, `public/js/engine.js`

- [ ] **Step 1: Write the setup script**

`scripts/setup-engine.mjs` (copies the single-threaded WASM build — no SharedArrayBuffer requirement — and writes a manifest so the frontend knows the filename):

```js
import fs from 'node:fs';
import path from 'node:path';

const src = path.resolve('node_modules/stockfish/src');
const dest = path.resolve('public/engine');
fs.mkdirSync(dest, { recursive: true });

const files = fs.readdirSync(src);
// Prefer the lite single-threaded build; fall back to any *-single* build, then plain asm js.
const js = files.find(f => f.includes('lite-single') && f.endsWith('.js'))
  || files.find(f => f.includes('single') && f.endsWith('.js'))
  || files.find(f => f === 'stockfish.js');
if (!js) throw new Error('No single-threaded stockfish build found in ' + src);

const stem = js.replace(/\.js$/, '');
for (const f of files.filter(f => f.startsWith(stem))) {
  fs.copyFileSync(path.join(src, f), path.join(dest, f));
}
fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify({ js }));
console.log('Engine installed:', js);
```

- [ ] **Step 2: Run it and verify** — `node scripts/setup-engine.mjs` → prints `Engine installed: ...`; `public/engine/manifest.json` exists. If the `stockfish` package layout differs, inspect `node_modules/stockfish` and adjust the `src` path (some versions use `src/`, check also package.json `main`).

- [ ] **Step 3: Write the worker wrapper**

`public/js/engine.js`:

```js
export class Engine {
  constructor() { this._listeners = []; this._chain = Promise.resolve(); }

  async init() {
    const { js } = await (await fetch('/engine/manifest.json')).json();
    this.worker = new Worker('/engine/' + js);
    this.worker.onmessage = e => {
      const line = typeof e.data === 'string' ? e.data : '';
      this._listeners.slice().forEach(fn => fn(line));
    };
    this._post('uci');
    await this._waitFor(l => l === 'uciok');
    this._post('setoption name MultiPV value 3');
    this._post('isready');
    await this._waitFor(l => l === 'readyok');
  }

  _post(cmd) { this.worker.postMessage(cmd); }

  _waitFor(pred) {
    return new Promise(res => {
      const fn = line => { if (pred(line)) { this._off(fn); res(line); } };
      this._listeners.push(fn);
    });
  }

  _off(fn) { const i = this._listeners.indexOf(fn); if (i >= 0) this._listeners.splice(i, 1); }

  /** Returns [{scoreCp, mate, pv:[uci...]}] sorted best-first (multipv 1..3). Serialized. */
  analyze(fen, depth = 12) {
    this._chain = this._chain.then(() => this._analyze(fen, depth));
    return this._chain;
  }

  _analyze(fen, depth) {
    return new Promise(resolve => {
      const infos = {};
      const fn = line => {
        if (line.startsWith('info ') && line.includes(' multipv ')) {
          const mpv = Number(line.match(/ multipv (\d+)/)[1]);
          const cp = line.match(/ score cp (-?\d+)/);
          const mate = line.match(/ score mate (-?\d+)/);
          const pvStr = line.split(' pv ')[1];
          if (pvStr) infos[mpv] = {
            scoreCp: cp ? Number(cp[1]) : null,
            mate: mate ? Number(mate[1]) : null,
            pv: pvStr.trim().split(/\s+/),
          };
        }
        if (line.startsWith('bestmove')) {
          this._off(fn);
          resolve(Object.keys(infos).sort((a, b) => a - b).map(k => infos[k]));
        }
      };
      this._listeners.push(fn);
      this._post('position fen ' + fen);
      this._post('go depth ' + depth);
    });
  }
}
```

- [ ] **Step 4: Smoke-check in browser console** (after Task 3's index.html exists, or via a temporary test page): `const e = new Engine(); await e.init(); await e.analyze('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1')` → 3 candidates with pv arrays.

- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: stockfish setup script and UCI worker wrapper"`

---

### Task 3: Board renderer (squares, pieces, arrows, ghost)

**Files:**
- Create: `public/index.html`, `public/style.css`, `public/js/board.js`

- [ ] **Step 1: Write index.html** — Layout A: top bar, board left (with SVG arrow overlay + preview banner), sidebar right (status dot, candidate cards, coaching stream).

```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>learn-chess — your Claude chess mentor</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<header>
  <h1>♞ learn-chess</h1>
  <div class="controls">
    <button id="btn-new">New game</button>
    <button id="btn-takeback">Take back</button>
    <button id="btn-flip">Flip</button>
    <span id="mentor-status" title="Mentor status"><span class="dot"></span> mentor</span>
  </div>
</header>
<main>
  <section id="board-wrap">
    <div id="preview-banner" hidden>
      PREVIEW <span id="preview-label"></span>
      <button id="preview-prev">◀</button>
      <button id="preview-next">▶</button>
      <button id="preview-close">✕ back to game</button>
    </div>
    <div id="board-frame">
      <div id="board"></div>
      <svg id="arrows" viewBox="0 0 800 800"></svg>
    </div>
    <div id="eval-line"></div>
  </section>
  <aside id="sidebar">
    <section id="candidates">
      <h2>Your options</h2>
      <div id="candidate-cards"></div>
    </section>
    <section id="stream-wrap">
      <h2>Mentor</h2>
      <div id="stream"></div>
    </section>
  </aside>
</main>
<script type="module" src="/js/app.js"></script>
</body>
</html>
```

- [ ] **Step 2: Write board.js**

```js
const GLYPHS = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const FILES = 'abcdefgh';

export class Board {
  /** handlers: { onSquareClick(square) } */
  constructor(el, arrowsSvg, handlers = {}) {
    this.el = el; this.svg = arrowsSvg; this.handlers = handlers;
    this.flipped = false; this.selected = null; this.legalTargets = [];
    this.lastMove = null; this.ghost = false;
    el.addEventListener('click', e => {
      const sq = e.target.closest('[data-square]');
      if (sq && this.handlers.onSquareClick) this.handlers.onSquareClick(sq.dataset.square);
    });
  }

  /** fen → render 64 squares with pieces */
  render(fen) {
    const placement = fen.split(' ')[0];
    const grid = {};
    let rank = 8, fileIdx = 0;
    for (const ch of placement) {
      if (ch === '/') { rank--; fileIdx = 0; }
      else if (/\d/.test(ch)) fileIdx += Number(ch);
      else { grid[FILES[fileIdx] + rank] = ch; fileIdx++; }
    }
    this.el.innerHTML = '';
    this.el.classList.toggle('ghost', this.ghost);
    const ranks = this.flipped ? [1,2,3,4,5,6,7,8] : [8,7,6,5,4,3,2,1];
    const files = this.flipped ? [...FILES].reverse() : [...FILES];
    for (const r of ranks) for (const f of files) {
      const square = f + r;
      const d = document.createElement('div');
      d.dataset.square = square;
      d.className = 'sq ' + ((FILES.indexOf(f) + r) % 2 ? 'light' : 'dark');
      if (this.selected === square) d.classList.add('selected');
      if (this.legalTargets.includes(square)) d.classList.add('target');
      if (this.lastMove && (this.lastMove.from === square || this.lastMove.to === square)) d.classList.add('last');
      const piece = grid[square];
      if (piece) {
        const s = document.createElement('span');
        s.className = 'piece ' + (piece === piece.toUpperCase() ? 'white' : 'black');
        s.textContent = GLYPHS[piece.toLowerCase()];
        d.appendChild(s);
      }
      this.el.appendChild(d);
    }
  }

  center(square) {
    const f = FILES.indexOf(square[0]), r = Number(square[1]);
    const x = this.flipped ? 7 - f : f;
    const y = this.flipped ? r - 1 : 8 - r;
    return [x * 100 + 50, y * 100 + 50];
  }

  /** arrows: [{from,to,color}] */
  drawArrows(arrows) {
    this.svg.innerHTML = arrows.map((a, i) => {
      const [x1, y1] = this.center(a.from), [x2, y2] = this.center(a.to);
      const id = 'ah' + i;
      return `<defs><marker id="${id}" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto">
        <path d="M0,0 L4,2 L0,4 z" fill="${a.color}"/></marker></defs>
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${a.color}" stroke-width="14"
        stroke-linecap="round" opacity="0.55" marker-end="url(#${id})"/>`;
    }).join('');
  }

  clearArrows() { this.svg.innerHTML = ''; }
}
```

- [ ] **Step 3: Write style.css**

```css
* { box-sizing: border-box; margin: 0; }
body { font-family: system-ui, sans-serif; background: #262421; color: #eee; min-height: 100vh; }
header { display: flex; align-items: center; justify-content: space-between; padding: 10px 18px; background: #1c1a18; }
h1 { font-size: 18px; } h2 { font-size: 13px; text-transform: uppercase; letter-spacing: .5px; color: #999; margin-bottom: 8px; }
.controls { display: flex; gap: 8px; align-items: center; }
button { background: #3a3733; color: #eee; border: 1px solid #555; border-radius: 6px; padding: 6px 12px; cursor: pointer; }
button:hover { background: #4a4642; }
#mentor-status { font-size: 12px; color: #aaa; margin-left: 8px; }
#mentor-status .dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; background: #777; }
#mentor-status.online .dot { background: #4caf50; }
main { display: flex; gap: 18px; padding: 18px; max-width: 1200px; margin: 0 auto; }
#board-wrap { flex: 1.3; min-width: 0; }
#board-frame { position: relative; aspect-ratio: 1; max-width: 640px; }
#board { display: grid; grid-template-columns: repeat(8, 1fr); width: 100%; height: 100%; border-radius: 6px; overflow: hidden; }
#arrows { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.sq { position: relative; display: flex; align-items: center; justify-content: center; cursor: pointer; }
.sq.light { background: #f0d9b5; } .sq.dark { background: #b58863; }
.sq.last { box-shadow: inset 0 0 0 100vmax rgba(205, 210, 60, .35); }
.sq.selected { box-shadow: inset 0 0 0 3px #4caf50; }
.sq.target::after { content: ''; width: 26%; height: 26%; border-radius: 50%; background: rgba(30, 30, 30, .35); position: absolute; }
.piece { font-size: clamp(28px, 5.5vw, 54px); line-height: 1; user-select: none; }
.piece.white { color: #fff; text-shadow: 0 0 2px #000, 0 1px 2px #0008; }
.piece.black { color: #1a1a1a; text-shadow: 0 0 2px #fff5; }
#board.ghost { filter: sepia(.45) opacity(.85); }
#preview-banner { background: #5e35b1; padding: 8px 12px; border-radius: 6px 6px 0 0; margin-bottom: 4px; font-size: 13px; display: flex; gap: 8px; align-items: center; }
#eval-line { margin-top: 8px; font-size: 13px; color: #bbb; min-height: 18px; }
#sidebar { flex: 1; display: flex; flex-direction: column; gap: 16px; max-width: 420px; }
#candidate-cards { display: flex; flex-direction: column; gap: 8px; }
.cand-card { background: #312e2b; border: 1px solid #4a4642; border-left: 4px solid var(--c, #888); border-radius: 6px; padding: 8px 10px; cursor: pointer; }
.cand-card:hover { background: #3a3733; }
.cand-card .head { display: flex; justify-content: space-between; font-weight: 700; }
.cand-card .idea { font-size: 12.5px; color: #bbb; margin-top: 3px; font-style: italic; }
.cand-card .score { color: #8bc34a; }
#stream-wrap { display: flex; flex-direction: column; min-height: 0; flex: 1; }
#stream { overflow-y: auto; display: flex; flex-direction: column; gap: 8px; max-height: 46vh; }
.msg { background: #312e2b; border-radius: 8px; padding: 8px 10px; font-size: 13.5px; line-height: 1.45; }
.msg .who { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: #8e7cc3; display: block; margin-bottom: 2px; }
.msg.system .who { color: #888; }
.msg.warn { border-left: 3px solid #e53935; }
```

- [ ] **Step 4: Visual check** — `npm start`, open `http://localhost:3000` in Chrome, confirm an 8×8 board renders from a hardcoded start-FEN call (temporary inline render in app.js Task 4 covers this; for now a quick console check is fine).

- [ ] **Step 5: Commit** — `git add -A && git commit -m "feat: board renderer, layout A shell, styles"`

---

### Task 4: Game orchestration (app.js)

**Files:**
- Create: `public/js/app.js`

This is the largest unit: game state, event publishing, mentor polling with engine fallback, candidate cards, ghost previews, mistake detection, controls.

- [ ] **Step 1: Write app.js**

```js
import { Chess } from '/vendor/chessjs/chess.js';
import { Engine } from '/js/engine.js';
import { Board } from '/js/board.js';

const COLORS = ['#2e7d32', '#1565c0', '#8e24aa'];
const MENTOR_REPLY_TIMEOUT_MS = 20000;
const MENTOR_ONLINE_WINDOW_MS = 3 * 60 * 1000;
const MISTAKE_THRESHOLD_CP = 150;

const $ = id => document.getElementById(id);
const chess = new Chess();
const engine = new Engine();
const board = new Board($('board'), $('arrows'), { onSquareClick });

let gameId = null;
let mentorSince = 0;          // mentor.jsonl cursor
let lastMentorTs = 0;
let userCandidates = [];      // [{san, uci, scoreCp, mate, pvSan}]
let prevBestCp = null;        // best eval (user perspective) before user's move
let pendingReply = null;      // {forSeq, timer, analysis}
let ghost = null;             // {fens:[], sans:[], idx, label}
let resolvedSeqs = new Set(); // event seqs whose reply move was already applied

// ---------- helpers ----------
async function post(type, payload) {
  const r = await fetch('/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, gameId, ...payload }) });
  return (await r.json()).seq;
}

function scoreText(c) { return c.mate != null ? 'M' + Math.abs(c.mate) : (c.scoreCp >= 0 ? '+' : '') + (c.scoreCp / 100).toFixed(1); }
function cpFor(c) { return c.mate != null ? Math.sign(c.mate) * 10000 : (c.scoreCp ?? 0); }

function pvToSan(fen, pvUci, plies = 6) {
  const c = new Chess(fen);
  const sans = [];
  for (const uci of pvUci.slice(0, plies)) {
    const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
    if (!m) break;
    sans.push(m.san);
  }
  return sans;
}

function addMsg(who, text, cls = '') {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = `<span class="who">${who}</span>`;
  d.appendChild(document.createTextNode(text));
  $('stream').appendChild(d);
  $('stream').scrollTop = $('stream').scrollHeight;
  return d;
}

function refresh() {
  board.render(ghost ? ghost.fens[ghost.idx] : chess.fen());
  $('preview-banner').hidden = !ghost;
  if (ghost) $('preview-label').textContent = `${ghost.label} — move ${ghost.idx}/${ghost.fens.length - 1}`;
}

// ---------- candidates for the user ----------
async function computeUserCandidates() {
  $('candidate-cards').innerHTML = '<div class="msg system">engine thinking…</div>';
  const fen = chess.fen();
  const analysis = await engine.analyze(fen);
  if (fen !== chess.fen()) return; // stale
  userCandidates = analysis.map(c => {
    const sans = pvToSan(fen, c.pv);
    return { san: sans[0], uci: c.pv[0], scoreCp: c.scoreCp, mate: c.mate, pvSan: sans };
  }).filter(c => c.san);
  prevBestCp = userCandidates.length ? cpFor(userCandidates[0]) : null;
  renderCandidates();
  await post('candidates', { fen, candidates: userCandidates.map(({ san, scoreCp, mate, pvSan }) => ({ san, scoreCp, mate, pvSan })) });
}

function renderCandidates() {
  const wrap = $('candidate-cards');
  wrap.innerHTML = '';
  board.drawArrows(userCandidates.map((c, i) => ({ from: c.uci.slice(0, 2), to: c.uci.slice(2, 4), color: COLORS[i] })));
  userCandidates.forEach((c, i) => {
    const d = document.createElement('div');
    d.className = 'cand-card';
    d.style.setProperty('--c', COLORS[i]);
    d.innerHTML = `<div class="head"><span>${c.san}</span><span class="score">${scoreText(c)}</span></div>
      <div class="idea">${c.idea || 'click to preview this line…'}</div>
      <div style="margin-top:6px;display:flex;gap:6px">
        <button data-act="preview">Preview</button><button data-act="play">Play this</button>
      </div>`;
    d.querySelector('[data-act=preview]').onclick = e => { e.stopPropagation(); startGhost(c, i); };
    d.querySelector('[data-act=play]').onclick = e => { e.stopPropagation(); exitGhost(); playUserMove(c.san); };
    wrap.appendChild(d);
  });
}

// ---------- ghost preview ----------
function startGhost(cand, i) {
  const c = new Chess(chess.fen());
  const fens = [chess.fen()];
  for (const san of cand.pvSan) { c.move(san); fens.push(c.fen()); }
  ghost = { fens, sans: cand.pvSan, idx: 1, label: `if ${cand.san}` };
  board.ghost = true; board.clearArrows();
  refresh();
}
function exitGhost() {
  if (!ghost) return;
  ghost = null; board.ghost = false;
  refresh(); renderCandidates();
}
$('preview-prev').onclick = () => { if (ghost && ghost.idx > 0) { ghost.idx--; refresh(); } };
$('preview-next').onclick = () => { if (ghost && ghost.idx < ghost.fens.length - 1) { ghost.idx++; refresh(); } };
$('preview-close').onclick = exitGhost;

// ---------- user move ----------
function onSquareClick(square) {
  if (ghost) { exitGhost(); return; }
  if (chess.turn() !== 'w' || pendingReply) return;
  const piece = chess.get(square);
  if (board.selected && board.legalTargets.includes(square)) {
    const from = board.selected;
    board.selected = null; board.legalTargets = [];
    const m = chess.move({ from, to: square, promotion: 'q' });
    if (m) { chess.undo(); playUserMove(m.san); }
    return;
  }
  if (piece && piece.color === 'w') {
    board.selected = square;
    board.legalTargets = chess.moves({ square, verbose: true }).map(m => m.to);
  } else { board.selected = null; board.legalTargets = []; }
  refresh();
}

async function playUserMove(san) {
  const m = chess.move(san);
  if (!m) return;
  board.lastMove = m; board.selected = null; board.legalTargets = []; board.clearArrows();
  $('candidate-cards').innerHTML = '';
  refresh();
  addMsg('You', san, 'system');
  if (checkGameOver()) return;

  const fen = chess.fen();
  const analysis = await engine.analyze(fen); // opponent to move
  const afterUserCp = analysis.length ? -cpFor(analysis[0]) : null;
  let blunder = null;
  if (prevBestCp != null && afterUserCp != null && prevBestCp - afterUserCp >= MISTAKE_THRESHOLD_CP) {
    blunder = { dropCp: prevBestCp - afterUserCp };
    const w = addMsg('Coach check', `That may have cost about ${(blunder.dropCp / 100).toFixed(1)} pawns. `, 'warn');
    const b = document.createElement('button'); b.textContent = 'Take back';
    b.onclick = takeback; w.appendChild(b);
  }
  const candidates = analysis.map(c => ({ san: pvToSan(fen, c.pv, 1)[0], scoreCp: c.scoreCp, mate: c.mate, pvSan: pvToSan(fen, c.pv) }));
  const seq = await post('move', { player: 'user', san, fen, blunder, candidates });

  $('eval-line').textContent = 'mentor thinking…';
  pendingReply = { forSeq: seq, analysis, timer: setTimeout(() => engineFallbackReply(seq), MENTOR_REPLY_TIMEOUT_MS) };
}

function engineFallbackReply(forSeq) {
  if (!pendingReply || pendingReply.forSeq !== forSeq) return;
  const a = pendingReply.analysis;
  const pick = a[Math.min(1, a.length - 1)]; // second-best: teaching strength
  const san = pvToSan(chess.fen(), pick.pv, 1)[0];
  applyReply(forSeq, san, null, 'engine');
}

async function applyReply(forSeq, san, reasoning, source) {
  if (resolvedSeqs.has(forSeq)) { if (reasoning) addMsg('Claude', reasoning); return; }
  if (pendingReply && pendingReply.forSeq === forSeq) { clearTimeout(pendingReply.timer); pendingReply = null; }
  const m = chess.move(san);
  if (!m) { addMsg('System', `mentor reply ${san} was not legal here — asking engine`, 'system warn'); engineFallbackReply(forSeq); return; }
  resolvedSeqs.add(forSeq);
  board.lastMove = m;
  $('eval-line').textContent = '';
  refresh();
  addMsg(source === 'mentor' ? 'Claude' : 'Engine (mentor away)', `${san}${reasoning ? ' — ' + reasoning : ''}`);
  await post('move', { player: 'claude', source, san, fen: chess.fen() });
  if (checkGameOver()) return;
  computeUserCandidates();
}

// ---------- mentor polling ----------
async function pollMentor() {
  try {
    const msgs = await (await fetch('/mentor?since=' + mentorSince)).json();
    for (const m of msgs) {
      mentorSince = Math.max(mentorSince, m.seq);
      lastMentorTs = Date.now();
      if (m.gameId && gameId && m.gameId !== gameId) continue;
      if (m.type === 'reply') applyReply(m.forSeq, m.move, m.reasoning, 'mentor');
      else if (m.type === 'coach') addMsg('Claude', m.text);
      else if (m.type === 'ideas') {
        for (const idea of m.ideas || []) {
          const c = userCandidates.find(c => c.san === idea.san);
          if (c) c.idea = idea.idea;
        }
        if (!ghost) renderCandidates();
      }
    }
  } catch { /* server briefly away — keep polling */ }
  $('mentor-status').classList.toggle('online', Date.now() - lastMentorTs < MENTOR_ONLINE_WINDOW_MS);
  setTimeout(pollMentor, 1000);
}

// ---------- controls ----------
function checkGameOver() {
  if (!chess.isGameOver()) return false;
  const why = chess.isCheckmate() ? (chess.turn() === 'w' ? 'Checkmate — Claude wins.' : 'Checkmate — you win!') : 'Draw.';
  addMsg('System', why + ' Press New game to play again.', 'system');
  return true;
}

async function takeback() {
  if (pendingReply) return;
  if (chess.history().length < 2 || chess.turn() !== 'w') return;
  chess.undo(); chess.undo();
  board.lastMove = null;
  exitGhost(); refresh();
  addMsg('System', 'Took back your last move.', 'system');
  await post('takeback', { fen: chess.fen() });
  computeUserCandidates();
}

$('btn-new').onclick = async () => {
  chess.reset(); board.lastMove = null; resolvedSeqs.clear();
  if (pendingReply) { clearTimeout(pendingReply.timer); pendingReply = null; }
  gameId = crypto.randomUUID().slice(0, 8);
  exitGhost(); $('stream').innerHTML = ''; refresh();
  addMsg('System', `New game ${gameId}. You are White — pick one of the options, or play your own move.`, 'system');
  await post('newgame', { fen: chess.fen() });
  computeUserCandidates();
};
$('btn-takeback').onclick = takeback;
$('btn-flip').onclick = () => { board.flipped = !board.flipped; refresh(); if (!ghost) renderCandidates(); };

// ---------- boot ----------
(async function boot() {
  refresh();
  addMsg('System', 'Loading engine…', 'system');
  await engine.init();
  addMsg('System', 'Engine ready.', 'system');
  pollMentor();
  $('btn-new').click();
})();
```

- [ ] **Step 2: Manual verification** — `npm start`, open Chrome at `localhost:3000`: board renders, 3 candidate arrows + cards appear, clicking a piece highlights targets, playing a move triggers "mentor thinking…", and after 20s the engine fallback replies. `game/events.jsonl` accumulates events.

- [ ] **Step 3: Commit** — `git add -A && git commit -m "feat: full game loop with mentor bus, fallback, previews, takeback"`

---

### Task 5: Mentor protocol doc + mentor-say script

**Files:**
- Create: `MENTOR.md`, `scripts/mentor-say.mjs`

- [ ] **Step 1: Write mentor-say.mjs**

```js
// usage: node scripts/mentor-say.mjs '<json without seq>'   (appends with next seq)
import fs from 'node:fs';
import path from 'node:path';

const GAME_DIR = process.env.GAME_DIR || path.resolve('game');
const MENTOR = path.join(GAME_DIR, 'mentor.jsonl');
fs.mkdirSync(GAME_DIR, { recursive: true });

const msg = JSON.parse(process.argv[2]);
const lines = fs.existsSync(MENTOR) ? fs.readFileSync(MENTOR, 'utf8').split('\n').filter(Boolean) : [];
const seq = lines.length ? JSON.parse(lines[lines.length - 1]).seq + 1 : 1;
fs.appendFileSync(MENTOR, JSON.stringify({ ...msg, seq, ts: Date.now() }) + '\n');
console.log('mentor seq', seq);
```

- [ ] **Step 2: Write MENTOR.md** — the operating manual for the Claude Code session acting as mentor:

```markdown
# Mentor protocol (for the Claude Code session)

Watch `game/events.jsonl` for new events (poll: read file, track last seen seq).
Reply by running: `node scripts/mentor-say.mjs '<json>'`

## Events you receive
- `{type:"newgame", gameId, fen, seq}` — greet the player, set the tone.
- `{type:"move", player:"user", san, fen, blunder, candidates, seq}` — the user moved.
  `candidates` = Stockfish MultiPV-3 for the position AFTER their move (you to move):
  `[{san, scoreCp, mate, pvSan:[...]}]`, scores from YOUR side's perspective.
  `blunder` = `{dropCp}` if their move lost ≥1.5 pawns, else null.
- `{type:"candidates", gameId, fen, candidates, seq}` — it is the user's turn;
  these are THEIR top-3 options. Send `ideas` annotating them.
- `{type:"takeback", fen, seq}` — user took back; be encouraging.

## Messages you send
- Reply move (answer to a user `move` event — choose from its `candidates`,
  usually 2nd/3rd line for teaching strength, best line if punishing a blunder):
  `{"type":"reply","gameId":"...","forSeq":<move event seq>,"move":"<san>","reasoning":"<1-3 sentences, teacher voice>"}`
- Candidate annotations (answer to a `candidates` event):
  `{"type":"ideas","gameId":"...","forSeq":<seq>,"ideas":[{"san":"Nf3","idea":"<one line>"},...]}`
- Free coaching anytime: `{"type":"coach","gameId":"...","text":"..."}`

## Rules
- NEVER calculate lines yourself — only choose among and explain Stockfish's candidates.
- Teacher voice: reveal thinking ("I noticed your bishop was loose after the trade…"),
  no engine-speak, no centipawn jargon in prose. 1–3 sentences per message.
- If `blunder` is set, explain WHAT the move allowed (use the pvSan), then be kind.
- The frontend auto-plays an engine move if you don't reply within 20s — replying
  late is fine, your reasoning still gets shown.
```

- [ ] **Step 3: Test the script** — `node scripts/mentor-say.mjs '{"type":"coach","text":"hello from mentor"}'` → `mentor seq 1`; with the app open, the message appears in the sidebar and the status dot turns green.

- [ ] **Step 4: Commit** — `git add -A && git commit -m "feat: mentor protocol doc and mentor-say script"`

---

### Task 6: Smoke test (scripted game through the bus)

**Files:**
- Create: `scripts/smoke.mjs`

- [ ] **Step 1: Write smoke.mjs** (assumes server running on :3000):

```js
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
```

- [ ] **Step 2: Run it** — with server running: `node scripts/smoke.mjs` → `SMOKE PASS`.
- [ ] **Step 3: Commit** — `git add -A && git commit -m "test: bus smoke script"`

---

### Task 7: Playability testing via Chrome DevTools (repeated)

No new files. Use the chrome-devtools MCP tools (`new_page`, `take_snapshot`, `click`, `evaluate_script`, `list_console_messages`, `take_screenshot`).

- [ ] **Step 1: Start server** (`npm start`, background) and open `http://localhost:3000` via DevTools `new_page`.
- [ ] **Step 2: Game 1 — engine fallback path.** Without acting as mentor, play 6+ user moves by clicking squares (or `evaluate_script` calling exposed handlers). Verify per move: candidates render with scores and arrows; "mentor thinking…" appears; fallback reply arrives ≤20s; no console errors; events accumulate in `game/events.jsonl`.
- [ ] **Step 3: Game 2 — mentor live.** New game. After each user move, read `game/events.jsonl` (I am the mentor), reply via `scripts/mentor-say.mjs` with `reply` + `ideas` per MENTOR.md. Verify: my move is played (not fallback), reasoning shows in stream, candidate cards gain idea lines, status dot green.
- [ ] **Step 4: Edge paths.** Test: ghost preview (open, step ◀▶, close, then move); takeback after an intentional blunder (warning card with Take back button appears); flip board; New game mid-game resets cleanly; refresh mid-game (known v1 limitation: board resets to new game — acceptable, note it).
- [ ] **Step 5: Game 3 — full game to completion** (or resign-by-newgame after 15+ moves) mixing card-clicks and manual moves. Confirm checkmate/draw detection message if reached.
- [ ] **Step 6: Fix → retest loop.** Any defect: fix, commit, re-run the affected game scenario. Repeat until two consecutive clean games.
- [ ] **Step 7: Final commit** — `git add -A && git commit -m "test: playability verified via Chrome DevTools"`

---

## Self-review notes

- Spec coverage: candidates+scores (T4), ghost previews (T4), mentor reasoning/coaching (T5), mistake+takeback (T4), status dot+degradation (T4), bus (T1), Stockfish division of labor (T2/T5 rules), smoke test (T6), acceptance play (T7). Game review/profile correctly absent (out of scope).
- Known deviations from spec, accepted: no Vite/TS (YAGNI); polling instead of WebSocket (spec already said polling); refresh-resume deferred (spec said resume — downgraded to v1 limitation, noted in T7; revisit if it hurts).
- Promotion is auto-queen in v1 (documented here; UI for underpromotion is out of scope).
```
