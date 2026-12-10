# The Stopped Mill — Changelog

*The Stopped Mill* is a mobile-first, D&D-inspired adventure game about a village that stopped noticing. Its governing theme is: **the ones who notice are the ones who decide.** The player leads a party of three level-3 heroes through an eight-stage run — Yard, Grain, River, Harlan, Route, Well, Door, and Fire — making story and combat decisions that change what happens next.

This changelog records how the game changed, why each change was made, and whether it was delivered or is still in progress. It is written so the work can be shown in a portfolio or on a resume without overstating who did what.

## Role and attribution

- **Tristan Laughlin — creative direction, game/UX design, and playtesting.** He set the look, feel, layout, proportions, and interaction rules; played each build on his phone; and directed the next round from what he saw on screen.
- **AI-assisted implementation and deployment.** Code implementation and deployment of each iteration were delegated to Muse, working from Tristan's direction.
- This is therefore accurately described as **creative direction and UX design of an AI-assisted game prototype**, not as sole-authored software engineering.

## Version-control status

As of 2026-12-10, the builds in this log were delivered as successive deployed versions during the session. This file creates a portable, dated record of that version history. It does not by itself create a GitHub commit history: for that, this changelog and the game source would need to be placed in a Git repository and committed going forward. Past rounds below are reconstructed from the session record and are labelled by date and round, rather than by invented release numbers.

## How to read this log

- **Delivered** means a build containing the change was returned for playtesting in the session.
- **Requested / in progress** means the change was directed and acknowledged, but no delivered build containing it appears in the session record yet.
- **Verification gap** means the change was built but could not be fully confirmed except on a real phone.

## Baseline before 2026-12-10

A playable game already existed before this iteration session:

- Eight-stage run structure with story scenes, branching route choices, camp/rest stops, and turn-based combat.
- Four level-3 hero templates (Kael, Wren, Mira, and Sable), of which three are picked for a party, each with ability scores, resources, and signature abilities.
- Combat with enemy intent shown in advance, front/back rows, shared healing potions, and conditions.
- A prior senior-review pass had found and repaired thirteen defects, including a boss skip, misleading intent badges, and dice rolled after a decision was committed, followed by a full playthrough check.

## Delivered iterations — 2026-12-10

### Round 1 — Combat becomes one combined set, choices become a keyring

The session began with feedback given while playing this game, after a similar carousel had been tried in a separate Mario-style demo. Tristan specified the proportions for this game: smaller than that demo.

- Fight area, status, and choices combined into one set: larger hero sprites with status nameplates (HP, AC, resources, conditions) built in underneath each sprite; the separate party status cards were removed.
- The overwhelming block of action buttons was replaced by a scrollable decision "keyring": options sit on an invisible, equally spaced circle, the focused option is highlighted, and off-focus options fold partly behind it. Drag to rotate; the focused key previews before it is chosen.
- Sizing set to Tristan's specification: focused card 196px (about 80% of the other demo's 242px), ring radius 146px (versus 180px), far-side keys folded in so they just barely poke above the top of the focused card.
- The keyring is used consistently for abilities, targets, allies, confirmation, and story dialogue choices, with a Back key.

### Round 2 — Description below the ring, target shown instead of labelled

- The dark-green action description moved below the choice ring, and its text was segmented into bullet points instead of one sequential paragraph.
- The darker arc above the ring, meant to signal more options, was removed: the partially visible neighbouring cards already convey that.
- Log, Design Notes, and Help moved into a dev menu, out of the player's way.
- Party nameplates fixed so they are no longer clipped off the bottom of the fight card on a small screen; sprites and nameplates scale with screen height.
- The target of the focused action is now shown by highlighting that character on the board, updating live as the ring rotates, instead of word labels such as SELF or SUPPORT.

### Round 3 — Redundant row removed, focus shown with opacity, row switch becomes a card

- The whole row between board and ring was deleted — turn/round text, the position indicator (for example 5 / 5), and arrow buttons — because the ring already shows position in the list. The freed space went to the game board.
- The DEV button moved from the bottom of the screen to a floating tab on the right edge of the board, clear of the phone's navigation bar.
- Non-acting party members dim to 60% opacity and enemies to 90%, so the acting hero is the obvious focus; a character targeted by the focused action returns to full opacity with the highlight.
- Front/back row switching moved off the board and into the card carousel. A board button had made it an irreversible one-tap action with no preview; as a card, its outcome is described below the carousel before the player commits.

### Round 4 — No redundant confirmation step, description card scrolls internally

