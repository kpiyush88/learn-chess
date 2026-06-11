const GLYPHS = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
const FILES = 'abcdefgh';

export class Board {
  /** handlers: { onSquareClick(square) } */
  constructor(el, arrowsSvg, handlers = {}) {
    this.el = el; this.svg = arrowsSvg; this.handlers = handlers;
    this.flipped = false; this.selected = null; this.legalTargets = [];
    this.lastMove = null; this.ghost = false;
    this.svg.innerHTML = '<g data-layer="trace"></g><g data-layer="cands"></g><g data-layer="mentor"></g>';
    el.addEventListener('click', e => {
      const sq = e.target.closest('[data-square]');
      if (sq && this.handlers.onSquareClick) this.handlers.onSquareClick(sq.dataset.square);
    });
  }

  /** fen → render 64 squares with pieces + a-h/1-8 coordinates */
  render(fen, opts = {}) {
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
    const ranks = this.flipped ? [1, 2, 3, 4, 5, 6, 7, 8] : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = this.flipped ? [...FILES].reverse() : [...FILES];
    for (const r of ranks) for (const f of files) {
      const square = f + r;
      const d = document.createElement('div');
      d.dataset.square = square;
      d.className = 'sq ' + ((FILES.indexOf(f) + r) % 2 ? 'light' : 'dark');
      if (this.selected === square) d.classList.add('selected');
      if (this.legalTargets.includes(square)) d.classList.add('target');
      if (this.lastMove && (this.lastMove.from === square || this.lastMove.to === square)) d.classList.add('last');
      if (f === files[0]) {
        const c = document.createElement('span');
        c.className = 'coord rank'; c.textContent = r;
        d.appendChild(c);
      }
      if (r === ranks[7]) {
        const c = document.createElement('span');
        c.className = 'coord file'; c.textContent = f;
        d.appendChild(c);
      }
      const piece = grid[square];
      if (piece) {
        const s = document.createElement('span');
        s.className = 'piece ' + (piece === piece.toUpperCase() ? 'white' : 'black');
        s.textContent = GLYPHS[piece.toLowerCase()];
        if (opts.hideSquare === square) s.style.visibility = 'hidden';
        d.appendChild(s);
      }
      this.el.appendChild(d);
    }
  }

  squareEl(sq) { return this.el.querySelector(`[data-square="${sq}"]`); }

  /** Render the position, slide the moved piece from→to, and leave a trace arrow. */
  playMove(fen, move, traceColor = 'rgba(205, 210, 60, .9)') {
    this.lastMove = move;
    this.render(fen, { hideSquare: move.to });
    this.setTrace([{ from: move.from, to: move.to, color: traceColor }]);
    const fromEl = this.squareEl(move.from), toEl = this.squareEl(move.to);
    const pieceEl = toEl && toEl.querySelector('.piece');
    if (!fromEl || !toEl || !pieceEl) { if (pieceEl) pieceEl.style.visibility = ''; return; }
    const frame = this.el.parentElement;
    const fr = frame.getBoundingClientRect();
    const a = fromEl.getBoundingClientRect(), b = toEl.getBoundingClientRect();
    const fly = pieceEl.cloneNode(true);
    fly.style.cssText = `position:absolute;left:${a.left - fr.left}px;top:${a.top - fr.top}px;` +
      `width:${a.width}px;height:${a.height}px;display:flex;align-items:center;justify-content:center;` +
      `transition:transform .28s ease;z-index:5;visibility:visible;pointer-events:none;`;
    fly.querySelector && fly.style.setProperty('font-size', getComputedStyle(pieceEl).fontSize);
    frame.appendChild(fly);
    requestAnimationFrame(() => { fly.style.transform = `translate(${b.left - a.left}px, ${b.top - a.top}px)`; });
    setTimeout(() => { fly.remove(); pieceEl.style.visibility = ''; }, 320);
  }

  center(square) {
    const f = FILES.indexOf(square[0]), r = Number(square[1]);
    const x = this.flipped ? 7 - f : f;
    const y = this.flipped ? r - 1 : 8 - r;
    return [x * 100 + 50, y * 100 + 50];
  }

  _arrow(a, id) {
    const [x1, y1] = this.center(a.from), [x2, y2] = this.center(a.to);
    const w = a.width || 14, op = a.opacity || 0.55;
    return `<defs><marker id="${id}" markerWidth="4" markerHeight="4" refX="2.2" refY="2" orient="auto">
      <path d="M0,0 L4,2 L0,4 z" fill="${a.color}"/></marker></defs>
    <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${a.color}" stroke-width="${w}"
      stroke-linecap="round" opacity="${op}" marker-end="url(#${id})"/>`;
  }

  _setLayer(name, arrows) {
    this.svg.querySelector(`[data-layer="${name}"]`).innerHTML =
      arrows.map((a, i) => this._arrow(a, `${name}${i}`)).join('');
  }

  /** Candidate-move arrows (cleared on each turn). */
  drawArrows(arrows) { this._setLayer('cands', arrows); }
  clearArrows() { this._setLayer('cands', []); }

  /** Last-move trace (persists until the next move). */
  setTrace(arrows) { this._setLayer('trace', arrows.map(a => ({ width: 9, opacity: 0.9, ...a }))); }
  clearTrace() { this._setLayer('trace', []); this.lastMove = null; }

  /** Arrows attached to a mentor message — auto-fade after 8s. */
  setMentorArrows(arrows) {
    this._setLayer('mentor', arrows.map(a => ({ color: '#b388ff', width: 11, opacity: 0.7, ...a })));
    clearTimeout(this._mentorTimer);
    this._mentorTimer = setTimeout(() => this._setLayer('mentor', []), 8000);
  }
}
