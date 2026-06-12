import { Chess } from '/vendor/chessjs/chess.js';
import { Engine } from '/js/engine.js';
import { Board } from '/js/board.js';

const COLORS = ['#2e7d32', '#1565c0', '#8e24aa'];
const USER_TRACE = 'rgba(205, 210, 60, .9)';
const CLAUDE_TRACE = 'rgba(179, 136, 255, .9)';
const REPLY_BEAT_MS = 1100;       // small "thinking" beat before the engine reply lands
const REPLY_BEAT_OFF_MS = 400;    // mentorship off: near-instant
const NOTE_WINDOW_MS = 75000;     // how long we show "writing a note…" before giving up quietly
const MENTOR_ONLINE_WINDOW_MS = 10 * 60 * 1000;
const MISTAKE_THRESHOLD_CP = 150;
const GHOST_STEP_MS = 1000;

const $ = id => document.getElementById(id);
const chess = new Chess();
const engine = new Engine();
const board = new Board($('board'), $('arrows'), { onSquareClick });

let gameId = null;
let mentorSince = 0;          // mentor.jsonl cursor
let lastMentorTs = 0;
let userCandidates = [];      // [{san, uci, scoreCp, mate, pvSan}]
let prevBestCp = null;        // best eval (user perspective) before user's move
let pendingReply = null;      // {forSeq, timer, analysis} — brief beat before the engine reply
const noteWaits = { claude: null, user: null }; // {el, timer} — a move awaits its narration
let ghost = null;             // {fens:[], moves:[], idx, customCaption?}
let ghostTimer = null;
let resolvedSeqs = new Set(); // event seqs whose reply move was already applied
let streak = 0;               // consecutive solid moves (within 50cp of best)
let coached = true;           // false = suggestions collapsed (guess-first mode)
let revealedThisTurn = false; // player clicked "show suggestions" this turn
let quiz = null;              // {answerSquares, explain, hint, tries}
let mentorshipOn = localStorage.getItem('lc_mentorship') !== 'off';
let suggestionsOn = localStorage.getItem('lc_suggestions') !== 'off';
let level = localStorage.getItem('lc_level') || 'friendly'; // friendly | balanced | strong
const GOOD_MOVE_CP = 50;
const SOFT_MISTAKE_CP = 70;
const STREAK_TO_FADE = 3;

// ---------- helpers ----------
async function post(type, payload) {
  const r = await fetch('/events', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type, gameId, ...payload }) });
  return (await r.json()).seq;
}

function scoreText(c) { return c.mate != null ? 'M' + Math.abs(c.mate) : (c.scoreCp >= 0 ? '+' : '') + (c.scoreCp / 100).toFixed(1); }
function cpFor(c) { return c.mate != null ? Math.sign(c.mate) * 10000 : (c.scoreCp ?? 0); }

const PIECE_NAMES = { N: 'Knight', B: 'Bishop', R: 'Rook', Q: 'Queen', K: 'King' };
const PIECE_GLYPHS = { Knight: '♘', Bishop: '♗', Rook: '♖', Queen: '♕', King: '♔', Pawn: '♙' };

/** "Nf3" → {glyph:'♘', text:'Knight to f3'} — plain words for new players. */
function humanSan(san) {
  if (san.startsWith('O-O-O')) return { glyph: '♔', text: 'Castle queenside' };
  if (san.startsWith('O-O')) return { glyph: '♔', text: 'Castle kingside' };
  const name = PIECE_NAMES[san[0]] || 'Pawn';
  const squares = san.match(/[a-h][1-8]/g);
  const dest = squares ? squares[squares.length - 1] : '';
  return { glyph: PIECE_GLYPHS[name], text: `${name} ${san.includes('x') ? 'takes on' : 'to'} ${dest}` };
}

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

/** where: 'stream' (right: mentorship) or 'log' (left: the game story). */
function addMsg(who, text, cls = '', where = 'stream') {
  const d = document.createElement('div');
  d.className = 'msg ' + cls;
  d.innerHTML = `<span class="who">${who}</span>`;
  d.appendChild(document.createTextNode(text));
  $(where).appendChild(d);
  $(where).scrollTop = $(where).scrollHeight;
  return d;
}

/** A move is on the board; its narration arrives out-of-band. Show a pulsing indicator
 *  in the right panel for YOUR moves ('user') and in the left for Claude's ('claude'). */
