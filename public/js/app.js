import { Chess } from '/vendor/chessjs/chess.js';
import { Engine } from '/js/engine.js';
import { Board } from '/js/board.js';

const COLORS = ['#2e7d32', '#1565c0', '#8e24aa'];
const MENTOR_REPLY_TIMEOUT_ONLINE_MS = 60000; // mentor seen recently: give it time to think
const MENTOR_REPLY_TIMEOUT_AWAY_MS = 8000;    // mentor away: don't make the player wait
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
    try {
      const m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
      if (!m) break;
      sans.push(m.san);
    } catch { break; }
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
      <div class="idea">${c.idea || 'click Preview to see this line…'}</div>
      <div style="margin-top:6px;display:flex;gap:6px">
        <button data-act="preview">Preview</button><button data-act="play">Play this</button>
      </div>`;
    d.querySelector('[data-act=preview]').onclick = e => { e.stopPropagation(); startGhost(c, i); };
    d.querySelector('[data-act=play]').onclick = e => { e.stopPropagation(); exitGhost(); playUserMove(c.san); };
    wrap.appendChild(d);
  });
}

// ---------- ghost preview ----------
function startGhost(cand) {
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
    let m = null;
    try { m = chess.move({ from, to: square, promotion: 'q' }); } catch { m = null; }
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
  let m = null;
  try { m = chess.move(san); } catch { m = null; }
  if (!m) return;
  board.lastMove = m; board.selected = null; board.legalTargets = []; board.clearArrows();
  $('candidate-cards').innerHTML = '';
  refresh();
  addMsg('You', san, 'system');
  if (checkGameOver()) {
    await post('move', { player: 'user', san, fen: chess.fen(), gameOver: true, candidates: [] });
    return;
  }

  const fen = chess.fen();
  const analysis = await engine.analyze(fen); // opponent to move
  const afterUserCp = analysis.length ? -cpFor(analysis[0]) : null;
  let blunder = null;
  if (prevBestCp != null && afterUserCp != null && prevBestCp - afterUserCp >= MISTAKE_THRESHOLD_CP) {
    blunder = { dropCp: prevBestCp - afterUserCp };
    const w = addMsg('Coach check', `That may have cost about ${(blunder.dropCp / 100).toFixed(1)} pawns. `, 'warn');
    const b = document.createElement('button'); b.textContent = 'Take back';
    b.onclick = async () => {
      // pre-reply takeback: only the user's move is on the board so far
      if (chess.turn() !== 'b' || pendingReply == null) return takeback();
      resolvedSeqs.add(pendingReply.forSeq); // ignore a late mentor reply to this move
      cancelPending();
      chess.undo();
      board.lastMove = null;
      refresh();
      addMsg('System', 'Took back your last move.', 'system');
      await post('takeback', { fen: chess.fen() });
      computeUserCandidates();
    };
    w.appendChild(b);
  }
  const candidates = analysis.map(c => ({ san: pvToSan(fen, c.pv, 1)[0], scoreCp: c.scoreCp, mate: c.mate, pvSan: pvToSan(fen, c.pv) }));
  const seq = await post('move', { player: 'user', san, fen, blunder, candidates });

  const mentorOnline = Date.now() - lastMentorTs < MENTOR_ONLINE_WINDOW_MS;
  const timeout = mentorOnline ? MENTOR_REPLY_TIMEOUT_ONLINE_MS : MENTOR_REPLY_TIMEOUT_AWAY_MS;
  $('eval-line').textContent = 'mentor thinking…';
  pendingReply = { forSeq: seq, analysis, timer: setTimeout(() => engineFallbackReply(seq), timeout) };
}

function cancelPending() {
  if (pendingReply) { clearTimeout(pendingReply.timer); pendingReply = null; }
  $('eval-line').textContent = '';
}

function engineFallbackReply(forSeq) {
  if (!pendingReply || pendingReply.forSeq !== forSeq) return;
  const a = pendingReply.analysis;
  const pick = a[Math.min(1, a.length - 1)]; // second-best: teaching strength
  const san = pvToSan(chess.fen(), pick.pv, 1)[0];
  applyReply(forSeq, san, null, 'engine');
}

async function applyReply(forSeq, san, reasoning, source) {
  if (resolvedSeqs.has(forSeq) || chess.turn() !== 'b') { if (reasoning) addMsg('Claude', reasoning); return; }
  let m = null;
  try { m = san ? chess.move(san) : null; } catch { m = null; }
  if (!m) {
    if (source === 'mentor') { addMsg('System', `mentor reply ${san} was not legal here — asking engine`, 'system warn'); engineFallbackReply(pendingReply ? pendingReply.forSeq : forSeq); }
    return;
  }
  // the reply answers whatever turn was pending, even if forSeq was off
  if (pendingReply) { resolvedSeqs.add(pendingReply.forSeq); clearTimeout(pendingReply.timer); pendingReply = null; }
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
  cancelPending();
  gameId = crypto.randomUUID().slice(0, 8);
  userCandidates = []; $('candidate-cards').innerHTML = ''; board.clearArrows();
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
