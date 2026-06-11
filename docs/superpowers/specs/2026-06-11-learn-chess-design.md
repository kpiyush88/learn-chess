# learn-chess — Design Spec

**Date:** 2026-06-11
**Origin:** Idea call between Piyush Krishna and Andrea Lojelo (two recorded parts). Core insight: the best way to learn chess is not memorizing tricks but acquiring the *thinking process* — and Claude Code is the infinitely patient mentor to teach it. Inspired by the Judit Polgár documentary and Karpathy's "jagged LLMs" observation.

## Vision

A visual chessboard where the user plays, and Claude Code both **plays against** and **mentors** the user:

- Shows ~3 candidate moves each turn, scored, each with the *idea* behind it.
- Fast-forwards ("ghost preview") how each candidate plays out over the next 2–3 moves.
- Explains why a move is good or bad — the reasoning, not just the verdict.
- Dynamic and visual, never a wall of text; a teaching lesson woven into play.

## Decisions made during brainstorming

| Question | Decision |
|---|---|
| Claude wiring | **This Claude Code terminal session is the mentor** — frontend publishes move events, the session subscribes and responds (truest to the original call). |
| Chess correctness | **Stockfish (WASM, in-browser) + Claude.** Stockfish computes candidates, scores, and lines (always correct); Claude explains the why and teaches the thinking. Claude never calculates lines itself. Both free. |
| Learning loop | **Coach-first:** candidates shown *before* the user moves; user may still play any legal move. |
| v1 scope | **Core loop only.** One game at a time, new game, take-back. No game review, no persistence of player profile. |
| Layout | **Option A:** big board left, mentor sidebar (coaching stream) right; arrows and ghost previews rendered on the board. |

## Architecture

Three components:

### 1. Frontend (browser SPA)
- Vite + vanilla TypeScript (no framework).
- `chess.js` for rules/legality; custom board renderer with move arrows and ghost-preview playback.
- `stockfish.js` (WASM) in a Web Worker: on every position change, computes top 3 candidate moves with evals and principal variations (depth-limited for speed).
- Publishes events via `POST /events`; polls `GET /mentor?since=N` (~1s interval) for mentor messages.

### 2. Event-broker server (Node + Express, ~100 lines, zero AI logic)
- Serves the static frontend.
- `POST /events` → appends one JSON line to `game/events.jsonl`.
- `GET /mentor?since=N` → returns mentor lines after sequence N from `game/mentor.jsonl`.
- Game state lives in these files; restart/refresh resumes the game.

### 3. Mentor (Claude Code session — this one)
- Watches `game/events.jsonl` for new events.
- Input per user move: move played, resulting FEN, Stockfish analysis (candidates, scores, PVs), game-so-far context.
- Output to `game/mentor.jsonl`:
  - **Reply move** (chosen from Stockfish candidates at a teaching-appropriate strength, not max strength).
  - **Reasoning** for the reply, written as a teacher revealing thought process.
  - **Coaching** on the user's last move (praise the idea, or explain what a mistake allowed and offer take-back).
  - **Next candidates** for the user: 3 moves, each with score, one-line idea, and the 2–3-move preview line for the board to ghost-play.

### Turn flow

```
User moves → chess.js validates → Stockfish analyzes new position
  → POST /events {seq, gameId, move, fen, analysis}
  → Mentor reads, thinks, appends to mentor.jsonl
     {seq, replyMove, reasoning, coachingOnUserMove, candidates[3]}
  → Frontend polls, animates reply move, renders candidate cards + arrows
```

## UX details

- **Candidate cards** (sidebar): move, eval bar, one-line idea; matching colored arrow on board. Hover/click → ghost preview with step-through.
- **Free choice:** user may always play any legal move; candidates are coaching, not rails.
- **Mistake handling:** if the user's move drops the eval past a threshold (~1.5 pawns), the mentor's next message explains what it allowed and offers one-click take-back.
- **Mentor status dot:** green = session listening; gray = mentor away. Board + Stockfish candidates keep working without the mentor; narration catches up or pauses.
- **Top bar:** New game, take-back, flip board, status dot.
- **Coaching stream:** chat-like, newest at bottom.

## Error handling

- **Mentor offline/slow:** graceful degradation — engine candidates with scores still render, narration marked "mentor away"; no blocking.
- **Illegal moves:** rejected client-side, never published.
- **Stale/duplicate events:** monotonic `seq` + `gameId` + FEN on every event; mentor ignores mismatches.
- **Server restart:** state is in `game/*.jsonl`; resume transparently.

## Testing

- No custom rule logic (chess.js owns rules).
- Unit tests: event-bus endpoints (append, read-since, sequence handling).
- Smoke test: replay a scripted 6-move game through the bus; assert well-formed mentor-message schema.
- Acceptance: play a real game end-to-end with the mentor live (doubles as demo).

## Out of scope (v1)

- End-of-game review, persistent player profile / weakness tracking, multiple concurrent games, openings library, puzzles, accounts, deployment. The mentor working without an open Claude Code session (headless `claude -p` or Agent SDK) is a known follow-up, deliberately deferred.

## Constraint stated plainly

Coaching requires this Claude Code session to be open and watching. Without it the app remains a playable engine-assisted board with scored candidates, but no narration.