function startNoteWait(kind) {
  clearNoteWait(kind);
  if (!mentorshipOn) return;
  const where = kind === 'claude' ? 'log' : 'stream';
  const el = addMsg('Claude', '', 'thinking', where);
  el.insertAdjacentHTML('beforeend',
    (kind === 'claude' ? 'is explaining this move' : 'is writing a note about your move') +
    `<span class="dots"><span>.</span><span>.</span><span>.</span></span>`);
  noteWaits[kind] = { el, timer: setTimeout(() => clearNoteWait(kind), NOTE_WINDOW_MS) };
  setMentorStatus();
}
function clearNoteWait(kind) {
  for (const k of kind ? [kind] : ['claude', 'user']) {
    const w = noteWaits[k];
    if (w) { clearTimeout(w.timer); w.el.remove(); noteWaits[k] = null; }
  }
  setMentorStatus();
}

// ---------- learned-today tray ----------
function getConcepts() { try { return JSON.parse(sessionStorage.getItem('concepts') || '[]'); } catch { return []; } }
function addConcept(name, text) {
  const all = getConcepts();
  if (!all.some(c => c.name === name)) { all.push({ name, text }); sessionStorage.setItem('concepts', JSON.stringify(all)); }
  renderTray();
}
function renderTray() {
  const all = getConcepts();
  $('tray-count').textContent = all.length;
  $('tray').style.display = all.length ? '' : 'none';
  $('tray-list').innerHTML = all.map(c => `<li><b>${c.name}</b> — ${c.text}</li>`).join('');
}

// ---------- quiz (answer by clicking the board) ----------
function pulseSquare(sq, cls) {
  const el = board.squareEl(sq);
  if (!el) return;
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), 1100);
}
function handleQuizClick(square) {
  if (quiz.answerSquares.includes(square)) {
    pulseSquare(square, 'pulse-good');
    addMsg('Claude', `✓ Exactly — ${square}. ${quiz.explain}`);
    quiz = null;
    $('eval-line').textContent = '';
  } else {
    quiz.tries++;
    pulseSquare(square, 'pulse-bad');
    if (quiz.tries >= 2) {
      quiz.answerSquares.forEach(s => pulseSquare(s, 'pulse-good'));
      addMsg('Claude', `It was ${quiz.answerSquares.join(' and ')}. ${quiz.explain}`);
      quiz = null;
      $('eval-line').textContent = '';
    } else {
      addMsg('Claude', quiz.hint || 'Not that one — look again.');
    }
  }
}

function showStoryPanel(on) {
  $('story').hidden = !on;
  $('candidate-cards').style.display = on ? 'none' : '';
  $('candidates-title').innerHTML = (on ? 'Watching the future' : 'Your options') + ' <span class="caret">▾</span>';
  if (on) $('candidates').classList.remove('collapsed'); // previews need the panel open
}

function refresh() {
  board.render(ghost ? ghost.fens[ghost.idx] : chess.fen());
  showStoryPanel(!!ghost);
  applyThreatMarkers();
}

/** Red ring on any of the player's pieces that is attacked and undefended. */
function applyThreatMarkers() {
  if (ghost || chess.turn() !== 'w') return;
  for (const row of chess.board()) for (const p of row) {
    if (!p || p.color !== 'w' || p.type === 'k') continue;
    if (chess.isAttacked(p.square, 'b') && !chess.isAttacked(p.square, 'w')) {
      const el = board.squareEl(p.square);
      if (el) el.classList.add('danger');
    }
  }
}

function setMentorStatus() {
  const online = Date.now() - lastMentorTs < MENTOR_ONLINE_WINDOW_MS;
  $('mentor-status').classList.toggle('online', online || !mentorshipOn);
  $('mentor-status-text').textContent = !mentorshipOn
    ? 'Mentorship off — engine only'
    : pendingReply ? 'Claude is replying…'
    : (noteWaits.claude || noteWaits.user) ? 'Claude is writing…'
    : online ? 'Claude is at the board'
    : 'Claude is quiet — moves still play instantly';
}

