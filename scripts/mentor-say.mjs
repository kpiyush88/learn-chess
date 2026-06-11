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