- The "Choose the route" card was removed. Arriving at the route decision now goes straight to the ring with Route A and Route B, instead of requiring a click whose only job was to say "choose the route." Other scenes were checked for the same pattern.
- The green description card was capped in height and now scrolls internally when its bullets overflow, so long text no longer grows the card and squeezes the game board.

### Round 5 — Top rows reclaimed: Route, Party, and Inventory become floating tabs

- The permanent title row (run/stage text, Camp button, gold/potion/fire counts) and the stage-chip strip were removed, returning the top of the screen to the game board.
- **Route** tab: a slide-over tree on a scrollable surface showing decisions already made, in order, as a flowchart. Completed stages are green, the current stage is dark green, branches not taken are pruned, and future stages stay hidden until the player reaches them — the player is not shown decisions they do not yet have the information to make.
- **Party** tab: party status, with Camp inside it.
- **Inventory** tab: gold, potions, fire, and carried items such as Harlan's mill key.
- Run and stage information now lives as the header inside the Route view instead of as a permanent row.

### Round 6 — Route fits the window, menu collapses to one draggable stack, Camp actions reachable

- Route opens fitted to the window so the whole trajectory is visible at once, with a toggle back to the full-size scrolling tree.
- The four floating tabs collapsed into a single Menu button so they no longer sit on top of the game UI. Tapping fans the options out tapered and fading, like the keyring cards; long-pressing picks the stack up so it can be dragged to a spot that covers nothing, and it remembers that spot.
- Camp gained Continue, Start over, and Abandon as one compact row near the top, so returning to camp and heading straight back out is one tap instead of a scroll to the bottom. Camp remains a rest stop, not a store.

### Round 7 — Menu carousel, automatic enemy turn, condensed party selection

- **MENU stack unstacks into a keyring-style carousel.** Opening the stack unstacks it into its pieces with one highlighted option; opacity, scale, and rotation encode only distance from the highlighted option, so no option is dimmed for no reason.
- **Enemy-turn button removed.** Once the party is out of actions, the enemy turn auto-resolves after a brief turn-change banner instead of pausing for a click when the player has no decision to make. It only stops for the player if priority genuinely passes back to them for a reaction decision.
- **Party selection condensed.** "Choose your party" became a Party selection button beside Start adventure, opening minimal hero cards; tapping a minimal card pushes its full stat block up as a modal, closable by tapping the backdrop or an X.

### Round 8 — Plain-word hero cards, Story mode removed, actions in thumb reach (2026-12-10)

- **Minimal hero cards rebuilt as sprite-left / info-right partitions** at the same card size, instead of sprite on top and information below. Stats are now a vertical bullet list in plain words — Health, Armour, Speed, the hero's resource by its full name, and whether they start up front or at the back — instead of the one-line HP · AC · ft abbreviations, so a player new to D&D can read the card without knowing the shorthand.
- **Story mode removed entirely.** The home toggle, the Help toggle, and its ×0.75 enemy-damage effect are gone, not relocated anywhere. Legacy saves have the Story mode flag stripped on load.
- **Home/camp screen reordered for thumb reach.** The stat tiles and the Party line sit up top, and the Continue / Party selection / Start / Abandon row is pinned to the bottom of the screen, so the actions the player taps most no longer require reaching up the screen past the stats.

### Round 9 — Outcomes become a game chat feed, menu stack restored, camp and settings reorganised (2026-12-10)

- **Dark-green outcomes card removed and absorbed into the board as a RuneScape-style game chat feed.** Outcomes now land as lines inside the game card, shift up as new lines arrive, and fade as the feed grows toward the characters so it does not crowd the sprites. The focused choice is previewed as the feed's last line in both story and combat, preserving preview-before-commit after the separate card's removal.
- **MENU carousel reverted to a plain button stack.** The stack opens and closes as full-opacity buttons; the opacity taper is struck entirely. The long-press drag to reposition the stack is kept.
- **Camp taken out of the Party sheet.** It now has its own button in the MENU stack, labelled "Return to camp," as one direct action instead of a step inside Party.
- **Camp action row reversed for thumb reach.** Continue sits at the bottom right, with the other actions tapering outwards by frequency of use. A persisted Right/Left handedness option mirrors the row for left-handed use.
- **Empty middle of the camp screen filled with a looping campfire scene.** The heroes chop firewood, cook at a camp table, and lay out a bedroll by a tent, with named bedroll, rope, torch, and rations props — the pack items experienced adventurers write down.
- **Settings gear added permanently at the top right.** It opens a settings modal holding handedness and the DEV tools (log, design notes, help), so the MENU stack is player navigation only.