// ---------- candidates for the user ----------
const PIECE_WORD = { p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' };

/** Guess WHY this move, in a learner's words, from the move itself + the position before it. */
function goalOf(m, before) {
  if (!m) return '';
  if (m.san.startsWith('O-O')) return 'tuck your king away safely and connect your rooks';
  if (m.captured) return `win my ${PIECE_WORD[m.captured]} on ${m.to}`;
  if (before.isAttacked(m.from, 'b') && !before.isAttacked(m.from, 'w'))
    return `rescue your ${PIECE_WORD[m.piece]} — it was under attack with no defender`;
  if (m.san.includes('+')) return 'put my king in check and force me to react';
  if ((m.piece === 'n' || m.piece === 'b') && m.from[1] === '1') return 'develop a piece off the back rank toward the action';
  if (m.piece === 'p' && ['d4', 'e4', 'c4', 'd5', 'e5', 'f4'].includes(m.to)) return 'claim space in the centre — the squares every piece fights over';
  if (m.piece === 'q') return 'bring your queen into the game';
  if (m.piece === 'r') return 'put your rook on a more useful file';
  if (m.piece === 'k') return 'step your king somewhere safer';
  return 'improve your position quietly';
}

/** Narrate the engine line as a consequence story: do this → I answer that → here's where you land. */
function storyOf(moves, cand) {
  if (!moves.length) return '';
  const bits = [];
  const cap = m => m.captured ? `, ${m.color === 'w' ? 'capturing my' : 'taking your'} ${PIECE_WORD[m.captured]}` : '';
  bits.push(`You'd play ${humanSan(moves[0].san).text}${cap(moves[0])}.`);
  if (moves[1]) bits.push(`My best answer is ${humanSan(moves[1].san).text}${cap(moves[1])}.`);
  if (moves[2]) bits.push(`Then you'd follow with ${humanSan(moves[2].san).text}${cap(moves[2])}.`);
  const cp = cpFor(cand);
  let verdict;
  if (cand.mate != null) verdict = cand.mate > 0 ? `This forces checkmate in ${cand.mate}!` : `Careful — this walks into a forced mate.`;
  else if (cp > 120) verdict = 'After all that, you come out clearly ahead.';
  else if (cp > 40) verdict = 'That exchange leaves you a little better off.';
  else if (cp > -40) verdict = 'The game stays roughly balanced — a safe, solid choice.';
  else if (cp > -120) verdict = 'Careful: this line leaves me slightly better.';
  else verdict = 'This one hands me a real advantage.';
  return bits.join(' ') + ' ' + verdict;
}

/** Fill each candidate with a local goal + consequence story (instant; mentor may enrich later). */
function annotateCandidates(fen) {
  const before = new Chess(fen);
  for (const c of userCandidates) {
    const sim = new Chess(fen);
    const moves = [];
    for (const san of c.pvSan) {
      try { const m = sim.move(san); if (!m) break; moves.push(m); } catch { break; }
    }
    c.goal = goalOf(moves[0], before);
    c.story = storyOf(moves, c);
  }
}

async function computeUserCandidates() {
  revealedThisTurn = false;
  $('candidate-cards').innerHTML = '<div class="msg system">reading the position…</div>';
  const fen = chess.fen();
  const analysis = await engine.analyze(fen);
  if (fen !== chess.fen()) return; // stale
  userCandidates = analysis.map(c => {
    const sans = pvToSan(fen, c.pv);
    return { san: sans[0], uci: c.pv[0], scoreCp: c.scoreCp, mate: c.mate, pvSan: sans };
  }).filter(c => c.san);
  annotateCandidates(fen);
  prevBestCp = userCandidates.length ? cpFor(userCandidates[0]) : null;
  renderCandidates();
  await post('candidates', { fen, candidates: userCandidates.map(({ san, scoreCp, mate, pvSan }) => ({ san, scoreCp, mate, pvSan })) });
}

async function askSuggestion() {
  addMsg('You', 'What would you play here — and what comes after?', 'you');
  await post('suggest', {
    fen: chess.fen(),
    candidates: userCandidates.map(({ san, scoreCp, mate, pvSan }) => ({ san, scoreCp, mate, pvSan })),
  });
}

function renderCandidates() {
  const wrap = $('candidate-cards');
  wrap.innerHTML = '';
  if (!suggestionsOn) {
    board.clearArrows();
    const d = document.createElement('div');
    d.id = 'suggest-off';
    d.innerHTML = `<p>Suggestions are off — you're finding your own moves. Stuck?</p>`;
    const b = document.createElement('button');
    b.textContent = '💡 Ask Claude for a suggestion';
    b.onclick = askSuggestion;
    d.appendChild(b);
    wrap.appendChild(d);
    return;
  }
  if (!coached && !revealedThisTurn) {
    board.clearArrows();
    const d = document.createElement('div');
    d.id = 'guess-first';
    d.innerHTML = `<p>🔥 You're on a ${streak}-move streak — think it through yourself first.</p>`;
    const b = document.createElement('button');
    b.textContent = '🤔 Show suggestions anyway';
    b.onclick = () => { revealedThisTurn = true; renderCandidates(); };
    d.appendChild(b);
    wrap.appendChild(d);
    return;
  }
  board.drawArrows(userCandidates.map((c, i) => ({ from: c.uci.slice(0, 2), to: c.uci.slice(2, 4), color: COLORS[i] })));
  userCandidates.forEach((c, i) => {
    if (c.open === undefined) c.open = false; // tiles sit in a row — expand on tap
    const h = humanSan(c.san);
    const d = document.createElement('div');
    d.className = 'cand-card' + (c.open ? ' open' : '');
    d.style.setProperty('--c', COLORS[i]);
    d.innerHTML = `<button class="head" aria-expanded="${c.open}">
        <span class="chip"></span><span class="name">${h.glyph} ${h.text} <code>${c.san}</code></span>
        <span class="score" title="Engine's estimate in pawns — positive is good for you">${scoreText(c)}</span>
        <span class="caret">▾</span>
      </button>
      <div class="goal">${c.goal ? '🎯 ' + c.goal : ''}</div>
      <div class="body"><div class="body-inner">
        <p class="story">${c.story || ''}</p>
        ${c.idea ? `<p class="idea">💬 ${c.idea}</p>` : ''}
        <p class="line">The line: ${c.pvSan.slice(0, 6).join(' · ')}</p>
        <div class="card-actions">
          <button data-act="preview">▶ Watch it play out</button><button data-act="play">Play this</button>
        </div>
      </div></div>`;
    d.querySelector('.head').onclick = () => {
      c.open = !c.open;
      d.classList.toggle('open', c.open);
      d.querySelector('.head').setAttribute('aria-expanded', c.open);
    };
    d.querySelector('[data-act=preview]').onclick = e => { e.stopPropagation(); startGhost(c, i); };
    d.querySelector('[data-act=play]').onclick = e => { e.stopPropagation(); exitGhost(); playUserMove(c.san); };
    wrap.appendChild(d);
  });
}

// ---------- story preview: a narrated "what happens if…" walkthrough ----------
/** Replay a single review moment through the story player. */
function replayMoment(mo) {
  exitGhost();
  const c = new Chess(mo.fen);
  const fens = [mo.fen], moves = [];
  const sans = Array.isArray(mo.san) ? mo.san : [mo.san];
  for (const san of sans) {
    let m = null;
    try { m = c.move(san); } catch { break; }
    if (!m) break;
    fens.push(c.fen()); moves.push(m);
  }
  if (!moves.length) return;
  ghost = { fens, moves, idx: 0, customCaption: mo.caption };
  board.ghost = true;
  board.clearArrows();
  showStoryPanel(true);
  board.render(fens[0]);
  storyCaption();
  ghostTimer = setInterval(() => {
    if (!ghost || ghost.idx >= ghost.moves.length) { clearInterval(ghostTimer); ghostTimer = null; return; }
    ghostStep(1);
  }, GHOST_STEP_MS);
}

function storyCaption() {
  if (!ghost) return;
  const cap = $('story-caption');
  if (ghost.customCaption) {
    cap.classList.remove('swap'); void cap.offsetWidth;
    const m = ghost.idx > 0 ? ghost.moves[ghost.idx - 1] : null;
    const h = m ? humanSan(m.san) : null;
    cap.innerHTML = (m ? `${h.glyph} ${h.text} (${m.san}) — ` : '') + ghost.customCaption +
      `<span class="note">↺ replay or ✓ Got it to return to the live board.</span>`;
    cap.classList.add('swap');
    $('story-dots').innerHTML = ghost.moves.map((_, i) => `<i class="${i < ghost.idx ? 'on' : ''}"></i>`).join('');
    return;
  }
  let html;
  if (ghost.idx === 0) {
    const h = humanSan(ghost.moves[0].san);
    html = `What happens if you play ${h.glyph} ${h.text}? Watch —
      <span class="note">the board plays it out; nothing here touches your real game.</span>`;
  } else {
    const m = ghost.moves[ghost.idx - 1];
    const h = humanSan(m.san);
    const yours = m.color === 'w';
    const step = `${ghost.idx}. ${yours ? 'You’d play' : 'I’d answer with'} ${h.glyph} ${h.text} (${m.san})${m.san.includes('x') ? ' — a capture' : ''}.`;
    const last = ghost.idx === ghost.moves.length;
    html = step + (last
      ? `<span class="note">…and that’s the idea behind ${ghost.moves[0].san}. Look where the pieces ended up, then head back to your game.</span>`
      : '');
  }
  cap.classList.remove('swap'); void cap.offsetWidth; // restart the entrance animation
  cap.innerHTML = html;
  cap.classList.add('swap');
  $('story-dots').innerHTML = ghost.moves.map((_, i) => `<i class="${i < ghost.idx ? 'on' : ''}"></i>`).join('');
}

function startGhost(cand) {
  exitGhost();
  const c = new Chess(chess.fen());
  const fens = [chess.fen()], moves = [];
  for (const san of cand.pvSan) {
    let m = null;
    try { m = c.move(san); } catch { break; }
    if (!m) break;
    fens.push(c.fen()); moves.push(m);
  }
  if (!moves.length) return;
  ghost = { fens, moves, idx: 0 };
  board.ghost = true;
  board.clearArrows();
  showStoryPanel(true);
  board.render(fens[0]);
  storyCaption();
  ghostTimer = setInterval(() => {
    if (!ghost || ghost.idx >= ghost.moves.length) { clearInterval(ghostTimer); ghostTimer = null; return; }
    ghostStep(1);
  }, GHOST_STEP_MS);
}

function ghostStep(d) {
  if (!ghost) return;
  const next = Math.max(0, Math.min(ghost.fens.length - 1, ghost.idx + d));
  if (next === ghost.idx) return;
  if (d > 0) {
    const m = ghost.moves[next - 1];
    ghost.idx = next;
    board.playMove(ghost.fens[next], m, m.color === 'w' ? USER_TRACE : CLAUDE_TRACE);
  } else {
    ghost.idx = next;
    board.render(ghost.fens[next]);
    board.clearTrace();
  }
  storyCaption();
}

function pauseStory() { if (ghostTimer) { clearInterval(ghostTimer); ghostTimer = null; } }

function exitGhost() {
  pauseStory();
  if (!ghost) return;
  ghost = null; board.ghost = false;
  board.clearTrace();
  // restore the real last move's trace so the player keeps their bearings
  const hist = chess.history({ verbose: true });
  if (hist.length) {
    const m = hist[hist.length - 1];
    board.lastMove = m;
    board.setTrace([{ from: m.from, to: m.to, color: m.color === 'w' ? USER_TRACE : CLAUDE_TRACE }]);
  }
  refresh(); renderCandidates();
}
$('story-prev').onclick = () => { pauseStory(); ghostStep(-1); };
$('story-next').onclick = () => { pauseStory(); ghostStep(1); };
$('story-replay').onclick = () => {
  if (!ghost) return;
  const fen0 = ghost.fens[0];
  const cand = { pvSan: ghost.moves.map(m => m.san), san: ghost.moves[0].san };
  exitGhost();
  if (chess.fen() === fen0) startGhost(cand);
};
$('story-done').onclick = exitGhost;

// ---------- user move ----------
function onSquareClick(square) {
  if (ghost) { exitGhost(); return; }
  if (quiz) { handleQuizClick(square); return; }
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
  if (board.selected && (!piece || piece.color !== 'w')) {
    // clicked an unreachable square while a piece was selected — say so
    pulseSquare(square, 'pulse-bad');
    $('eval-line').textContent = `Your selected piece can't reach ${square} — the dotted squares show where it can go.`;
    setTimeout(() => { if ($('eval-line').textContent.includes("can't reach")) $('eval-line').textContent = ''; }, 3000);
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
  quiz = null; // moving on cancels any open quiz
  board.selected = null; board.legalTargets = [];
  board.clearArrows();
  board.playMove(chess.fen(), m, USER_TRACE);
  $('candidate-cards').innerHTML = '';
  const h = humanSan(san);
  const moveNo = Math.ceil(chess.history().length / 2);
  addMsg(`You · move ${moveNo}`, `${h.glyph} ${h.text} (${san})`, 'you', 'stream');
  if (checkGameOver()) {
    await post('move', { player: 'user', san, fen: chess.fen(), gameOver: true, candidates: [] });
    return;
  }

  const fen = chess.fen();
  const analysis = await engine.analyze(fen); // opponent to move
  const afterUserCp = analysis.length ? -cpFor(analysis[0]) : null;
  let blunder = null;
  const dropNow = (prevBestCp != null && afterUserCp != null) ? prevBestCp - afterUserCp : null;
  if (dropNow != null && dropNow >= SOFT_MISTAKE_CP && dropNow < MISTAKE_THRESHOLD_CP) {
    const w = addMsg('Coach check', `That gave back about ${(dropNow / 100).toFixed(1)} pawns — not fatal, but worth a second look. `, 'warn-soft');
    const b = document.createElement('button'); b.textContent = 'Take back';
    b.onclick = takeback;
    w.appendChild(b);
  }
  if (dropNow != null && dropNow >= MISTAKE_THRESHOLD_CP) {
    blunder = { dropCp: dropNow };
    const w = addMsg('Coach check', `That may have cost about ${(blunder.dropCp / 100).toFixed(1)} pawns. `, 'warn');
    const b = document.createElement('button'); b.textContent = 'Take back';
    b.onclick = takeback;
    w.appendChild(b);
  }
  // adaptive scaffolding: fade coaching on a streak of solid moves
  const drop = dropNow;
  if (blunder) { streak = 0; coached = true; }
  else if (drop != null && drop <= GOOD_MOVE_CP) {
    streak++;
    if (streak === STREAK_TO_FADE && coached) {
      coached = false;
      addMsg('System', `🔥 ${STREAK_TO_FADE} solid moves in a row — I'll step back and let you think. Suggestions stay one click away.`, 'system');
    }
  } else { streak = 0; }

  const candidates = analysis.map(c => ({ san: pvToSan(fen, c.pv, 1)[0], scoreCp: c.scoreCp, mate: c.mate, pvSan: pvToSan(fen, c.pv) }));
  const seq = await post('move', { player: 'user', san, fen, blunder, candidates, streak, coached, mentorship: mentorshipOn });
  if (mentorshipOn) startNoteWait('user'); // coaching on your move arrives shortly

  // The engine answers right away — Claude's narration follows out-of-band, never blocking play.
  const beat = mentorshipOn ? REPLY_BEAT_MS : REPLY_BEAT_OFF_MS;
  pendingReply = { forSeq: seq, analysis, timer: setTimeout(() => engineReply(seq), beat) };
  setMentorStatus();
}

function cancelPending() {
  if (pendingReply) { clearTimeout(pendingReply.timer); pendingReply = null; }
  clearNoteWait();
}

async function engineReply(forSeq) {
  if (!pendingReply || pendingReply.forSeq !== forSeq) return;
  let a = pendingReply.analysis;
  const fen = chess.fen();
  if (level === 'strong') {
    // dig deeper for the reply only — coaching analysis elsewhere stays at standard depth
    const deeper = await engine.analyze(fen, 18);
    if (!pendingReply || pendingReply.forSeq !== forSeq || fen !== chess.fen()) return;
    if (deeper.length) a = deeper;
  }
  // friendly: second-best line (human-ish inaccuracies); balanced/strong: best line
  const pick = level === 'friendly' ? a[Math.min(1, a.length - 1)] : a[0];
  const san = pvToSan(fen, pick.pv, 1)[0];
  applyReply(forSeq, san, null, 'engine', { scoreCp: pick.scoreCp, mate: pick.mate, pvSan: pvToSan(fen, pick.pv), level });
}

async function applyReply(forSeq, san, reasoning, source, extra = {}) {
  if (resolvedSeqs.has(forSeq) || chess.turn() !== 'b') { if (reasoning) { clearNoteWait('claude'); addMsg('Claude', reasoning, '', 'log'); } return; }
  let m = null;
  try { m = san ? chess.move(san) : null; } catch { m = null; }
  if (!m) return;
  // the reply answers whatever turn was pending, even if forSeq was off
  if (pendingReply) { resolvedSeqs.add(pendingReply.forSeq); clearTimeout(pendingReply.timer); pendingReply = null; }
  resolvedSeqs.add(forSeq);
  setMentorStatus();
  board.playMove(chess.fen(), m, CLAUDE_TRACE);
  setTimeout(applyThreatMarkers, 350); // after the slide animation settles
  const h = humanSan(san);
  const moveNo = Math.ceil(chess.history().length / 2);
  addMsg(`${mentorshipOn ? 'Claude' : 'Engine'} · move ${moveNo}`, `${h.glyph} ${h.text} (${san})${reasoning ? ' — ' + reasoning : ''}`, '', 'log');
  await post('move', { player: 'claude', source, san, fen: chess.fen(), ...extra });
  if (checkGameOver()) return;
  if (!reasoning) startNoteWait('claude'); // mentor narrates this move shortly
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
      if (m.arrows && Array.isArray(m.arrows)) board.setMentorArrows(m.arrows);
      if (m.type === 'reply') applyReply(m.forSeq, m.move, m.reasoning, 'mentor');
      else if (m.type === 'coach' || m.type === 'narrate') {
        clearNoteWait(m.type === 'narrate' ? 'claude' : 'user');
        addMsg('Claude', m.text, '', m.type === 'narrate' ? 'log' : 'stream');
      }
      else if (m.type === 'quiz') {
        if (!mentorshipOn) continue;
        quiz = { answerSquares: m.answerSquares || [], explain: m.explain || '', hint: m.hint, tries: 0 };
        addMsg('Claude', `🧩 ${m.question}`, 'quiz');
        $('eval-line').textContent = '🧩 Answer by clicking a square on the board.';
      }
      else if (m.type === 'concept') {
        const d = addMsg('Claude', '', 'concept');
        d.insertAdjacentHTML('beforeend', `<b>${m.name}</b> — ${m.text}`);
        addConcept(m.name, m.text);
      }
      else if (m.type === 'review') {
        addMsg('Claude', 'Game review — click each moment to replay it on the board:');
        (m.moments || []).forEach((mo, i) => {
          const d = addMsg('Claude', '', 'review');
          const b = document.createElement('button');
          b.textContent = `▶ Moment ${i + 1}`;
          b.onclick = () => replayMoment(mo);
          d.appendChild(b);
          d.appendChild(document.createTextNode(' ' + (mo.caption || '')));
        });
      }
      else if (m.type === 'ideas') {
        for (const idea of m.ideas || []) {
          const c = userCandidates.find(c => c.san === idea.san);
          if (c) c.idea = idea.idea;
        }
        if (!ghost) renderCandidates();
      }
    }
  } catch { /* server briefly away — keep polling */ }
  setMentorStatus();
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
  exitGhost();
  // if Claude's reply is mid-beat, abandon it — we're rewinding past that move anyway
  if (pendingReply) resolvedSeqs.add(pendingReply.forSeq);
  cancelPending();
  // claude already answered → undo both moves; user's move still alone on the board → undo one
  const undos = chess.turn() === 'b' ? 1 : 2;
  if (chess.history().length < undos) {
    addMsg('System', 'Nothing to take back yet — make a move first.', 'system');
    return;
  }
  for (let i = 0; i < undos; i++) chess.undo();
  board.clearTrace();
  refresh();
  addMsg('System', undos === 2 ? 'Took back the last exchange — your move again.' : 'Took back your last move.', 'system');
  await post('takeback', { fen: chess.fen() });
  computeUserCandidates();
}

