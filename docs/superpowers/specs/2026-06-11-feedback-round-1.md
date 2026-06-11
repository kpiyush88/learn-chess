# Feedback round 1 — call with Andrea (2026-06-11)

Source: "Call with Lojelo, Andrea (2).vtt" — first playtest feedback on v1.

## Changes required

1. **Square sizing** — board squares render at different sizes depending on the piece glyph. Fix: constrain grid rows and size pieces relative to the square.
2. **Move trace** — every move must visibly show what moved from where to where: smooth piece transition + an arrow trace left behind, in normal play AND preview.
3. **Preview discoverability** — the step-through preview was confusing ("we didn't immediately understand"). Redesign so its purpose is obvious; auto-play the line rather than requiring manual stepping.
4. **Thinking feedback** — latency feels high because nothing shows Claude is working. Add a visible thinking indicator and make the wait useful (instant engine teaser / micro-lesson while waiting).
5. **Notation guidance** — SAN (Nf3, Bb5) confuses new players; board has no coordinates so the letter-number convention is doubly opaque. Keep standard notation but add a–h/1–8 coordinates on the board, humanized move names ("Knight to f3"), and a piece-letter legend.
6. **Why this option** — candidate cards must convey why one option is better than another, not just "click preview to see this line".
7. **Player-perspective coaching** — current tone teaches through Claude's own moves ("look how cool my move is"). Coaching must center the player's thinking: why a move was made, what would happen if, guiding questions. Handholding for beginners (journey: simpler problems first), while leaving room to think.
8. **Visual guidance** — guidance is text-only in the sidebar; the mentor needs visual means: ability to draw arrows/highlights on the board from mentor messages.

## Out of scope this round

- Faster model relaying interim commentary (noted as future idea).
- Difficulty progression system (journey levels) — addressed only via mentor tone for now.
