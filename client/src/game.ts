import type { SpriteKind } from "./sprites";

// ---- Level-3 class templates -------------------------------------------------
// Four cool subclasses, pick three. Abilities are data so the combat engine
// stays generic; `kind` selects the resolution rule.

export type AbilityKind =
  | "attack" | "trip" | "secondWind" | "poison" | "hide"
  | "bolt" | "flame" | "cure" | "thunder"
  | "blast" | "hex" | "curse" | "potion" | "guard";

export type Ability = {
  id: string;
  name: string;
  kind: AbilityKind;
  blurb: string;
  toHit?: number; // attack bonus
  dice?: [number, number, number]; // count, sides, flat bonus
  damageType?: string;
  cost?: "slot" | "die" | "poison" | "potion" | "once" | "wind";
  melee?: boolean;
  target: "enemy" | "ally" | "self" | "allEnemies";
};

export type HeroTemplate = {
  id: string;
  name: string;
  className: string;
  subclass: string;
  sprite: SpriteKind;
  maxHp: number;
  ac: number;
  speed: string;
  stats: { STR: number; DEX: number; CON: number; INT: number; WIS: number; CHA: number };
  resourceLabel: string;
  resourceShort: string; // DICE / POISON / SLOTS — labels the dots in the party strip
  resourceDetail: string; // full resource picture for camp cards
  resourceMax: number; // 1st-level slots / superiority dice / poison doses
  slots2Max?: number; // 2nd-level slots (Tempest Cleric 4x1st + 2x2nd at 3rd)
  defaultRow: "front" | "back";
  hook: string;
  synergy: string;
  abilities: Ability[];
};

const POTION: Ability = {
  id: "potion", name: "Healing Potion", kind: "potion", target: "ally",
  blurb: "Shared party stock. Heal an ally 2d4+2.", cost: "potion",
};
const GUARD: Ability = {
  id: "guard", name: "Guard", kind: "guard", target: "self",
  blurb: "+3 AC until your next turn. Draws melee intent to you.",
};