$('btn-new').onclick = async () => {
  chess.reset(); resolvedSeqs.clear();
  cancelPending();
  gameId = crypto.randomUUID().slice(0, 8);
  userCandidates = []; $('candidate-cards').innerHTML = '';
  streak = 0; coached = true; revealedThisTurn = false; quiz = null;
  board.clearArrows(); board.clearTrace();
  exitGhost(); $('stream').innerHTML = ''; $('log').innerHTML = ''; refresh();
  addMsg('System', `New game ${gameId}. You are White — click a piece to move, or use the suggested options. Your moves show here; Claude's moves and its explanations live on the left.`, 'system');
  await post('newgame', { fen: chess.fen(), knownConcepts: getConcepts().map(c => c.name) });
  computeUserCandidates();
};
$('btn-takeback').onclick = takeback;
$('btn-flip').onclick = () => { board.flipped = !board.flipped; refresh(); if (!ghost) renderCandidates(); };
$('btn-mentorship').onclick = () => {
  mentorshipOn = !mentorshipOn;
  localStorage.setItem('lc_mentorship', mentorshipOn ? 'on' : 'off');
  $('btn-mentorship').textContent = `🎓 Mentorship: ${mentorshipOn ? 'On' : 'Off'}`;
  addMsg('System', mentorshipOn
    ? 'Mentorship is back on — every move gets coaching again.'
    : 'Mentorship off — fast engine replies, no coaching. Flip it back anytime.', 'system');
  setMentorStatus();
};
$('btn-mentorship').textContent = `🎓 Mentorship: ${mentorshipOn ? 'On' : 'Off'}`;

