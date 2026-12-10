# The Stopped Mill

A turn-based D&D-style pixel adventure. A 3rd-level party — pick three of four heroes — investigates why the village mill stopped, and faces the fire that grows while warnings go unnoticed.

Theme: **the ones who notice are the ones who decide.** The mill stopped because the village stopped noticing. Deferring grows the fire.

## The game

- Eight stages: yard → grain store → river → Harlan → burning loft / mill-race route → well → mill door → the fire made big.
- Turn-based combat with enemy intent badges, hit and damage previews before you commit, front and back rows, synergies, and a decision keyring for abilities, targets, and dialogue.
- Notice reveals hidden lines and paths. Camp between stages is a living state space: heroes with energy take on the work that needs doing — tent, fire, wood, cooking, beds — until the day ends.
- Saves persist server-side; checkpoints name what killed you.

## Stack

React 19 + TypeScript + Bun, server actions, Drizzle migrations (SQLite). Built in Muse's artifact runtime — the space SDK and save store are runtime-provided, so this repo is the source record; the playable build runs in Muse.

## History

`CHANGELOG.md` covers Rounds 1–11. From Round 12 on, the git history is the record — one commit per round.

## Credits

Creative direction, game/UX design, and playtesting: Tristan Laughlin. Implementation: AI-assisted (Muse).