export const HEROES: HeroTemplate[] = [
  {
    id: "kael", name: "Kael", className: "Fighter", subclass: "Battle Master",
    sprite: "fighter", maxHp: 28, ac: 16, speed: "30 ft",
    stats: { STR: 16, DEX: 12, CON: 14, INT: 10, WIS: 13, CHA: 11 },
    resourceLabel: "Superiority dice", resourceShort: "DICE", resourceDetail: "Superiority dice ×4 (Trip Attack)", resourceMax: 4, defaultRow: "front",
    hook: "A duellist who fights like a chess problem — every swing sets up someone else's.",
    synergy: "Trip Attack knocks enemies prone: melee allies attack them with advantage.",
    abilities: [
      { id: "sword", name: "Longsword", kind: "attack", target: "enemy", melee: true, toHit: 5, dice: [1, 8, 3], damageType: "slashing", blurb: "+5 to hit · 1d8+3 slashing." },
      { id: "trip", name: "Trip Attack", kind: "trip", target: "enemy", melee: true, toHit: 5, dice: [2, 8, 3], damageType: "slashing", cost: "die", blurb: "Spend a superiority die: +1d8 damage and the target falls prone." },
      { id: "wind", name: "Second Wind", kind: "secondWind", target: "self", cost: "wind", blurb: "Once per short rest: heal yourself 1d10+3. The well rest recharges it." },
      POTION, GUARD,
    ],
  },
  {
    id: "wren", name: "Wren", className: "Rogue", subclass: "Swashbuckler",
    sprite: "rogue", maxHp: 21, ac: 15, speed: "30 ft",
    stats: { STR: 10, DEX: 16, CON: 12, INT: 13, WIS: 12, CHA: 15 },
    resourceLabel: "Poison doses", resourceShort: "POISON", resourceDetail: "Poison doses ×2 (Poisoned Dagger)", resourceMax: 2, defaultRow: "front",
    hook: "Fences with a grin and a rapier — and notices everything. Hidden options and paths open for Wren.",
    synergy: "Sneak Attack (+2d6) is earned: attack with advantage, hit a target an ally is engaged with, or duel it solo (Rakish Audacity).",
    abilities: [
      { id: "rapier", name: "Rapier", kind: "attack", target: "enemy", melee: true, toHit: 5, dice: [1, 8, 3], damageType: "piercing", blurb: "+5 to hit · 1d8+3 piercing. Sneak Attack +2d6 when earned (advantage, engaged ally, or solo duel)." },
      { id: "poison", name: "Poisoned Dagger", kind: "poison", target: "enemy", toHit: 5, dice: [1, 4, 3], damageType: "piercing", cost: "poison", blurb: "+5 to hit · 1d4+3 piercing. On a hit: poisoned — 1d6 at round start, intent damage −2. Sneak Attack can apply." },
      { id: "hide", name: "Cunning Hide", kind: "hide", target: "self", blurb: "Slip out of sight: your next attack has advantage, enemies can't target you." },
      POTION, GUARD,
    ],
  },
  {
    id: "mira", name: "Mira", className: "Cleric", subclass: "Tempest Domain",
    sprite: "cleric", maxHp: 24, ac: 16, speed: "30 ft",
    stats: { STR: 13, DEX: 10, CON: 14, INT: 11, WIS: 16, CHA: 12 },
    resourceLabel: "Spell slots", resourceShort: "SLOTS", resourceDetail: "Spell slots 4×1st + 2×2nd (2nd-level slots upcast: +1 die)", resourceMax: 4, slots2Max: 2, defaultRow: "back",
    hook: "A storm-priest who treats thunder as a form of punctuation.",
    synergy: "Guiding Bolt marks a target: the next ally attack against it has advantage.",
    abilities: [
      { id: "flame", name: "Sacred Flame", kind: "flame", target: "enemy", toHit: 5, dice: [1, 8, 0], damageType: "radiant", blurb: "Cantrip. +5 to hit · 1d8 radiant, ignores cover and shields." },
      { id: "bolt", name: "Guiding Bolt", kind: "bolt", target: "enemy", toHit: 5, dice: [4, 6, 0], damageType: "radiant", cost: "slot", blurb: "Slot: 4d6 radiant (5d6 from a 2nd-level slot) and the target glitters — next attack on it has advantage." },
      { id: "cure", name: "Cure Wounds", kind: "cure", target: "ally", cost: "slot", blurb: "Slot: heal an ally 1d8+3 (2d8+3 from a 2nd-level slot)." },
      { id: "thunder", name: "Thunderwave", kind: "thunder", target: "allEnemies", cost: "slot", blurb: "Slot: every enemy takes 2d8 thunder (3d8 upcast). CON save 13 — half on success, no prone." },
      POTION, GUARD,
    ],
  },
  {
    id: "sable", name: "Sable", className: "Warlock", subclass: "Hexblade",
    sprite: "warlock", maxHp: 24, ac: 15, speed: "30 ft",
    stats: { STR: 11, DEX: 13, CON: 14, INT: 12, WIS: 10, CHA: 16 },
    resourceLabel: "Pact slots", resourceShort: "SLOTS", resourceDetail: "Pact slots 2×2nd (Hex)", resourceMax: 2, defaultRow: "back",
    hook: "Bound to a blade that whispers in a voice like a struck bell. She mostly listens.",
    synergy: "Hex makes every one of Sable's hits on that enemy bite for +1d6 necrotic.",
    abilities: [
      { id: "blast", name: "Eldritch Blast", kind: "blast", target: "enemy", toHit: 5, dice: [1, 10, 3], damageType: "force", blurb: "+5 to hit · 1d10+3 force. Nothing resists force." },
      { id: "hex", name: "Hex", kind: "hex", target: "enemy", cost: "slot", blurb: "Pact slot: curse an enemy — Sable's hits on it deal +1d6 necrotic." },
      { id: "curse", name: "Hexblade's Curse", kind: "curse", target: "enemy", cost: "once", blurb: "Once per adventure: +2 damage vs that enemy and crits on 19–20; Sable heals 5 if it dies cursed." },
      POTION, GUARD,
    ],
  },
];

// ---- Enemies -----------------------------------------------------------------

export type EnemyTemplate = {
  id: string;
  name: string;
  short: string; // intent badges never wrap: short target names
  sprite: SpriteKind;
  maxHp: number;
  ac: number;
  toHit: number;
  dice: [number, number, number];
  ranged?: boolean;
  role: string;
  resist?: string; // damage type halved (soft — never immune)
  vulnerable?: string; // damage type +50%
  special?: "heal" | "buff" | "boss";
};