$('btn-suggestions').onclick = () => {
  suggestionsOn = !suggestionsOn;
  localStorage.setItem('lc_suggestions', suggestionsOn ? 'on' : 'off');
  $('btn-suggestions').textContent = `💡 Suggestions: ${suggestionsOn ? 'On' : 'Off'}`;
  addMsg('System', suggestionsOn
    ? 'Suggestions are back on — three ideas every turn.'
    : 'Suggestions off — find your own moves. Ask me for one any time you\'re stuck.', 'system');
  if (!ghost) renderCandidates();
};
$('btn-suggestions').textContent = `💡 Suggestions: ${suggestionsOn ? 'On' : 'Off'}`;

$('candidates-title').onclick = () => $('candidates').classList.toggle('collapsed');

$('sel-level').value = level;
$('sel-level').onchange = () => {
  level = $('sel-level').value;
  localStorage.setItem('lc_level', level);
  addMsg('System', {
    friendly: 'Opponent set to Friendly — I\'ll play decent but human moves you can punish.',
    balanced: 'Opponent set to Balanced — I\'ll play the engine\'s best line at standard depth.',
    strong: 'Opponent set to Strong — best line, deeper search. Bring your focus.',
  }[level], 'system');
};

$('btn-help').onclick = e => { e.stopPropagation(); $('help-pop').hidden = !$('help-pop').hidden; };
$('help-close').onclick = () => { $('help-pop').hidden = true; };
document.addEventListener('click', e => {
  if (!$('help-pop').hidden && !$('help-pop').contains(e.target)) $('help-pop').hidden = true;
});

