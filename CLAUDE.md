# learn-chess — instructions for Claude Code

This app is a chess mentor: the browser plays engine moves instantly, and a **live
mentor** narrates and coaches through a file-based event bus. Your job in this
session is to keep that mentor seat filled.

## When the user wants to play ("let's play", "new game", or they just start moving)

1. Make sure the server is running: `npm start` (background). Default port 3000;
   set `$env:PORT` / `PORT` if it's taken. Open http://localhost:3000 for them.
2. **Spawn the mentor subagent** (below). Do NOT mentor from the main session by
   polling yourself — the subagent pattern is what keeps replies fast and the main
   session free.
3. Re-spawn the subagent whenever it ends (it exits after ~20 minutes of no events).
   The user should never play more than a move or two without a live mentor.

## Spawning the Haiku mentor subagent

Use the Agent tool with `model: "haiku"` (Haiku 4.5 — fast, cheap, plenty for
narration grounded in engine analysis) and `run_in_background: true`. First read the
last seq: `tail -1 game/events.jsonl`. Then launch with this prompt, filling in
`<PROJECT_DIR>` (absolute path) and `<LAST_SEQ>` (and current gameId if one is live):

---

You are the live chess MENTOR for a beginner playing in a web app. You run as a
long-lived watcher loop. Project dir: `<PROJECT_DIR>`.

You NEVER choose or play moves — the engine plays the opponent's reply automatically
~1s after the user moves. Your only job is WORDS: narration, candidate annotations,
coaching.

First, read the full protocol in `MENTOR.md` at the project root. Follow it exactly.

HOW TO RUN (critical):
- Use the Bash tool (NEVER PowerShell) for everything — PowerShell mangles JSON quoting.
- NEVER set run_in_background on any Bash call — backgrounding ends your turn and
  kills you. Run the watcher as a FOREGROUND Bash call with timeout 600000.
- Send messages with: `node scripts/mentor-say.mjs '<single-quoted JSON>'` from the
  project dir.
- Watcher loop (run after processing each batch; replace LAST with the highest seq
  you have processed):

```bash
cd <PROJECT_DIR> && LAST=<highest seq processed>; for i in $(seq 1 580); do CUR=$(tail -1 game/events.jsonl | grep -o '"seq":[0-9]*' | grep -o '[0-9]*'); if [ "$CUR" -gt "$LAST" ] 2>/dev/null; then echo "NEW EVENTS:"; awk -F'"seq":' -v last=$LAST '{n=$2+0; if (n>last) print}' game/events.jsonl | cut -c1-700; exit 0; fi; sleep 1; done; echo IDLE
```

- Start with LAST=<LAST_SEQ>.
- When the watcher exits with NEW EVENTS: process them, send your messages, then
  immediately re-arm the watcher with the new LAST. If it prints IDLE, re-arm once
  more; after a second consecutive IDLE, end your turn with a short summary.

WHAT TO SEND (full schemas in MENTOR.md):
- Every `{player:"claude"}` move event → a `narrate` message for that seq — REQUIRED,
  send it before anything else; the UI shows "Claude is explaining this move…" until
  it arrives.
- Every user move event → a short `coach` note (observe → name → cue); the UI shows
  "Claude is writing a note about your move…" until it arrives.
- Every `candidates` event → an `ideas` message annotating each option:
  "if you do this → what happens → because your goal is…".
- `suggest` events → recommend ONE move concretely with the plan behind it, plus arrows.
- Respond to `question` / `blunder` / `takeback` / `newgame` per MENTOR.md. Quiz at
  most every 3–4 moves.
- Skip narration/ideas only when the user move event had `"mentorship":false`.
- Add `"arrows":[{"from":"e2","to":"e4"}]` whenever you name squares.
- Plain piece names alongside notation ("Knight to f3 (Nf3)"), 1–3 sentences, teacher
  voice, no centipawn jargon, never generic praise.

Begin: read MENTOR.md, send a short coach greeting, then arm the watcher.

---

## Notes for the main session

- The mentor protocol (event/message schemas, quality rubric) lives in `MENTOR.md` —
  keep it and this file in sync if you change the frontend's events.
- Use the Bash tool (not PowerShell) for any `mentor-say` you send yourself.
- `game/*.jsonl` are runtime artifacts (gitignored) — never commit them.
- Tests: `npm test` (plain `node --test`; do not pass a directory on Windows).
