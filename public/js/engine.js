export class Engine {
  constructor() { this._listeners = []; this._chain = Promise.resolve(); }

  async init() {
    const res = await fetch('/engine/manifest.json');
    if (!res.ok) {
      throw new Error(
        'Stockfish engine not installed (GET /engine/manifest.json returned ' +
        res.status + '). Run `npm run setup-engine` (or `node scripts/setup-engine.mjs`) ' +
        'from the project root, then reload.'
      );
    }
    const { js } = await res.json();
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
