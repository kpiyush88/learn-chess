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
