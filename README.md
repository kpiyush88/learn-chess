# ♞ learn-chess

A chessboard where **Claude Code is both your opponent and your mentor.**

Stockfish decides what's strong; Claude explains *why* — in plain language, from
the learner's seat. You get three candidate moves with the goal behind each, a
"watch it play out" preview of the next few moves, narration of every move your
opponent makes, and a chat box to ask anything about the position in front of you.

![learn-chess](docs/screens/split-panels.png)

## How it works

```
browser (board + Stockfish WASM)            Claude Code session
        │                                          │
        │  POST /events  ──►  game/events.jsonl ──►│  (a Haiku subagent watches the file)
        │                                          │
        │  GET /mentor   ◄──  game/mentor.jsonl ◄──│  node scripts/mentor-say.mjs '<json>'
```

- The **engine plays instantly** (~1s) — the LLM is never in the move's critical path.
- A **Haiku 4.5 subagent** (spawned by Claude Code, see [CLAUDE.md](CLAUDE.md)) watches
  `game/events.jsonl` and writes narration, coaching, quizzes, and concept cards to
  `game/mentor.jsonl`. The full protocol is in [MENTOR.md](MENTOR.md).
- Everything mentor-related degrades gracefully: with no mentor attached, the app is
  still a fully playable engine game with locally generated move explanations.

## Quickstart

```bash
npm install   # also runs setup-engine (postinstall) → copies Stockfish into public/engine
npm start     # http://localhost:3000  (PORT env to change)
```

`npm install` runs `scripts/setup-engine.mjs` automatically via a `postinstall`
hook — it copies the single-threaded Stockfish WASM build into `public/engine/`,
which the browser loads to play moves. If you ever need to run it by hand (e.g.
the `public/engine/` folder is missing), use:

```bash
npm run setup-engine
```

That gives you the playable app. For the live mentor, open the project in
[Claude Code](https://claude.com/claude-code) and say **"let's play"** — the
instructions in [CLAUDE.md](CLAUDE.md) tell Claude to seat a Haiku 4.5 mentor
subagent that narrates and coaches your game.

## Learning design

The mentor follows a few principles from learning science (see
`docs/superpowers/specs/` for the full design):

- **Guidance fading** — three solid moves in a row collapse the suggestions
  (think first); a blunder brings the coaching back.
- **Consequence previews** — every option can be played out on the board before
  you commit.
- **Pattern naming** — recurring ideas become named concept cards in a
  "Learned today" tray.
- **Coach the thinking, not the move** — observe → name the idea → cue one next thing.

## Troubleshooting

**The board never becomes interactive and the header is stuck on "Claude is
settling in…"** — the Stockfish engine isn't installed in `public/engine/`, so
the browser can't load it. This normally can't happen because `npm install`
sets it up automatically, but if you copied the repo without reinstalling, run:

```bash
npm run setup-engine
```

then reload the page. (The on-page chat will now also print a clear `⚠️ Stockfish
engine not installed…` message in this situation, instead of failing silently.)
You can confirm the engine is served with:

```bash
curl -s http://localhost:3000/engine/manifest.json   # → {"js":"stockfish-…js"}
```

## Tests

```bash
npm test
```

## License

[MIT](LICENSE)