export const ENEMIES: Record<string, EnemyTemplate> = {
  goblin: { id: "goblin", name: "Ember Imp", short: "Imp", sprite: "imp", maxHp: 7, ac: 13, toHit: 4, dice: [1, 6, 2], role: "A small warning that learned to walk. Goes for the front line." },
  archer: { id: "archer", name: "Spark Spitter", short: "Spitter", sprite: "spitter", maxHp: 7, ac: 13, toHit: 4, dice: [1, 6, 2], ranged: true, role: "Spits sparks. Can pick off the back line." },
  wolf: { id: "wolf", name: "Smoke Hound", short: "Hound", sprite: "wolf", maxHp: 11, ac: 13, toHit: 4, dice: [1, 8, 2], role: "Bite like a lungful of smoke. Fast and spiteful." },
  shaman: { id: "shaman", name: "Kindling Wraith", short: "Wraith", sprite: "smoke", maxHp: 16, ac: 12, toHit: 4, dice: [1, 8, 2], ranged: true, role: "Feeds and mends the other flames. Face her first — or don't, and pay for it.", special: "heal", vulnerable: "radiant" },
  brute: { id: "brute", name: "Charred Beam Golem", short: "Golem", sprite: "brute", maxHp: 30, ac: 16, toHit: 5, dice: [1, 10, 3], role: "Heavy hitter. Charred hardwood shrugs off slashing.", resist: "slashing" },
  chief: { id: "chief", name: "The Fire, Made Big", short: "Fire", sprite: "boss", maxHp: 46, ac: 15, toHit: 6, dice: [1, 10, 4], role: "Every unnoticed ember, gathered. It flares when cornered.", special: "boss", resist: "poison" },
};

// ---- Adventure structure -------------------------------------------------------

export const STAGES = [
  { id: "gate", chip: "YARD", title: "The Quiet Mill Yard" },
  { id: "ambush", chip: "GRAIN", title: "Embers in the Grain Store" },
  { id: "shrine", chip: "RIVER", title: "The Low River" },
  { id: "parley", chip: "HARLAN", title: "The Miller Who Noticed" },
  { id: "bridge", chip: "ROUTE", title: "Two Ways Through the Mill" },
  { id: "rest", chip: "WELL", title: "Well & Crate" },
  { id: "vault", chip: "DOOR", title: "The Mill Door" },
  { id: "boss", chip: "FIRE", title: "The Fire, Made Big" },
] as const;

export type StageId = (typeof STAGES)[number]["id"];