// ---------- ask-Claude composer ----------
$('ask').onsubmit = async e => {
  e.preventDefault();
  const input = $('ask-input');
  const q = input.value.trim();
  if (!q) return;
  input.value = '';
  addMsg('You', q, 'you');
  await post('question', { text: q, fen: chess.fen() });
};

// ---------- first-time onboarding tour ----------
const TOUR = [
  { el: '#board-frame', title: 'This is your board', text: 'Click one of your pieces, then click where it should go. Yellow trails show your moves, purple trails show mine. A red ring means one of your pieces is in danger and nothing defends it.' },
  { el: '#candidates', title: 'Three ideas, every turn', text: 'Each card is one idea: the goal it serves, and what happens next if you play it. Tap a card to expand it, or "Watch it play out" to see the future on the board. You can always ignore me and play your own move — that is the point.' },
  { el: '#log-wrap', title: 'My side of the table', text: 'Every move I play lands here with the thinking behind it — read these to learn how your opponent sees the board.' },
  { el: '#stream-wrap', title: 'Your side of the table', text: 'Your moves land here, each with a coaching note. Sometimes I will quiz you: answer by clicking the board.' },
  { el: '#ask', title: 'Stuck? Just ask', text: 'Type any question, any time — "why did you do that?", "what should I watch for?" — and I will answer about the exact position in front of you.' },
];

