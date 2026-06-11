# Adaptive Mentor Loop — Design Spec

**Date:** 2026-06-11
**Goal:** Make the mentor maximally effective for *learning*, grounded in learning science.

## Principles → features

| Research finding | Feature |
|---|---|
| Worked examples for novices, guidance must fade with skill (Sweller; expertise reversal) | **Adaptive scaffolding:** suggestions auto-collapse after a 3-good-move streak; blunder re-expands |
| Retrieval practice beats recognition (testing effect) | **Guess-first mode:** when collapsed, player commits a move before optionally revealing suggestions |
| Self-explanation effect (Chi) | **Intent chips:** after each player move — Develop / Attack / Defend / Just felt right — tap posts intent; mentor coaches the stated reasoning |
| Chess skill = named pattern chunks (Chase & Simon) | **Concept cards:** mentor names patterns; cards collect in a "Learned today" tray |
| Immediate, specific feedback incl. positive (Ericsson) | Existing blunder check + new **good-move recognition** (streak visible to mentor) |
| Consolidation through reflection | **Game-over review:** 2–3 key moments replayed via the story player |

## Mechanics

### Adaptive scaffolding (frontend)
- Track `streak`: consecutive player moves within 50cp of engine best (computed from existing analysis).
- `streak >= 3` → coached mode OFF: candidate cards collapse to one button: "🤔 Show suggestions". Arrows hidden. Clicking reveals (and stays revealed for that turn only).
- Blunder (existing ≥150cp drop) → reset streak, coached mode ON.
- Streak + coached state included on every `move` event so the mentor calibrates tone.

### Intent chips (frontend + protocol)
- After the player moves, a chip row renders under their move in the stream:
  `My idea: [Develop] [Attack] [Defend] [Protect] [Just felt right]`
- One tap → chips disappear, `{type:"intent", forSeq, intent}` event posted. Optional (ignorable).
- Mentor weaves the intent into its coaching for that move.

### Quizzes (protocol + frontend)
- Mentor sends `{type:"quiz", gameId, question, answerSquares:["e5"], explain, hint?}`.
- Stream shows the question; board enters quiz mode (status line "click your answer on the board").
- Correct click → green pulse on square + explain text. Wrong → soft red pulse + hint, one retry, then reveal.
- Quiz never blocks moving: playing a move cancels it silently.

### Concept cards (protocol + frontend)
- Mentor sends `{type:"concept", gameId, name, text, arrows?}`.
- Renders as a distinct card in the stream AND adds to "Learned today" tray (top of sidebar, collapsible, count badge). Tray persists per browser session (sessionStorage).

### Game-over review (protocol + frontend)
- Mentor sends `{type:"review", gameId, moments:[{fen, san, caption}]}` after game over.
- Each moment is a button in the stream ("Moment 1: the knight fork"); clicking replays it on the board via the story player with the caption.

## Protocol additions (MENTOR.md)
- New events to mentor: `intent`.
- New mentor messages: `quiz`, `concept`, `review`.
- `move` events gain `streak` and `coached` fields.
- Mentor behavior guidance: respond to stated intent; send ~1 quiz per 3–4 moves max;
  name a concept the first time it appears, don't re-send known ones (tray names are echoed
  on `newgame` events as `knownConcepts`).

## Out of scope
- Cross-session player profile (sessionStorage only this round).
- Difficulty levels UI (adaptivity replaces it).