### Round 10 — Camp scene decluttered and given a full day (2026-12-10)

- **Object labels removed from the camp scene.** The ROPE, TORCH, RATIONS, and BEDROLL labels are gone; the props now sit unlabeled in the scene, part of the camp rather than a labelled diagram.
- **Italic pack-checklist quote removed from under the scene.** The space it took goes to the scene itself.
- **"Party: Kael · Wren · Mira" line removed.** It is replaced by low-opacity name plates above each hero's head that travel with them as they move around the camp.
- **Single-activity camp loop replaced by a looping ~40-second camp day.** The heroes walk in, pitch the tent, kindle the fire and set the table, chop wood, cook and lay out the bedroll, gather round the fire as the torch is lit, sleep while the scene goes dark under moon and stars, then wake, stretch, pack everything up and head out before the next day begins.

### Round 11 — Camp becomes a state space, chat feed grows with a staged fade (2026-12-10)

- **Camp is now a state space instead of a scripted loop.** There is a pool of work to be done — pitch the tent, make the fire, chop wood, cook, and lay out the beds — with a progress bar at each prop showing how far that job has come. Each hero has energy, shown under their name plate, and per-hero activity probabilities, so different characters lean toward different jobs and the scene plays differently each time. Heroes have an idle state they probabilistically leave toward an unfinished job; a completed job leaves the pool, and the heroes move on to what remains. When the pool is empty, the day ends: dusk, night sleep, morning pack-up, and a fresh pool for the next day.
- **Game chat feed is taller, with a staged fade.** The feed grows from 104px to up to 176px, filling the dead space under the party nameplates while the characters stay anchored where they were, so more lines are visible. At the top of the feed the fade is now staged: the text fades out first into the still-solid dark background, and only then does the background colour fade into the board above it — instead of text and colour fading together.

## Requested / in progress

No items are currently in this section.

## Design principles established

- **Opacity must mean something.** Dimming encodes distance from focus or from the current actor — never decoration. If an element is faded, the player should be able to say why.
- **Show state on the board, not in words.** Highlight the target; dim non-actors; let partially visible cards signal that more options exist.
- **No irreversible action without a preview.** Anything that commits the player belongs in the carousel, with its outcome described before the choice is made.
- **No redundant clicks.** If the player cannot make a decision, do not make them click to acknowledge that. If a button only names the choice that follows it, delete the button.
- **Permanent UI must earn its space.** Information the player needs only occasionally — route history, inventory, party detail, dev tools — lives behind a floating tab. The board gets the screen.
- **Hide future decisions until they are decidable.** Unreached stages are not greyed-out spoilers; they appear when the player arrives, and roads not taken are pruned.
- **Iterate from the screenshot.** Each round started from what was actually visible on the phone — clipped nameplates, a half-hidden button, a dimmed option with no reason — rather than from the intended design.

## Verification gaps and open decisions

- Ring dragging and the Menu long-press drag (implemented at 420ms) could not be physically simulated in testing; both need confirmation by thumb on a real phone.
- Fit on the exact iPhone Air viewport was by construction, not by direct test on that viewport.
- Open design decision: whether switching rows should cost the hero's whole action, or only the once-per-turn row switch while still allowing an action afterward. The delivered build uses the latter. This question is still unanswered.

## Resume-ready summary

Project line:

> *The Stopped Mill* — mobile-first D&D-inspired adventure game (AI-assisted prototype). Creative direction, game/UX design, and playtesting.

Supporting bullets:

- Directed eleven same-day design iterations from on-device playtests, replacing button-block combat choices with a drag-rotated keyring carousel and combining sprites, status, and decisions into one board.
- Established a visual-state design language: target highlighting instead of labels, opacity encoding focus, and preview-before-commit for irreversible actions.
- Reclaimed the top of the screen by moving route history, party, inventory, and dev tools behind a collapsible, draggable menu, with a decision-tree Route view that hides future stages until reached.
- Implementation and deployment were AI-assisted and delegated; creative choices, proportions, interaction rules, and acceptance decisions were mine.

## Maintaining this changelog

Add one entry per delivered round, newest at the end of the delivered section for its date:

```markdown
### Round N — Short title naming the change

- What changed, in player-visible terms.
- Why: the problem seen in playtesting that prompted it.
- Verified: how it was checked, and any gap that remains.
```

Move an item out of "Requested / in progress" only after its build has been delivered and played. If the project is put under Git version control, commit this file with each round so the changelog and the commit history tell the same story.