function startTour() {
  if (localStorage.getItem('lc_tour_done')) return;
  let i = 0, spotEl = null;
  const backdrop = document.createElement('div'); backdrop.id = 'tour-backdrop';
  const card = document.createElement('div'); card.id = 'tour-card';
  document.body.append(backdrop, card);
  const end = () => {
    if (spotEl) spotEl.classList.remove('tour-spot');
    backdrop.remove(); card.remove();
    localStorage.setItem('lc_tour_done', '1');
  };
  const show = () => {
    if (spotEl) spotEl.classList.remove('tour-spot');
    const step = TOUR[i];
    spotEl = document.querySelector(step.el);
    if (spotEl) { spotEl.classList.add('tour-spot'); spotEl.scrollIntoView({ block: 'nearest' }); }
    card.innerHTML = `<h3>${step.title}</h3><p>${step.text}</p>
      <div class="tour-actions">
        <button class="primary" data-t="next">${i === TOUR.length - 1 ? 'Let’s play ♟' : 'Next'}</button>
        <button data-t="skip">Skip tour</button>
        <span class="tour-step">${i + 1} / ${TOUR.length}</span>
      </div>`;
    card.querySelector('[data-t=next]').onclick = () => { i++; i >= TOUR.length ? end() : show(); };
    card.querySelector('[data-t=skip]').onclick = end;
  };
  show();
}

// ---------- boot ----------
(async function boot() {
  refresh();
  renderTray();
  addMsg('System', 'Loading engine…', 'system');
  try {
    await engine.init();
  } catch (err) {
    addMsg('System', '⚠️ ' + (err?.message || err), 'system');
    return; // stop boot — the rest of the app depends on a working engine
  }
  addMsg('System', 'Engine ready.', 'system');
  pollMentor();
  $('btn-new').click();
  startTour();
})();
