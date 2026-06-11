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