export const DESIGN_NOTES: { title: string; why: string; source: string; url: string }[] = [
  {
    title: "Theme: the ones who notice are the ones who decide",
    why: "The mill stopped because the village stopped noticing small signs — an ember in the grain, the miller gone quiet, the river running low — and stopped deciding. So noticing is a mechanic (Wren's Notice options reveal hidden lines and paths), deferring has a visible cost (the fire meter grows and the boss with it), and frightened heroes can act anyway: bravery is acting despite fear, not without it. The mill restarts because someone decided.",
    source: "The adventure's theme, built into its systems",
    url: "https://usecaddie.app/s/the-power-of-invisible-choices",
  },

  {
    title: "Enemy intent, shown before you act",
    why: "Every enemy declares its move at the start of the round — who it will hit and the exact damage range, modifiers included once — so your turn is a plan, not a guess. Guarding or hiding re-aims those intents the same round. Your own attack roll comes after you commit, so the preview shows hit chance, damage and crit ranges first, and a miss refunds any slot, die or dose spent: the action is the cost, never the resource.",
    source: "GMTK — The Power of Video Game HUDs; The Two Types of Random in Game Design",
    url: "https://usecaddie.app/s/the-power-of-video-game-huds",
  },
  {
    title: "The 4 Ps in every fight",
    why: "Priority (shaman or brute first?), Preference (which hero/spell for which enemy), Preservation (slots and potions are finite), Position (front line absorbs melee; the back line is safe from swords, not arrows). No fight has one right answer.",
    source: "GMTK — The 4 'P's of DOOM's Amazing Combat (translated to turn-based)",
    url: "https://usecaddie.app/s/the-4-ps-of-dooms-amazing-combat",
  },
  {
    title: "Synergies, not bigger numbers",
    why: "Trip → prone → advantaged Sneak Attack. Guiding Bolt → glittering target → advantaged finisher. Hex → every blast bites deeper. Depth from combinations you discover, not from more buttons.",
    source: "GMTK — How Synergies Make Slay the Spire Fun",
    url: "https://usecaddie.app/s/how-synergies-make-slay-the-spire-fun",
  },
  {
    title: "Previews before you commit",
    why: "Choices live on a decision keyring docked right under the fight — one key focused, the rest folded in behind it, drag to rotate — so the animation, the nameplates under each sprite, and the decision share one glance instead of three screen heights. The focused key previews as a line in the game chat feed at the bottom of the board — outcomes land there as lines and shift up, fading toward the characters: hit chance, full damage range (Sharpened, Sneak Attack, Hex, Curse and resistances included), crit range and cost against the actual target, before anything is spent — and who it targets is shown by a highlight on that sprite on the board, not by a word label. Inspecting never commits — only choosing the focused target key does.",
    source: "GMTK — The Power of Video Game HUDs (gauges + previews, Three Reads)",
    url: "https://usecaddie.app/s/the-power-of-video-game-huds",
  },
  {
    title: "Pacing: calm, fight, calm, fight",
    why: "Mill yard, grain store, river, Harlan, then a real branch — the burning loft (golem and wraith, strongbox gold) or the mill-race undercroft (hounds and spitters, potion cache, easier if you opened the sluice) — then well, mill door, fire. Intensity swaps every stage, the fire is teased from the first room, and a second run can take the other road.",
    source: "GMTK — How to Keep Players Engaged (Without Being Evil); Boss Keys",
    url: "https://usecaddie.app/s/how-to-keep-players-engaged-without-being",
  },
  {
    title: "Dialogue that remembers",
    why: "Conversations are diamonds, not trees: choices converge, but flags persist — what you noticed, whether you opened the sluice, whether you freed the mill cat all change the boss fight. Some lines only exist for certain classes.",
    source: "GMTK — Anatomy of a Side Quest: Beyond the Beef; The Power of Invisible Choices",
    url: "https://usecaddie.app/s/anatomy-of-a-side-quest-beyond-the-beef",
  },
  {
    title: "Cheap death, honest difficulty",
    why: "Wipe and you retry that exact fight in one tap at the pre-fight checkpoint, with one line naming what killed you — retreating to camp never skips past it. Death costs seconds and one clear lesson, never the run.",
    source: "GMTK — What Makes Celeste's Assist Mode Special; Redesigning Death",
    url: "https://usecaddie.app/s/what-makes-celestes-assist-mode-special",
  },
  {
    title: "Sprites: frame-by-frame, on animation principles",
    why: "Every sprite is animated in real pixel frames at a stepped 8–12 FPS, not bobbed by CSS: idle is a breathing loop (torso drops 1px on the exhale, blink on its own rhythm; flames flicker and shed embers, the fairy hovers), attacks run anticipation crouch → wind-up → smear swing → impact flash and spark → follow-through overshoot → recovery, hurt flashes white and recoils exactly when the attacker's impact lands, casts build glowing motes to a brightest release frame, and down collapses with a dust puff and stays down. The wind-up doubles as a telegraph: you can read a move before it lands. Preview and replay every state from the party sheet.",
    source: "Pixel Overload — The secrets to good Pixel Art animation! (YouTube)",
    url: "https://www.youtube.com/watch?v=J1sFBDQt8J0",
  },
  {
    title: "Animation teachers credited",
    why: "The frame budgets and principles come from a sprite-animation skill distilled from YouTube teachers: Pixel Overload (12 FPS, animate on twos, smears, overshoot), AdamCYounis (breathing idles, feathering, layered attack effects, fire as particles), Penusbmic (three key poses: prep, impact, recovery; impact-spark recipe), MortMort (silhouette-first top-down characters), Saultoons (timing and spacing as weight) and Brandon James Greer (small-sprite readability).",
    source: "AdamCYounis — Pixel Art Class (YouTube channel)",
    url: "https://www.youtube.com/@AdamCYounis",
  },
  {
    title: "Sprite packs researched — and an honest gap",
    why: "Free itch.io packs were researched for a swap: michelclauwaert's Fantasy Dungeon & Adventure 16x16 Mega Pack (Knight/Rogue/Cleric/Mage, fire elemental, imp, lava golem) and Monsters & Creatures pack, Mira Forge and PVFX Foundry effects, and TheTogi's Starter Village. The packs could not be downloaded from the build environment (itch.io's free-download step was unreachable), so no pack art is in the game and none is claimed — the sprites are original pixel grids re-animated to the principles above. Known gaps even with the packs: no Hexblade Warlock (dark-recoloured Mage), no Tempest Cleric (cleric + lightning), no swashbuckler rapier rogue.",
    source: "Fantasy Dungeon & Adventure 16x16 Mega Pack (itch.io)",
    url: "https://michelclauwaertgmailcom.itch.io/fantasy-dungeon-adventure-16x16-top-down-mega-asset-pack",
  },
  {
    title: "Taught by doing",
    why: "The first fight is two weak ember imps with intent on show. Conditions, resources and rests each appear the moment they first matter — no tutorial screen up front.",
    source: "GMTK — Can We Make Better Tutorials for Complex Games?",
    url: "https://usecaddie.app/s/can-we-improve-tutorials-for-complex-games",
  },
];
