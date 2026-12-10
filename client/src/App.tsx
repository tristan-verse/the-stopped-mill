import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api } from "./api";
import { DESIGN_NOTES, ENEMIES, HEROES, STAGES, type Ability, type HeroTemplate } from "./game";
import { ANIMATION_NOTES, Sprite, type SpriteKind, type SpriteState } from "./sprites";

// ---------------------------------------------------------------------------
// State model
// ---------------------------------------------------------------------------

type Row = "front" | "back";

type HeroState = {
  hp: number;
  resource: number; // superiority dice / poison doses / 1st-level (or pact) slots
  slots2?: number; // 2nd-level slots (Mira: 2)
  row: Row;
  conditions: string[]; // hidden | guarding | frightened
  usedOnce: boolean; // Hexblade's Curse (once per adventure)
  windUsed?: boolean; // Second Wind (once per short rest)
  engagedUid?: string | null; // enemy this hero is within 5 ft of (melee)
  acted: boolean;
  moved: boolean;
  pose: SpriteState;
};

type Intent = {
  kind: "attack" | "heal" | "buff" | "toll" | "summon";
  targetHeroId?: string;
  targetEnemyUid?: string;
  dmgMin: number;
  dmgMax: number;
  label: string;
};

type EnemyState = {
  uid: string;
  templateId: string;
  hp: number;
  conditions: string[]; // prone | poisoned | hexed | marked | cursed | blessed
  intent: Intent | null;
  pose: SpriteState;
};

type Checkpoint = {
  heroes: Record<string, HeroState>;
  potions: number;
  gold: number;
  enemyIds: string[];
  enemyHps?: number[]; // post-setup HP (boss fire/water/loud modifiers)
  node: string; // pre-fight node — retreat/retry restore this, never skip past
  afterNode: string;
  stageIdx: number;
  flags: Record<string, boolean>;
  fire: number;
  sharpened: boolean;
};

type GameState = {
  v: 1;
  screen: "camp" | "run";
  partyIds: string[];
  heroes: Record<string, HeroState>;
  stageIdx: number;
  node: string;
  inCombat: boolean;
  awaitingEnemy: boolean;
  enemies: EnemyState[];
  round: number;
  activeHeroId: string | null;
  flags: Record<string, boolean>;
  gold: number;
  potions: number;
  sharpened: boolean;
  fire: number;
  log: string[];
  meta: { runs: number; wins: number };
  runActive?: boolean; // party locked + Continue shown while true
  checkpoint: Checkpoint | null;
  wiped: boolean;
  lastCause: string;
  totalRounds: number;
  countedWin: boolean;
  // Decisions actually made, in order — the ROUTE tree plots only these.
  // Branches not chosen are pruned: they never enter the trail.
  trail?: { stageIdx: number; label: string; tag?: string }[];
};

const freshHero = (t: HeroTemplate): HeroState => ({
  hp: t.maxHp, resource: t.resourceMax, slots2: t.slots2Max ?? 0, row: t.defaultRow,
  conditions: [], usedOnce: false, windUsed: false, engagedUid: null,
  acted: false, moved: false, pose: "idle",
});

function initialState(): GameState {
  const partyIds = ["kael", "wren", "mira"];
  return {
    v: 1, screen: "camp", partyIds,
    heroes: Object.fromEntries(HEROES.map((h) => [h.id, freshHero(h)])),
    stageIdx: 0, node: "gate1", inCombat: false, awaitingEnemy: false,
    enemies: [], round: 1, activeHeroId: null, flags: {},
    gold: 40, potions: 2, sharpened: false, fire: 0,
    log: ["The mill at Millow Creek has stopped. Nobody is looking at it. You are."],
    meta: { runs: 0, wins: 0 }, runActive: false, checkpoint: null,
    wiped: false, lastCause: "", totalRounds: 0, countedWin: false, trail: [],
  };
}

const heroTpl = (id: string): HeroTemplate => HEROES.find((h) => h.id === id) ?? HEROES[0]!;
const enemyTpl = (id: string) => ENEMIES[id] ?? ENEMIES.goblin!;

// Dice -----------------------------------------------------------------------
const d = (sides: number) => 1 + Math.floor(Math.random() * sides);
const rollDice = ([n, sides, bonus]: [number, number, number], crit = false) => {
  let total = bonus;
  const count = crit ? n * 2 : n;
  for (let i = 0; i < count; i++) total += d(sides);
  return total;
};
function rollD20(advantage: boolean, disadvantage = false): { roll: number; crit: boolean; fumble: boolean } {
  const a = d(20);
  const roll = advantage && !disadvantage ? Math.max(a, d(20))
    : disadvantage && !advantage ? Math.min(a, d(20)) : a;
  return { roll, crit: roll === 20, fumble: roll === 1 };
}
function hitChance(toHit: number, ac: number, advantage: boolean, disadvantage = false, critOn = 20): number {
  // Exact: a roll hits if it crits (critOn..20) or meets AC; a natural 1 always misses.
  let hits = 0;
  for (let r = 2; r <= 20; r++) if (r >= critOn || r + toHit >= ac) hits++;
  let p = hits / 20;
  if (advantage && !disadvantage) p = 1 - (1 - p) * (1 - p);
  if (disadvantage && !advantage) p = p * p;
  return Math.round(p * 100);
}

let uidCounter = 0;
const nextUid = () => `e${++uidCounter}-${Math.floor(Math.random() * 1e6)}`;

// ---------------------------------------------------------------------------
// Combat helpers (pure-ish: mutate a cloned draft)
// ---------------------------------------------------------------------------

// Intent damage: ONE formula, used for the badge AND the resolution, so
// modifiers (blessed/poisoned/prone/boss phase) apply exactly once.
// Badges are recomputed whenever conditions change mid-round.
function adjustEnemyDamage(e: EnemyState, raw: number): number {
  const t = enemyTpl(e.templateId);
  let dmg = raw;
  if (e.conditions.includes("blessed")) dmg += 2;
  if (e.conditions.includes("poisoned")) dmg = Math.max(1, dmg - 2);
  if (e.conditions.includes("prone")) dmg = Math.max(1, Math.floor(dmg / 2));
  if (t.special === "boss" && e.hp <= t.maxHp / 2) dmg += 2;
  return dmg;
}

function intentDamageRange(e: EnemyState): [number, number] {
  const [n, sides, bonus] = enemyTpl(e.templateId).dice;
  return [adjustEnemyDamage(e, n + bonus), adjustEnemyDamage(e, n * sides + bonus)];
}

// Boss flare (toll): 2d6, DEX save 13 halves. Enumerate every roll so
// the badge range is exact, post-save range included.
function tollRanges(): { full: [number, number]; saved: [number, number] } {
  const full: number[] = []; const saved: number[] = [];
  for (let raw = 2; raw <= 12; raw++) {
    full.push(raw);
    saved.push(Math.floor(raw / 2));
  }
  return {
    full: [Math.min(...full), Math.max(...full)],
    saved: [Math.min(...saved), Math.max(...saved)],
  };
}

function pickIntentTarget(s: GameState, t: ReturnType<typeof enemyTpl>, excludeId?: string): string | undefined {
  const alive = s.partyIds.filter((id) => (s.heroes[id]?.hp ?? 0) > 0 && id !== excludeId);
  const visible = alive.filter((id) => !s.heroes[id]?.conditions.includes("hidden"));
  const pool0 = visible.length ? visible : alive;
  let pool = pool0;
  if (!t.ranged) {
    const front = pool0.filter((id) => s.heroes[id]?.row === "front");
    if (front.length) pool = front;
    const guarding = pool.filter((id) => s.heroes[id]?.conditions.includes("guarding"));
    if (guarding.length && Math.random() < 0.7) pool = guarding;
  }
  return pool[Math.floor(Math.random() * pool.length)] ?? pool0[0];
}

function attackIntent(s: GameState, e: EnemyState, targetHeroId: string | undefined): Intent {
  const t = enemyTpl(e.templateId);
  const [dmgMin, dmgMax] = intentDamageRange(e);
  const targetName = targetHeroId ? heroTpl(targetHeroId).name : "?";
  return {
    kind: "attack", targetHeroId, dmgMin, dmgMax,
    label: `${t.ranged ? "Shoots" : "Hits"} ${targetName} · ${dmgMin}–${dmgMax}`,
  };
}

// Recompute every badge from current conditions (after poison/prone
// changes) without re-rolling who is targeted.
function refreshIntentLabels(s: GameState) {
  for (const e of s.enemies) {
    if (e.hp <= 0 || !e.intent) continue;
    if (e.intent.kind === "attack") e.intent = attackIntent(s, e, e.intent.targetHeroId);
    if (e.intent.kind === "toll") {
      const { full, saved } = tollRanges();
      e.intent = {
        kind: "toll", dmgMin: full[0], dmgMax: full[1],
        label: `Flare all · DEX 13: ${full[0]}–${full[1]}, half ${saved[0]}–${saved[1]}`,
      };
    }
  }
}

function rollIntents(s: GameState) {
  for (const e of s.enemies) {
    if (e.hp <= 0) { e.intent = null; continue; }
    const t = enemyTpl(e.templateId);
    // Boss phase: summon help in round 2 unless the sprite holds the door.
    if (t.special === "boss" && s.round === 2 && !s.flags.catFreed && !s.flags.bossSummoned) {
      s.flags.bossSummoned = true;
      e.intent = { kind: "summon", dmgMin: 0, dmgMax: 0, label: "Sparks a new ember!" };
      continue;
    }
    // Boss phase: below half, every other round he tolls the bell.
    if (t.special === "boss" && e.hp <= t.maxHp / 2 && s.round % 2 === 0) {
      const { full, saved } = tollRanges();
      e.intent = {
        kind: "toll", dmgMin: full[0], dmgMax: full[1],
        label: `Flare all · DEX 13: ${full[0]}–${full[1]}, half ${saved[0]}–${saved[1]}`,
      };
      continue;
    }
    // Shaman: heal the most hurt ally, else bless the brute, else attack.
    if (t.special === "heal") {
      const hurt = s.enemies.filter((x) => x.hp > 0 && x.uid !== e.uid && x.hp < enemyTpl(x.templateId).maxHp)
        .sort((a, b) => a.hp / enemyTpl(a.templateId).maxHp - b.hp / enemyTpl(b.templateId).maxHp)[0];
      if (hurt && hurt.hp < enemyTpl(hurt.templateId).maxHp * 0.7) {
        e.intent = { kind: "heal", targetEnemyUid: hurt.uid, dmgMin: 4, dmgMax: 11, label: `Heals ${enemyTpl(hurt.templateId).short} · 4–11` };
        continue;
      }
      const brute = s.enemies.find((x) => x.hp > 0 && x.templateId === "brute" && !x.conditions.includes("blessed"));
      if (brute) {
        e.intent = { kind: "buff", targetEnemyUid: brute.uid, dmgMin: 0, dmgMax: 0, label: "Feeds Golem +2 dmg" };
        continue;
      }
    }
    e.intent = attackIntent(s, e, pickIntentTarget(s, t));
  }
}

function startCombat(s: GameState, enemyIds: string[], afterNode: string, enemyHps?: number[]) {
  s.inCombat = true;
  s.awaitingEnemy = false;
  s.wiped = false;
  s.round = 1;
  s.enemies = enemyIds.map((id, i) => ({
    uid: nextUid(), templateId: id, hp: enemyHps?.[i] ?? enemyTpl(id).maxHp,
    conditions: [], intent: null, pose: "idle" as SpriteState,
  }));
  for (const id of s.partyIds) {
    const h = s.heroes[id];
    if (h) { h.acted = false; h.moved = false; h.engagedUid = null; h.conditions = h.conditions.filter((c) => c !== "guarding"); }
  }
  s.activeHeroId = s.partyIds.find((id) => (s.heroes[id]?.hp ?? 0) > 0) ?? null;
  // Checkpoint the PRE-fight state. The node does NOT advance here: victory
  // moves to afterNode, a wipe restores this node. No retreat skip.
  s.checkpoint = {
    heroes: structuredClone(s.heroes), potions: s.potions, gold: s.gold,
    enemyIds, enemyHps: enemyHps ? [...enemyHps] : undefined,
    node: s.node, afterNode, stageIdx: s.stageIdx,
    flags: { ...s.flags }, fire: s.fire, sharpened: s.sharpened,
  };
  rollIntents(s);
  s.log.push(`Round 1 — ${enemyIds.map((id) => enemyTpl(id).name).join(", ")}! Intent is shown above each enemy.`);
}

// After a scene applies post-startCombat setup (boss HP modifiers,
// frightened saves), fold it into the checkpoint so a retry is the same fight.
function syncCheckpoint(s: GameState) {
  if (!s.checkpoint) return;
  s.checkpoint.heroes = structuredClone(s.heroes);
  s.checkpoint.enemyHps = s.enemies.map((e) => e.hp);
  s.checkpoint.flags = { ...s.flags };
  s.checkpoint.fire = s.fire;
}

function advanceActive(s: GameState) {
  const next = s.partyIds.find((id) => (s.heroes[id]?.hp ?? 0) > 0 && !s.heroes[id]?.acted);
  s.activeHeroId = next ?? null;
  if (!next && s.enemies.some((e) => e.hp > 0)) s.awaitingEnemy = true;
}

function checkVictory(s: GameState): boolean {
  if (s.inCombat && s.enemies.length > 0 && s.enemies.every((e) => e.hp <= 0)) {
    s.inCombat = false;
    s.awaitingEnemy = false;
    s.totalRounds += s.round;
    if (s.checkpoint) s.node = s.checkpoint.afterNode;
    for (const id of s.partyIds) { const h = s.heroes[id]; if (h) h.engagedUid = null; }
    s.log.push("Victory! The way is clear.");
    return true;
  }
  return false;
}

// Sneak Attack, the real rule: advantage, OR an ally within 5 ft of the
// target (engaged with that specific enemy), OR Rakish Audacity (Wren duels
// solo: front row, no ally front, one enemy standing). Disadvantage cancels.
function sneakReasonFor(s: GameState, enemy: EnemyState, adv: boolean, disadv: boolean): string | null {
  if (disadv && !adv) return null;
  if (adv && !disadv) return "advantage"; // cancelled advantage doesn't qualify
  const engagedAlly = s.partyIds.find((id) => id !== "wren" && (s.heroes[id]?.hp ?? 0) > 0
    && s.heroes[id]?.row === "front" && s.heroes[id]?.engagedUid === enemy.uid);
  if (engagedAlly) return `${heroTpl(engagedAlly).name} engaged`;
  const wren = s.heroes.wren;
  const soloDuel = wren?.row === "front"
    && s.partyIds.every((id) => id === "wren" || (s.heroes[id]?.hp ?? 0) <= 0 || s.heroes[id]?.row === "back")
    && s.enemies.filter((e) => e.hp > 0).length === 1;
  if (soloDuel) return "Rakish Audacity solo duel";
  return null;
}

// Which slot an ability will spend: 1st-level first, then a 2nd-level upcast.
function slotLevelFor(h: HeroState): 1 | 2 {
  return h.resource > 0 ? 1 : 2;
}
// Dice for an ability at the slot level it will actually spend.
function abilityDice(a: Ability, h: HeroState): [number, number, number] | undefined {
  if (a.kind === "bolt") return slotLevelFor(h) === 2 ? [5, 6, 0] : [4, 6, 0];
  if (a.kind === "thunder") return slotLevelFor(h) === 2 ? [3, 8, 0] : [2, 8, 0];
  return a.dice;
}

// ---------------------------------------------------------------------------
// Scene / dialogue definitions. Choices are diamonds: they converge, but
// flags persist and change later stages.
// ---------------------------------------------------------------------------

type Choice = {
  label: string;
  sub: string;
  tag?: string;
  disabled?: boolean;
  run: (s: GameState) => void;
};

type Scene = {
  speaker: string;
  sprite: SpriteKind;
  text: (s: GameState) => string;
  choices: (s: GameState) => Choice[];
};

const has = (s: GameState, id: string) => s.partyIds.includes(id);
const goStage = (s: GameState, idx: number, node: string) => { s.stageIdx = idx; s.node = node; };
// A short rest recharges once-per-short-rest abilities (Second Wind).
const shortRest = (s: GameState) => { for (const h of Object.values(s.heroes)) h.windUsed = false; };

// The route decision itself, shown directly wherever the player arrives at
// it — no preliminary "choose the route" card that only opens these options.
// `before` carries anything the arrival scene still owes (key, gold).
const routeChoices = (s: GameState, before?: (st: GameState) => void): Choice[] => [
  {
    label: "Through the burning loft", sub: "Beam Golem + Kindling Wraith + Ember Imp · reward: strongbox gold", tag: "Route A",
    run: (st) => { before?.(st); st.flags.routeLoft = true; goStage(st, 4, "bridgeIntro"); st.log.push("Up, into the heat. Face the feeder first — or don't, and pay for it."); },
  },
  {
    label: "Along the mill race", sub: `Smoke Hounds + Spark Spitter${s.flags.waterReady ? ", weakened by the water" : ""} · reward: potion cache`, tag: "Route B",
    run: (st) => { before?.(st); st.flags.routeRace = true; goStage(st, 4, "raceIntro"); st.log.push("Down, into the wet dark under the wheel."); },
  },
];

const SCENES: Record<string, Scene> = {
  gate1: {
    speaker: "Old Tam, who sweeps the mill yard",
    sprite: "tam",
    text: () => "“Wheel's been still three days. River's low, grain smells of ember, and Harlan the miller went quiet — then went missing. Everyone's waiting for someone else to look. Nobody has.”",
    choices: (s) => [
      {
        label: "“What changed, exactly?”", sub: "Ask about the small signs", tag: "Talk",
        run: (st) => { st.flags.knowsSigns = true; st.node = "gate2"; st.log.push("Tam: “Ember in the grain store. Harlan stopped humming. River dropped a hand's width. Small things. We all saw them.”"); },
      },
      ...(has(s, "wren") ? [{
        label: "Notice: scorch marks by the grain store", sub: "Wren sees what the village walked past", tag: "Notice",
        run: (st: GameState) => { st.flags.knowsSigns = true; st.flags.noticedTrail = true; st.node = "gate2"; st.log.push("Wren crouches: fresh scorch marks, and boot prints heading for the loft. Harlan noticed too — and went to look."); },
      }] : []),
      ...(has(s, "mira") ? [{
        label: "Bless the party at the yard shrine", sub: "Mira calls down a small mercy", tag: "Cleric",
        run: (st: GameState) => { st.node = "gate2"; st.log.push("A warm wind off the river. Everyone feels steadier."); for (const id of st.partyIds) { const h = st.heroes[id]; if (h) h.hp = Math.min(heroTpl(id).maxHp, h.hp + 5); } },
      }] : []),
      {
        label: "Wait — surely someone else will handle it (+1 fire)", sub: "Defer the call. The fire grows.", tag: "Defer",
        run: (st) => { st.fire += 1; st.flags.deferredAtGate = true; st.node = "gate2"; st.log.push("You wait. Smoke thickens over the mill roof. Waiting is also a decision — and the fire just made its own."); },
      },
      {
        label: "“We'll look. Now.”", sub: "Decide, and go to the grain store", tag: "Decide",
        run: (st) => goStage(st, 1, "ambushIntro"),
      },
    ],
  },
  gate2: {
    speaker: "Old Tam",
    sprite: "tam",
    text: (s) => s.flags.deferredAtGate
      ? "“You waited, same as us. Look — the smoke's thicker already. Grain store first, and quickly this time: that's where the ember smell is strongest.”"
      : "“Grain store first. That's where the ember smell is strongest. And — thank you. For not waiting.”",
    choices: () => [
      { label: "To the grain store", sub: "Act while it's still small", tag: "Decide", run: (st) => goStage(st, 1, "ambushIntro") },
    ],
  },
  ambushIntro: {
    speaker: "The Grain Store",
    sprite: "flame",
    text: () => "Inside: sacks of grain, and embers that have learned to walk. Two ember imps skitter between the sacks, setting small fires and giggling. Their intent badges show exactly what they'll do — plan around it.",
    choices: () => [
      { label: "Fight the embers!", sub: "Small warnings, made visible", tag: "Combat", run: (st) => startCombat(st, ["goblin", "archer"], "ambushDone") },
    ],
  },
  ambushDone: {
    speaker: "The Grain Store",
    sprite: "bell",
    text: (s) => `The imps gutter out. You stamp the last sparks and find 18 gold in the mill's petty-cash tin — Harlan would want it spent on fixing this.${s.flags.noticedTrail ? " Wren's boot prints lead on, toward the river sluice." : ""}`,
    choices: () => [
      { label: "Pocket the gold, press on", sub: "+18 gold", tag: "Loot", run: (st) => { st.gold += 18; goStage(st, 2, "shrine"); } },
    ],
  },
  shrine: {
    speaker: "The Low River",
    sprite: "bell",
    text: () => "The river runs a hand's width low, and the sluice gate is jammed with debris. Open it, and water reaches the mill race again. Leave it, and the mill stays dry — and flammable.",
    choices: (s) => [
      {
        label: "Clear the sluice, open the gate", sub: "Water to the mill race. The fire will hate it.", tag: "Decide",
        run: (st) => { st.flags.waterReady = true; st.node = "shrineAfter"; st.log.push("Debris hauled clear, gate cranked open. The river remembers its job and hurries toward the mill."); },
      },
      ...(has(s, "wren") ? [{
        label: "Notice: a dropped lantern in the mud", sub: "Harlan's. He came this way, in the dark.", tag: "Notice",
        run: (st: GameState) => { st.flags.knowsSigns = true; st.flags.foundLantern = true; st.node = "shrineAfter"; st.log.push("Wren lifts Harlan's lantern from the mud and lights it. He noticed the signs days ago and went looking alone. The lantern's steady light will hold fear off when you face the fire."); },
      }] : []),
      {
        label: "Leave the sluice for later (+1 fire)", sub: "Defer. The fire grows.", tag: "Defer",
        run: (st) => { st.fire += 1; st.node = "shrineAfter"; st.log.push("Later. The word the whole village used. Smoke rises thicker behind you."); },
      },
    ],
  },
  shrineAfter: {
    speaker: "The Mill Annex",
    sprite: "tam",
    text: () => "From the annex loft comes a cough, then a voice: “Hello? Mind the beam — it's holding the roof and most of me.” Harlan. Alive. He went to look, and the looking trapped him.",
    choices: () => [
      { label: "Climb to Harlan", sub: "The miller who noticed", tag: "Talk", run: (st) => goStage(st, 3, "parley") },
    ],
  },
  parley: {
    speaker: "Harlan, the miller",
    sprite: "tam",
    text: () => "“I saw the ember in the grain on Tuesday. Told myself someone would deal with it. By Thursday I was dealing with it alone, under a beam, like a fool.” He coughs. “It's in the mill now. Growing. It feeds on being ignored, I swear it.”",
    choices: (s) => [
      ...(s.flags.knowsSigns ? [{
        label: "“We saw the signs too. Tell us about the fire.”", sub: "Use what you noticed", tag: "Evidence",
        run: (st: GameState) => { st.flags.hasKey = true; st.flags.heartKnown = true; st.node = "parleyWon"; st.log.push("Harlan presses the mill key into your hand. “Its heart is the old grindstone in the wheel pit — crack that and it starves. Knowing where to hit is worth real damage when you face it.”"); },
      }] : []),
      ...(has(s, "kael") ? [{
        label: "Lift the beam off him", sub: "Kael makes the call with his shoulders — Harlan walks away unhurt", tag: "Fighter",
        run: (st: GameState) => { st.flags.hasKey = true; st.flags.harlanUnhurt = true; st.potions += 1; st.node = "parleyWon"; st.log.push("The beam rises. Harlan stands, unhurt, and presses the mill key and his own healing potion into your hands. “Wheel pit. Its heart. Go.” (+1 potion)"); },
      }] : []),
      ...(has(s, "wren") ? [{
        label: "Notice: the loft hatch nobody uses", sub: "A hidden path in — remember it for the mill door", tag: "Notice",
        run: (st: GameState) => { st.flags.hasKey = true; st.flags.hatchKnown = true; st.node = "parleyWon"; st.log.push("Wren finds the old loft hatch, drops in behind the beam, and levers Harlan free. The hatch runs through to above the wheel pit — a way in that catches the fire unawares. He gives you the mill key, astonished anyone looked."); },
      }] : []),
      {
        label: "Drive off the smoke hounds first", sub: "Fight now; Harlan stays trapped meanwhile, but the annex strongbox is unguarded", tag: "Combat",
        run: (st) => startCombat(st, ["goblin", "wolf"], "parleyFought"),
      },
    ],
  },
  parleyWon: {
    speaker: "Harlan",
    sprite: "tam",
    text: (s) => `“Two ways through to the wheel pit. Up through the burning loft — a kindling wraith feeding the flames and something made of charred beams, and my strongbox still up there. Or along the mill race undercroft — smoke hounds and spitters in the wet dark, and the sluice cache. Your call. Decide it, don't drift it.”${s.flags.heartKnown ? " He taps the key. “Grindstone heart. Remember.”" : ""}${s.flags.harlanUnhurt ? " He rolls his shoulders, whole and grateful." : ""}${s.flags.hatchKnown ? " “And that hatch of yours — it drops you right above the pit.”" : ""}`,
    choices: (s) => routeChoices(s),
  },
  parleyFought: {
    speaker: "The Annex",
    sprite: "bell",
    text: () => "The smoke hounds scatter. You lever Harlan free — bruised from waiting under the beam — and take the annex strongbox he points at: 14 gold. He presses the mill key into your hand. “Wheel pit,” he rasps. “Loft above, mill race below. Pick one and go.”",
    choices: (s) => routeChoices(s, (st) => { st.flags.hasKey = true; st.gold += 14; }),
  },
  // Kept only so a save already sitting on this node still resolves; new
  // arrivals get routeChoices directly on the Harlan scenes above.
  routeChoice: {
    speaker: "Two Ways Through the Mill",
    sprite: "bell",
    text: (s) => `Above: the burning loft, where the wraith feeds the golem and Harlan's strongbox waits. Below: the mill-race undercroft, ${s.flags.waterReady ? "running cold and fast since you opened the sluice — the things down there are half-drowned already" : "dry as tinder since the sluice stayed shut"}, with the sluice cache of potions. Both roads reach the well. They are not the same road.`,
    choices: (s) => routeChoices(s),
  },
  raceIntro: {
    speaker: "The Mill-Race Undercroft",
    sprite: "wolf",
    text: (s) => s.flags.waterReady
      ? "Cold water hurries past your boots — your decision at the sluice, still working. Two smoke hounds paddle and snarl, half-drowned, and a spark spitter clings to the dry beam above."
      : "The race is dry and the undercroft is all ash and echo. Two smoke hounds circle in the dark and a spark spitter watches from the beam. The sluice would have helped here.",
    choices: (s) => [
      {
        label: "Fight through the undercroft", sub: s.flags.waterReady ? "The water already hurt them" : "Full-strength hounds", tag: "Combat",
        run: (st) => {
          startCombat(st, ["wolf", "archer", "wolf"], "raceDone");
          if (st.flags.waterReady) {
            for (const e of st.enemies) if (e.templateId === "wolf") e.hp = Math.max(1, e.hp - 4);
            st.log.push("The opened sluice pays off: the hounds start half-drowned (−4 HP each).");
            syncCheckpoint(st);
          }
        },
      },
    ],
  },
  raceDone: {
    speaker: "The Sluice Cache",
    sprite: "bell",
    text: () => "The undercroft clears. In the sluice cache: two stoppered healing potions Harlan kept for exactly this kind of day, and a dry stair up to the yard well.",
    choices: () => [
      { label: "Take the potions, up to the well", sub: "+2 potions", tag: "Loot", run: (st) => { st.potions += 2; goStage(st, 5, "restCage"); } },
    ],
  },
  bridgeIntro: {
    speaker: "The Burning Loft",
    sprite: "smoke",
    text: () => "A kindling wraith drifts between the beams, feeding every flame it touches. A charred beam golem blocks the stairs, and an ember imp dances at its feet. Who dies first is your call — there's no single right answer.",
    choices: () => [
      { label: "Fight for the loft", sub: "Beam Golem + Kindling Wraith + Ember Imp", tag: "Combat", run: (st) => startCombat(st, ["brute", "shaman", "goblin"], "bridgeDone") },
    ],
  },
  bridgeDone: {
    speaker: "The Mill Yard Well",
    sprite: "cat",
    text: () => "The loft is yours, and Harlan's strongbox with it: 24 gold. Below, by the well, someone has left a crate — and inside it, the mill cat, watching you very quietly. Small thing. Easy to walk past. That's how this started.",
    choices: () => [
      { label: "Take the strongbox, stop at the well", sub: "+24 gold · rest, reward, and a small decision", tag: "Rest", run: (st) => { st.gold += 24; goStage(st, 5, "restCage"); } },
    ],
  },
  restCage: {
    speaker: "Well & Crate",
    sprite: "cat",
    text: () => "The mill cat doesn't beg. She just watches, the way small things watch big things decide. The crate latch is rusted but simple.",
    choices: () => [
      {
        label: "Open the crate", sub: "No reward promised", tag: "Free",
        run: (st) => { st.flags.catFreed = true; st.node = "restBoon"; st.log.push("The cat bolts — then stops at the mill door, yowling at something inside, and scratches the side hatch open. She'll keep the embers from gathering."); },
      },
      {
        label: "Leave her — bigger problems (+1 fire)", sub: "Defer the small thing. The fire grows.", tag: "Defer",
        run: (st) => { st.fire += 1; st.node = "restBoon"; st.log.push("Bigger problems. The village said that too. The smoke thickens."); },
      },
    ],
  },
  restBoon: {
    speaker: "Short Rest",
    sprite: "bell",
    text: () => "A short rest at the well — decided, not drifted into. Second Wind recharges. Pick one more way to spend it. Preservation is a decision too.",
    choices: () => [
      {
        label: "Tend wounds", sub: "Everyone heals 1d8+2 (Hit Dice)", tag: "Heal",
        run: (st) => { shortRest(st); st.flags.restHeal = true; for (const id of st.partyIds) { const h = st.heroes[id]; if (h) h.hp = Math.min(heroTpl(id).maxHp, h.hp + rollDice([1, 8, 2])); } st.node = "restDone"; st.log.push("Bandages, well water, breathing. The party looks human again."); },
      },
      {
        label: "Recover resources", sub: "Restore 2 slots / dice / doses each (Mira: 1st-level first)", tag: "Slots",
        run: (st) => { shortRest(st); st.flags.restSlots = true; for (const id of st.partyIds) { const h = st.heroes[id]; if (!h) continue; let back = 2; const room = heroTpl(id).resourceMax - h.resource; const add = Math.min(room, back); h.resource += add; back -= add; if (back > 0 && (heroTpl(id).slots2Max ?? 0) > 0) h.slots2 = Math.min(heroTpl(id).slots2Max ?? 0, (h.slots2 ?? 0) + back); } st.node = "restDone"; st.log.push("Prayer, whetstone, meditation. Resources recover."); },
      },
      {
        label: "Sharpen & stock up", sub: "+1 damage for the party, +1 potion", tag: "Gear",
        run: (st) => { shortRest(st); st.flags.restGear = true; st.sharpened = true; st.potions += 1; st.node = "restDone"; st.log.push("Edges honed, flasks filled. The next fight will feel it."); },
      },
    ],
  },
  restDone: {
    speaker: "The Mill Door",
    sprite: "flame",
    text: (s) => `The mill door, hot to the touch. Through the grate: the great wheel, still — and in the wheel pit, the fire, made big, wearing all the days nobody looked at it.${s.flags.catFreed ? " The cat sits by the side hatch, tail lashing." : ""}`,
    choices: () => [
      { label: "To the mill door", sub: "The boss, teased since the yard", tag: "Decide", run: (st) => goStage(st, 6, "vault") },
    ],
  },
  vault: {
    speaker: "The Mill Door",
    sprite: "bell",
    text: (s) => s.flags.hasKey
      ? "Harlan's key fits the great lock. Beyond the door: the wheel pit, and the fire. Last calm moment — spend it well."
      : "The great lock has no keyhole on this side. You'll have to make an entrance.",
    choices: (s) => [
      ...(s.flags.hasKey ? [{
        label: "Turn the key, walk in ready", sub: "Decided. Together. Now.", tag: "Key",
        run: (st: GameState) => { st.flags.quietEntry = true; goStage(st, 7, "bossIntro"); },
      }] : []),
      ...(s.flags.hatchKnown ? [{
        label: "Use the loft hatch Wren found", sub: "Drop in above the pit — the fire starts marked and unaware", tag: "Hatch",
        run: (st: GameState) => { st.flags.quietEntry = true; st.flags.hatchEntry = true; st.log.push("Through Harlan's hatch, silent above the wheel pit. The fire hasn't noticed you. Noticing first is the whole game."); goStage(st, 7, "bossIntro"); },
      }] : has(s, "wren") ? [{
        label: "Notice: the side hatch, ajar", sub: "The hidden path, earned by looking", tag: "Notice",
        run: (st: GameState) => { st.flags.quietEntry = true; st.log.push("Wren slips the hatch. The party enters unseen, above the wheel pit."); goStage(st, 7, "bossIntro"); },
      }] : []),
      {
        label: "Force the door", sub: "Loud, and the draught feeds it (+10 HP)", tag: "Force",
        run: (st) => { st.flags.loudEntry = true; goStage(st, 7, "bossIntro"); },
      },
      {
        label: "Wait for the fire to burn itself out (+1 fire)", sub: "It won't. The fire grows.", tag: "Defer",
        run: (st) => { st.fire += 1; st.log.push("It does not burn itself out. It grows teeth. You go in anyway — later than you could have."); goStage(st, 7, "bossIntro"); },
      },
    ],
  },
  bossIntro: {
    speaker: "The Fire, Made Big",
    sprite: "flame",
    text: (s) => `It stands in the wheel pit taller than the wheel: every unnoticed ember, every deferred day, gathered into one shape. Your hands shake. That's allowed. Bravery is acting anyway.${s.flags.waterReady ? " Behind it, the mill race runs full and cold." : " The mill race is dry."}${s.flags.catFreed ? " At the hatch, the cat yowls defiance — no embers will gather to help it." : ""}${s.flags.foundLantern ? " Harlan's lantern burns steady in Wren's hand." : ""}${s.flags.heartKnown ? " You know where its heart is: the grindstone." : ""}${s.flags.hatchEntry ? " It has not noticed you yet." : ""}${s.fire > 0 ? ` It grew while you waited (${s.fire}×).` : ""}`,
    choices: () => [
      {
        label: "Face it anyway", sub: "Frightened is a condition, not a verdict", tag: "Boss",
        run: (st) => {
          startCombat(st, ["chief"], "bossDone");
          const boss = st.enemies[0];
          if (boss) {
            if (st.flags.loudEntry) boss.hp += 10;
            boss.hp += st.fire * 4;
            if (st.flags.waterReady) boss.hp = Math.max(10, boss.hp - 8);
            if (st.flags.heartKnown) { boss.hp = Math.max(10, boss.hp - 6); st.log.push("You know its heart. Every plan starts at the grindstone (−6 HP)."); }
            if (st.flags.hatchEntry && !boss.conditions.includes("marked")) { boss.conditions.push("marked"); st.log.push("From the hatch, the fire is marked and unaware — the first attack on it has advantage."); }
          }
          for (const id of st.partyIds) {
            const h = st.heroes[id];
            if (!h || h.hp <= 0) continue;
            const wisMod = Math.floor((heroTpl(id).stats.WIS - 10) / 2);
            if (st.flags.foundLantern) { st.log.push(`Harlan's lantern holds the fear off ${heroTpl(id).name}.`); continue; }
            if (d(20) + wisMod < 12 && !h.conditions.includes("frightened")) {
              h.conditions.push("frightened");
              st.log.push(`${heroTpl(id).name} is frightened — attacks at disadvantage until they act anyway.`);
            }
          }
          syncCheckpoint(st);
        },
      },
    ],
  },
  bossDone: {
    speaker: "The Wheel Pit",
    sprite: "bell",
    text: () => "The fire collapses into embers, then ash, then a smell of rain. Harlan limps in, looks at the wheel, and puts his shoulder to it. It groans — and turns.",
    choices: () => [
      {
        label: "Help him turn the wheel", sub: "End the adventure", tag: "End",
        run: (st) => { st.node = "ending"; st.runActive = false; if (!st.countedWin) { st.countedWin = true; st.meta.wins += 1; } },
      },
    ],
  },
  ending: {
    speaker: "Millow Creek, evening",
    sprite: "tam",
    text: (s) => `The mill restarts because someone decided to act. Tam sweeps the yard and, this time, mentions the loose step he's been meaning to fix. Harlan hums again. The village is noticing small things out loud — embers, water levels, each other.${s.flags.catFreed ? " The mill cat supervises from the warmest stone." : ""}${s.fire === 0 ? " And you never once waited for someone else." : ""}`,
    choices: () => [
      { label: "Back to camp", sub: "New party, new run — the mill remembers being noticed", tag: "Camp", run: (st) => { st.screen = "camp"; } },
    ],
  },
};

// One-line recap for a completed stage chip.
function stageRecap(s: GameState, i: number): string {
  const f = s.flags;
  switch (i) {
    case 0: return f.deferredAtGate ? "Yard: you waited once, and the fire grew. Then you decided."
      : f.noticedTrail ? "Yard: Wren noticed the scorch marks the village walked past."
      : "Yard: Tam told you the small signs, and you decided to look.";
    case 1: return "Grain: the ember imps guttered out; 18 gold from the petty-cash tin.";
    case 2: return f.waterReady ? "River: you opened the sluice — water runs to the mill race."
      : f.foundLantern ? "River: Wren found Harlan's lantern; its light holds fear off."
      : "River: the sluice stayed shut, and the fire grew.";
    case 3: return f.heartKnown ? "Harlan: freed with evidence — he told you the fire's grindstone heart."
      : f.harlanUnhurt ? "Harlan: Kael lifted the beam; Harlan walked away unhurt, potion in your pack."
      : f.hatchKnown ? "Harlan: Wren found the loft hatch and levered him free."
      : "Harlan: freed after the hound fight, bruised, strongbox gold in hand.";
    case 4: return f.routeRace ? "Route: through the mill-race undercroft — potion cache claimed."
      : "Route: through the burning loft — wraith, golem, and the strongbox.";
    case 5: return `${f.catFreed ? "Well: the mill cat runs free and guards the hatch" : "Well: the cat stayed in her crate"}; short rest spent ${f.restHeal ? "tending wounds" : f.restSlots ? "recovering resources" : f.restGear ? "sharpening and stocking up" : "breathing"}.`;
    case 6: return f.hatchEntry ? "Door: in through the loft hatch, unnoticed."
      : f.loudEntry ? "Door: forced, loud, and the draught fed the fire."
      : "Door: Harlan's key turned, and you walked in ready.";
    default: return "Fire: the mill wheel turns again because someone decided.";
  }
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

type Sheet = "party" | "route" | "inventory" | "settings" | "log" | "notes" | "help" | null;
type Floater = { id: number; text: string; kind: "dmg" | "heal" | "miss" | "info" };

export function App() {
  const [state, setState] = useState<GameState>(initialState);
  const [loaded, setLoaded] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [selectedAbility, setSelectedAbility] = useState<string | null>(null);
  const [focusedAbilityId, setFocusedAbilityId] = useState<string | null>(null);
  const [focusedTargetKey, setFocusedTargetKey] = useState<string | null>(null);
  const [focusedChoiceLabel, setFocusedChoiceLabel] = useState<string | null>(null);
  const [inspectHero, setInspectHero] = useState<string | null>(null);
  const [posePreview, setPosePreview] = useState<SpriteState>("idle");
  const [floaters, setFloaters] = useState<Floater[]>([]);
  const [busy, setBusy] = useState(false);
  const autoEnemyRef = useRef(false);
  const [recap, setRecap] = useState<string | null>(null);
  // Where the player dragged the floating tab stack (null = right edge).
  // UI placement only — kept out of the game save.
  const [tabPos, setTabPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localStorage.getItem("dd-tab-stack-pos");
      if (raw) {
        const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
        if (typeof p.x === "number" && typeof p.y === "number") return { x: p.x, y: p.y };
      }
    } catch { /* storage unavailable — default spot */ }
    return null;
  });
  useEffect(() => {
    try {
      if (tabPos) localStorage.setItem("dd-tab-stack-pos", JSON.stringify(tabPos));
    } catch { /* placement just won't persist */ }
  }, [tabPos]);
  // Which thumb the camp action row is built for: the most-used button
  // sits nearest it, the rest taper outwards by frequency. UI preference
  // only — kept out of the game save, like the stack position.
  const [handedness, setHandedness] = useState<"right" | "left">(() => {
    try {
      return localStorage.getItem("dd-handedness") === "left" ? "left" : "right";
    } catch { return "right"; }
  });
  useEffect(() => {
    try { localStorage.setItem("dd-handedness", handedness); } catch { /* won't persist */ }
  }, [handedness]);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Game chat feed (inside the board card): pinned to the newest line
  // until the player scrolls up to review earlier ones.
  const chatRef = useRef<HTMLDivElement | null>(null);
  const chatPinnedRef = useRef(true);

  const saveQuery = useQuery({ queryKey: ["save"], queryFn: () => api.getSave({}) });
  const putSave = useMutation({ mutationFn: (s: string) => api.putSave({ state: s }), onError: () => {} });

  useEffect(() => {
    if (saveQuery.data && !loaded) {
      try {
        const parsed = JSON.parse(saveQuery.data.state ?? "null") as GameState | null;
        if (parsed && parsed.v === 1) {
          const merged = { ...initialState(), ...parsed };
          // Story mode is gone: drop the legacy flag and recompute any
          // intent badges saved at its reduced damage.
          delete (merged as { assist?: boolean }).assist;
          refreshIntentLabels(merged);
          // Migrate older saves: fill new hero fields, infer run-in-progress.
          for (const t of HEROES) {
            const h = merged.heroes[t.id];
            if (h) {
              if (h.slots2 === undefined) h.slots2 = t.slots2Max ?? 0;
              if (h.windUsed === undefined) h.windUsed = false;
              if (h.engagedUid === undefined) h.engagedUid = null;
            }
          }
          if (parsed.runActive === undefined) {
            merged.runActive = merged.meta.runs > 0 && merged.node !== "ending"
              && (merged.stageIdx > 0 || merged.inCombat || merged.node !== "gate1");
          }
          setState(merged);
        }
      } catch { /* fresh start */ }
      setLoaded(true);
    }
  }, [saveQuery.data, loaded]);

  useEffect(() => {
    if (!loaded) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => putSave.mutate(JSON.stringify(state)), 500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, loaded]);

  const update = (fn: (s: GameState) => void) => {
    setState((prev) => {
      const draft = structuredClone(prev);
      fn(draft);
      return draft;
    });
  };

  const float = (text: string, kind: Floater["kind"]) => {
    const id = Date.now() + Math.random();
    setFloaters((f) => [...f.slice(-3), { id, text, kind }]);
    setTimeout(() => setFloaters((f) => f.filter((x) => x.id !== id)), 1200);
  };

  const clearPosesLater = () => {
    setTimeout(() => update((s) => {
      for (const h of Object.values(s.heroes)) if (h.pose !== "down") h.pose = "idle";
      for (const e of s.enemies) if (e.hp > 0) e.pose = "idle";
    }), 950);
  };

  // ---- run lifecycle -------------------------------------------------------
  const startRun = () => update((s) => {
    const meta = s.meta; const partyIds = s.partyIds;
    Object.assign(s, initialState(), { meta, partyIds });
    s.meta.runs += 1;
    s.runActive = true;
    s.screen = "run";
    s.log = ["The mill at Millow Creek has stopped. Nobody is looking at it. You are."];
  });

  const toggleParty = (id: string) => update((s) => {
    if (s.runActive) return; // party is locked while a run is in progress
    if (s.partyIds.includes(id)) {
      if (s.partyIds.length > 2) s.partyIds = s.partyIds.filter((x) => x !== id);
    } else if (s.partyIds.length < 3) {
      s.partyIds = [...s.partyIds, id];
    }
  });

  // ---- combat resolution ---------------------------------------------------
  const activeHero = state.activeHeroId ? heroTpl(state.activeHeroId) : null;
  const activeState = state.activeHeroId ? state.heroes[state.activeHeroId] : null;
  const ability: Ability | null = useMemo(
    () => activeHero?.abilities.find((a) => a.id === selectedAbility) ?? null,
    [activeHero, selectedAbility],
  );

  const abilityUsable = (a: Ability): { ok: boolean; why: string } => {
    if (!activeState || !activeHero) return { ok: false, why: "" };
    if (a.melee && activeState.row === "back") return { ok: false, why: "Melee needs the front row" };
    if (a.cost === "slot" && activeState.resource <= 0 && (activeState.slots2 ?? 0) <= 0) return { ok: false, why: "No slots left" };
    if (a.cost === "die" && activeState.resource <= 0) return { ok: false, why: "No dice left" };
    if (a.cost === "poison" && activeState.resource <= 0) return { ok: false, why: "No poison left" };
    if (a.cost === "potion" && state.potions <= 0) return { ok: false, why: "No potions left" };
    if (a.cost === "once" && activeState.usedOnce) return { ok: false, why: "Already used" };
    if (a.cost === "wind" && activeState.windUsed) return { ok: false, why: "Recharges at a short rest" };
    return { ok: true, why: "" };
  };

  const advantageFor = (heroId: string, enemy: EnemyState, a: Ability): boolean => {
    const h = state.heroes[heroId];
    if (h?.conditions.includes("hidden")) return true;
    if (enemy.conditions.includes("marked")) return true;
    if (a.melee && enemy.conditions.includes("prone")) return true;
    return false;
  };

  const sneakReason = (enemy: EnemyState, adv: boolean, disadv: boolean): string | null =>
    sneakReasonFor(state, enemy, adv, disadv);

  // Full preview: every modifier that will actually apply, crit range too.
  const damagePreview = (a: Ability, e: EnemyState): string => {
    const et = enemyTpl(e.templateId);
    if (a.kind === "hex") return "always lands · your hits on it +1d6 necrotic";
    if (a.kind === "curse") return "always lands · +2 dmg vs it, crit 19–20, heal 5 if it dies cursed";
    if (!activeHero || !activeState || a.toHit === undefined) return "always lands";
    const adv = advantageFor(activeHero.id, e, a);
    const frightened = activeState.conditions.includes("frightened");
    const cursedTarget = activeHero.id === "sable" && e.conditions.includes("cursed");
    const critOn = cursedTarget ? 19 : 20;
    const dice = abilityDice(a, activeState) ?? a.dice ?? [0, 0, 0];
    const parts: string[] = [];
    let min = dice[0] + dice[2];
    let max = dice[0] * dice[1] + dice[2];
    let critMin = dice[0] * 2 + dice[2];
    let critMax = dice[0] * 2 * dice[1] + dice[2];
    const sneak = activeHero.id === "wren" && (a.kind === "attack" || a.kind === "poison")
      ? sneakReason(e, adv, frightened) : null;
    if (sneak) {
      min += 2; max += 12; critMin += 4; critMax += 24;
      parts.push(`Sneak +2d6 (${sneak})`);
    } else if (activeHero.id === "wren" && (a.kind === "attack" || a.kind === "poison")) {
      parts.push("no Sneak — need advantage, engaged ally, or solo duel");
    }
    if (activeHero.id === "sable" && e.conditions.includes("hexed")) {
      min += 1; max += 6; critMin += 2; critMax += 12;
      parts.push("Hex +1d6");
    }
    if (cursedTarget) { min += 2; max += 2; critMin += 2; critMax += 2; parts.push("Curse +2"); }
    if (state.sharpened) { min += 1; max += 1; critMin += 1; critMax += 1; parts.push("Sharpened +1"); }
    const adjust = (v: number) => et.resist === a.damageType ? Math.max(1, Math.floor(v / 2))
      : et.vulnerable === a.damageType ? Math.ceil(v * 1.5) : v;
    if (et.resist === a.damageType) parts.push(`resists ${a.damageType} (halved)`);
    if (et.vulnerable === a.damageType) parts.push(`vulnerable to ${a.damageType}`);
    const slotNote = a.cost === "slot" ? ` · spends ${slotLevelFor(activeState) === 2 ? "2nd" : "1st"}-level slot` : "";
    return `${hitChance(a.toHit, et.ac, adv, frightened, critOn)}% to hit${adv && !frightened ? " (adv)" : frightened && !adv ? " (frightened)" : ""} · ${adjust(min)}–${adjust(max)} ${a.damageType ?? ""} (crit ${critOn === 19 ? "19–20: " : ""}${adjust(critMin)}–${adjust(critMax)})${parts.length ? ` · ${parts.join(" · ")}` : ""}${slotNote}`;
  };

  const thunderPreview = (): string => {
    if (!activeState) return "";
    const up = slotLevelFor(activeState) === 2;
    const lo = up ? 3 : 2; const hi = up ? 24 : 16;
    const sharp = state.sharpened ? 1 : 0;
    return `CON save 13 — half on success, no prone · ${lo + sharp}–${hi + sharp} thunder to every enemy (saved: ${Math.floor(lo / 2) + sharp}–${Math.floor(hi / 2) + sharp})${sharp ? " · Sharpened +1" : ""} · spends ${up ? "2nd" : "1st"}-level slot`;
  };

  function resolveAbility(targetEnemyUid?: string, targetHeroId?: string) {
    if (!ability || !activeHero || !activeState || busy) return;
    const a = ability;
    const heroId = activeHero.id;
    let floater: Floater | null = null;
    update((s) => {
      const hero = s.heroes[heroId];
      if (!hero) return;
      const tpl = heroTpl(heroId);
      hero.pose = a.kind === "cure" || a.kind === "potion" || a.kind === "secondWind" ? "cast" : "attack";
      const spentSlot = a.cost === "slot" ? slotLevelFor(hero) : 0;
      if (a.cost === "slot") { if (spentSlot === 2) hero.slots2 = (hero.slots2 ?? 0) - 1; else hero.resource -= 1; }
      if (a.cost === "die" || a.cost === "poison") hero.resource -= 1;
      if (a.cost === "potion") s.potions -= 1;
      if (a.cost === "once") hero.usedOnce = true;
      if (a.cost === "wind") hero.windUsed = true;
      // A miss refunds the spent slot/die/dose: the action is the cost.
      const refund = () => {
        if (a.cost === "slot") { if (spentSlot === 2) hero.slots2 = (hero.slots2 ?? 0) + 1; else hero.resource += 1; }
        if (a.cost === "die" || a.cost === "poison") hero.resource += 1;
      };
      const wasHidden = hero.conditions.includes("hidden");
      hero.conditions = hero.conditions.filter((c) => c !== "hidden");

      const damageEnemy = (e: EnemyState, amount: number, type: string) => {
        const et = enemyTpl(e.templateId);
        let dmg = amount + (s.sharpened ? 1 : 0);
        if (et.resist === type) { dmg = Math.max(1, Math.floor(dmg / 2)); s.log.push(`${et.name} resists ${type} — halved.`); }
        if (et.vulnerable === type) { dmg = Math.ceil(dmg * 1.5); s.log.push(`${et.name} is vulnerable to ${type}!`); }
        e.hp -= dmg;
        e.pose = e.hp <= 0 ? "down" : "hurt";
        floater = { id: 0, text: `−${dmg}`, kind: "dmg" };
        if (e.hp <= 0) {
          s.log.push(`${et.name} is down!`);
          if (e.conditions.includes("cursed") && s.heroes.sable) {
            s.heroes.sable.hp = Math.min(heroTpl("sable").maxHp, s.heroes.sable.hp + 5);
            s.log.push("The curse feeds Sable (+5 HP).");
          }
        }
        return dmg;
      };

      const target = targetEnemyUid ? s.enemies.find((e) => e.uid === targetEnemyUid) : undefined;

      if (a.kind === "guard") {
        hero.conditions.push("guarding");
        if (hero.row === "front") {
          // Taunt applies THIS round: melee intents re-aim at the guarder.
          let drawn = 0;
          for (const e of s.enemies) {
            if (e.hp > 0 && e.intent?.kind === "attack" && !enemyTpl(e.templateId).ranged
              && e.intent.targetHeroId !== heroId) {
              e.intent = attackIntent(s, e, heroId);
              drawn++;
            }
          }
          s.log.push(`${tpl.name} guards (+3 AC)${drawn ? ` and draws ${drawn} melee intent${drawn > 1 ? "s" : ""} onto themselves this round` : ""}.`);
        } else {
          s.log.push(`${tpl.name} guards (+3 AC). From the back row the taunt can't draw melee — step front to pull intent.`);
        }
        floater = { id: 0, text: "Guard", kind: "info" };
      } else if (a.kind === "hide") {
        hero.conditions.push("hidden");
        // Intents targeting the hidden hero re-roll onto someone visible,
        // this round — the badge never promises a hit that can't land.
        let shaken = 0;
        for (const e of s.enemies) {
          if (e.hp > 0 && e.intent?.kind === "attack" && e.intent.targetHeroId === heroId) {
            const next = pickIntentTarget(s, enemyTpl(e.templateId), heroId);
            e.intent = next ? attackIntent(s, e, next) : null;
            shaken++;
          }
        }
        s.log.push(`${tpl.name} vanishes into the reeds. Next attack has advantage.${shaken ? ` ${shaken} intent${shaken > 1 ? "s lose" : " loses"} track and re-aims.` : ""}`);
        floater = { id: 0, text: "Hidden", kind: "info" };
      } else if (a.kind === "secondWind") {
        const heal = rollDice([1, 10, 3]);
        hero.hp = Math.min(tpl.maxHp, hero.hp + heal);
        s.log.push(`${tpl.name} catches a second wind (+${heal} HP).`);
        floater = { id: 0, text: `+${heal}`, kind: "heal" };
      } else if (a.kind === "cure" || a.kind === "potion") {
        const allyId = targetHeroId ?? heroId;
        const ally = s.heroes[allyId];
        if (ally) {
          const heal = a.kind === "cure" ? rollDice(spentSlot === 2 ? [2, 8, 3] : [1, 8, 3]) : rollDice([2, 4, 2]);
          ally.hp = Math.min(heroTpl(allyId).maxHp, ally.hp + heal);
          if (ally.pose === "down") ally.pose = "idle";
          s.log.push(`${tpl.name} ${a.kind === "cure" ? "casts Cure Wounds on" : "pours a potion for"} ${heroTpl(allyId).name} (+${heal} HP).`);
          floater = { id: 0, text: `+${heal}`, kind: "heal" };
        }
      } else if (a.kind === "hex" && target) {
        target.conditions.push("hexed");
        s.log.push(`${tpl.name} hexes ${enemyTpl(target.templateId).name}. Her hits now bite +1d6.`);
        floater = { id: 0, text: "Hexed", kind: "info" };
      } else if (a.kind === "curse" && target) {
        target.conditions.push("cursed");
        s.log.push(`The blade whispers a name: ${enemyTpl(target.templateId).name} is cursed.`);
        floater = { id: 0, text: "Cursed", kind: "info" };
      } else if (a.kind === "thunder") {
        let total = 0;
        for (const e of s.enemies.filter((x) => x.hp > 0)) {
          const save = d(20) + 1;
          const dmg = rollDice(spentSlot === 2 ? [3, 8, 0] : [2, 8, 0]);
          if (save >= 13) { total += damageEnemy(e, Math.floor(dmg / 2), "thunder"); s.log.push(`${enemyTpl(e.templateId).name} braces against the thunder.`); }
          else { total += damageEnemy(e, dmg, "thunder"); if (e.hp > 0 && !e.conditions.includes("prone")) e.conditions.push("prone"); }
        }
        s.log.push(`${tpl.name}'s Thunderwave rolls across the fight (${total} total).`);
      } else if (target && a.toHit !== undefined && (a.dice || a.kind === "bolt")) {
        const et = enemyTpl(target.templateId);
        const dice = abilityDice(a, hero) ?? a.dice!;
        const adv = wasHidden || target.conditions.includes("marked") || Boolean(a.melee && target.conditions.includes("prone"));
        const frightened = hero.conditions.includes("frightened");
        const sneak = heroId === "wren" && (a.kind === "attack" || a.kind === "poison")
          ? sneakReasonFor(s, target, adv, frightened) : null;
        const cursedTarget = heroId === "sable" && target.conditions.includes("cursed");
        const rolled = rollD20(adv, frightened);
        const roll = rolled.roll;
        const crit = roll === 20 || (cursedTarget && roll === 19);
        const fumble = rolled.fumble;
        const total = roll + a.toHit;
        if (a.melee) hero.engagedUid = target.uid; // within 5 ft, hit or miss
        if (target.conditions.includes("marked")) target.conditions = target.conditions.filter((c) => c !== "marked");
        if (!fumble && (crit || total >= et.ac)) {
          let dmg = rollDice(dice, crit);
          let extra = "";
          if (sneak) {
            const sneakDmg = rollDice([2, 6, 0], crit);
            dmg += sneakDmg; extra = ` Sneak Attack +${sneakDmg} (${sneak})!`;
          }
          if (target.conditions.includes("hexed") && heroId === "sable") {
            const hexDmg = rollDice([1, 6, 0], crit);
            dmg += hexDmg; extra += ` Hex +${hexDmg}.`;
          }
          if (cursedTarget) { dmg += 2; extra += " Curse +2."; }
          const dealt = damageEnemy(target, dmg, a.damageType ?? "");
          s.log.push(`${tpl.name}'s ${a.name}: rolled ${roll}${adv && !frightened ? " (advantage)" : frightened && !adv ? " (frightened)" : ""} vs AC ${et.ac} — ${crit ? "CRIT! " : ""}${dealt} ${a.damageType}.${extra}`);
          if (a.kind === "trip" && target.hp > 0 && !target.conditions.includes("prone")) {
            target.conditions.push("prone");
            s.log.push(`${et.name} crashes prone. Melee attacks against it have advantage.`);
          }
          if (a.kind === "poison" && target.hp > 0 && !target.conditions.includes("poisoned")) {
            target.conditions.push("poisoned");
            s.log.push(`${et.name} is poisoned — it will tick at round start, intent −2.`);
          }
          if (a.kind === "bolt" && target.hp > 0) {
            target.conditions.push("marked");
            s.log.push(`${et.name} glitters with light. Next attack on it has advantage.`);
          }
        } else {
          target.pose = "idle";
          refund();
          const refundNote = a.cost === "slot" || a.cost === "die" || a.cost === "poison"
            ? ` The spent ${a.cost === "slot" ? "slot" : a.cost === "die" ? "superiority die" : "poison dose"} is refunded — a miss costs the action, not the resource.` : "";
          s.log.push(`${tpl.name}'s ${a.name}: rolled ${roll} vs AC ${et.ac} — miss.${refundNote}`);
          floater = { id: 0, text: "Miss", kind: "miss" };
        }
      }
      if (hero.conditions.includes("frightened")) {
        hero.conditions = hero.conditions.filter((c) => c !== "frightened");
        s.log.push(`${tpl.name} acted despite the fear. It loosens its grip.`);
      }
      hero.acted = true;
      refreshIntentLabels(s);
      if (!checkVictory(s)) advanceActive(s);
    });
    if (floater) float((floater as Floater).text, (floater as Floater).kind);
    setSelectedAbility(null);
    clearPosesLater();
  }

  function enemyTurn() {
    if (busy) return;
    setBusy(true);
    const steps: (() => void)[] = [];
    // Snapshot intents to resolve one at a time.
    const intents = state.enemies.filter((e) => e.hp > 0 && e.intent).map((e) => ({ uid: e.uid, intent: e.intent! }));
    intents.forEach(({ uid, intent }) => {
      steps.push(() => {
        let floater: Floater | null = null;
        update((s) => {
          const e = s.enemies.find((x) => x.uid === uid);
          if (!e || e.hp <= 0) return;
          const et = enemyTpl(e.templateId);
          e.pose = "attack";
          if (intent.kind === "summon") {
            s.enemies.push({ uid: nextUid(), templateId: "goblin", hp: ENEMIES.goblin!.maxHp, conditions: [], intent: null, pose: "idle" });
            s.log.push("The fire sheds a spark — an ember imp scrambles in!");
            floater = { id: 0, text: "+Ember", kind: "info" };
          } else if (intent.kind === "toll") {
            for (const id of s.partyIds) {
              const h = s.heroes[id];
              if (!h || h.hp <= 0) continue;
              const save = d(20) + 2;
              const raw = rollDice([2, 6, 0]);
              const afterSave = save >= 13 ? Math.floor(raw / 2) : raw;
              h.hp -= afterSave;
              h.pose = h.hp <= 0 ? "down" : "hurt";
              if (h.hp <= 0) s.lastCause = `The flare-up dropped ${heroTpl(id).name}.`;
            }
            s.log.push("THE FIRE FLARES. Heat goes through everyone.");
            floater = { id: 0, text: "FLARE", kind: "dmg" };
          } else if (intent.kind === "heal" && intent.targetEnemyUid) {
            const ally = s.enemies.find((x) => x.uid === intent.targetEnemyUid);
            if (ally && ally.hp > 0) {
              const heal = rollDice([1, 8, 3]);
              ally.hp = Math.min(enemyTpl(ally.templateId).maxHp, ally.hp + heal);
              s.log.push(`The Kindling Wraith mends ${enemyTpl(ally.templateId).name} (+${heal}). This is why you face her first.`);
              floater = { id: 0, text: `+${heal}`, kind: "heal" };
            }
          } else if (intent.kind === "buff" && intent.targetEnemyUid) {
            const ally = s.enemies.find((x) => x.uid === intent.targetEnemyUid);
            if (ally && ally.hp > 0) {
              ally.conditions.push("blessed");
              s.log.push("The Wraith feeds the Golem's flames (+2 damage).");
              floater = { id: 0, text: "Blessed", kind: "info" };
            }
          } else if (intent.kind === "attack" && intent.targetHeroId) {
            const h = s.heroes[intent.targetHeroId];
            const ht = heroTpl(intent.targetHeroId);
            if (!h || h.hp <= 0) { s.log.push(`${et.name} swings at empty air.`); return; }
            if (h.conditions.includes("hidden")) {
              s.log.push(`${et.name} can't find ${ht.name} in the reeds.`);
              floater = { id: 0, text: "Hidden!", kind: "miss" };
              return;
            }
            const ac = ht.ac + (h.conditions.includes("guarding") ? 3 : 0);
            const roll = d(20);
            if (roll === 1 || roll + et.toHit < ac) {
              s.log.push(`${et.name} attacks ${ht.name}: rolled ${roll} vs AC ${ac} — miss.`);
              floater = { id: 0, text: "Miss", kind: "miss" };
            } else {
              const dmg = adjustEnemyDamage(e, rollDice(et.dice, roll === 20));
              h.hp -= dmg;
              h.pose = h.hp <= 0 ? "down" : "hurt";
              s.log.push(`${et.name} hits ${ht.name} for ${dmg}${roll === 20 ? " (CRIT)" : ""}.`);
              if (h.hp <= 0) s.lastCause = `${et.name}'s ${dmg}-damage hit dropped ${ht.name}.`;
              floater = { id: 0, text: `−${dmg}`, kind: "dmg" };
            }
          }
        });
        if (floater) float((floater as Floater).text, (floater as Floater).kind);
        clearPosesLater();
      });
    });
    steps.push(() => {
      update((s) => {
        // Poison ticks, prone stands, guard/hide persist, new round.
        for (const e of s.enemies) {
          if (e.hp > 0 && e.conditions.includes("poisoned")) {
            const tick = rollDice([1, 6, 0]);
            e.hp -= tick;
            s.log.push(`Poison ticks on ${enemyTpl(e.templateId).name} (−${tick}).`);
            if (e.hp <= 0) { e.pose = "down"; s.log.push(`${enemyTpl(e.templateId).name} succumbs to poison!`); }
          }
          e.conditions = e.conditions.filter((c) => c !== "prone");
        }
        for (const id of s.partyIds) {
          const h = s.heroes[id];
          if (h) { h.acted = false; h.moved = false; h.conditions = h.conditions.filter((c) => c !== "guarding"); }
        }
        if (checkVictory(s)) return;
        const anyAlive = s.partyIds.some((id) => (s.heroes[id]?.hp ?? 0) > 0);
        if (!anyAlive) {
          s.wiped = true;
          s.awaitingEnemy = false;
          s.log.push("The party is down. The fire keeps the mill — this time.");
          return;
        }
        s.round += 1;
        s.awaitingEnemy = false;
        rollIntents(s);
        advanceActive(s);
        s.log.push(`Round ${s.round} — intent updated. Plan around it.`);
      });
      setBusy(false);
    });
    steps.forEach((step, i) => setTimeout(step, 750 * (i + 1)));
  }

  // The enemy turn is never gated on a click: once the whole party has
  // acted there is no player decision to make (the game has no reaction
  // or interrupt to offer), so after a brief turn-change beat it plays
  // itself. If a reaction/interrupt decision is ever added, this is the
  // one place that should pause for it — and only then.
  useEffect(() => {
    if (!state.awaitingEnemy) {
      autoEnemyRef.current = false;
      return;
    }
    if (!loaded || busy || state.wiped || !state.inCombat || state.screen !== "run"
      || !state.enemies.some((e) => e.hp > 0) || autoEnemyRef.current) return;
    autoEnemyRef.current = true;
    let fired = false;
    const timer = setTimeout(() => { fired = true; enemyTurn(); }, 700);
    return () => {
      clearTimeout(timer);
      if (!fired) autoEnemyRef.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded, busy, state.awaitingEnemy, state.wiped, state.inCombat, state.screen]);

  const restoreCheckpoint = (s: GameState) => {
    if (!s.checkpoint) return false;
    s.heroes = structuredClone(s.checkpoint.heroes);
    s.potions = s.checkpoint.potions;
    s.gold = s.checkpoint.gold;
    s.stageIdx = s.checkpoint.stageIdx;
    s.node = s.checkpoint.node;
    s.flags = { ...s.checkpoint.flags };
    s.fire = s.checkpoint.fire;
    s.sharpened = s.checkpoint.sharpened;
    return true;
  };

  const retryFight = () => update((s) => {
    if (!s.checkpoint) return;
    const { enemyIds, afterNode, enemyHps } = s.checkpoint;
    restoreCheckpoint(s);
    s.screen = "run";
    s.wiped = false;
    s.log.push("You shake it off at the checkpoint. Same fight, same strength, one lesson learned.");
    startCombat(s, enemyIds, afterNode, enemyHps);
  });

  // Retreat after a wipe: back to camp at the PRE-fight node, still wiped —
  // Continue stays disabled until the fight is retried. No skipping past.
  const retreatToCamp = () => update((s) => {
    restoreCheckpoint(s);
    s.screen = "camp";
    s.inCombat = false;
    s.awaitingEnemy = false;
    s.enemies = [];
    s.wiped = true;
    s.log.push("Retreated to camp. The fight is still there, exactly where you left it.");
  });

  const scene = SCENES[state.node] ?? SCENES.gate1!;
  const focusedAbility = activeHero?.abilities.find((a) => a.id === focusedAbilityId) ?? activeHero?.abilities[0] ?? null;
  const focusedEnemy = state.enemies.find((e) => e.uid === focusedTargetKey && e.hp > 0)
    ?? state.enemies.find((e) => e.hp > 0);

  // Who the focused action targets is shown on the board, not in words:
  // the target's sprite gets a highlight that follows the ring live.
  // Before a target is picked, an attack highlights its default enemy
  // (the last one targeted, else the first standing) and support
  // highlights the ally it would help most (lowest HP fraction).
  // The row-switch card is not an ability: while it's focused there is no
  // ability preview, so no stale enemy/ally highlight lingers on the board.
  const previewAbility = ability ?? (focusedAbilityId === "row-switch" ? null : focusedAbility);
  const defaultAllyId = [...state.partyIds].sort((a, b) => {
    const ha = state.heroes[a]; const hb = state.heroes[b];
    const fa = ha ? ha.hp / heroTpl(a).maxHp : 1;
    const fb = hb ? hb.hp / heroTpl(b).maxHp : 1;
    return fa - fb;
  })[0];
  // Turn focus: on a hero's turn the acting hero (and whoever the focused
  // action targets) stays at full opacity; the rest of the party dims back
  // and the enemies dim just slightly, so whose turn it is reads at a glance.
  const heroTurn = state.inCombat && Boolean(activeHero) && !state.awaitingEnemy && !busy;
  const highlightedEnemyUids = new Set<string>();
  const highlightedHeroIds = new Set<string>();
  if (state.inCombat && activeHero && previewAbility && !state.awaitingEnemy && !busy
    && focusedTargetKey !== "back") {
    if (ability?.target === "ally") {
      const allyId = focusedTargetKey && state.partyIds.includes(focusedTargetKey)
        ? focusedTargetKey : defaultAllyId;
      if (allyId) highlightedHeroIds.add(allyId);
    } else if (previewAbility.target === "enemy") {
      if (focusedEnemy) highlightedEnemyUids.add(focusedEnemy.uid);
    } else if (previewAbility.target === "ally") {
      if (defaultAllyId) highlightedHeroIds.add(defaultAllyId);
    } else if (previewAbility.target === "self") {
      highlightedHeroIds.add(activeHero.id);
    } else if (previewAbility.target === "allEnemies") {
      for (const e of state.enemies) if (e.hp > 0) highlightedEnemyUids.add(e.uid);
    }
  } else if (heroTurn && activeHero && !ability && focusedAbilityId === "row-switch") {
    highlightedHeroIds.add(activeHero.id);
  }

  // The focused action's expected outcome, previewed as the last line of
  // the game chat feed inside the board card. It updates as the ring
  // rotates; choosing the action appends the real outcome after it.
  // Segmented facts, never one sequential sentence.
  const splitBullets = (text: string): string[] => text
    .split(/\s*·\s*|\.\s+|;\s+/)
    .map((part) => part.trim().replace(/\.$/, ""))
    .filter(Boolean);
  const contextInfo: { title: string; bullets: string[] } = (() => {
    if (state.inCombat && ability && activeHero) {
      if (focusedTargetKey === "back") {
        return {
          title: "Back",
          bullets: [`Return to ${activeHero.name}'s abilities`, "Nothing is spent yet"],
        };
      }
      if (ability.target === "enemy" && focusedEnemy) {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: [
            ...splitBullets(damagePreview(ability, focusedEnemy)),
            "Tap the focused key to commit",
            "A miss refunds slot, die or dose",
          ],
        };
      }
      if (ability.target === "ally") {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: ability.kind === "cure" && activeState
            ? [
                `Heals ${slotLevelFor(activeState) === 2 ? "2d8+3 (5–19)" : "1d8+3 (4–11)"}`,
                `Spends a ${slotLevelFor(activeState) === 2 ? "2nd" : "1st"}-level slot`,
                "Rotate the ring to move the highlight",
                "Or tap the highlighted nameplate",
              ]
            : [
                "Heals 2d4+2 (4–10)",
                "Shared party stock",
                "Rotate the ring to move the highlight",
                "Or tap the highlighted nameplate",
              ],
        };
      }
      if (ability.kind === "thunder") {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: [...splitBullets(thunderPreview()), "Confirm on the ring when ready", "Nothing is spent yet"],
        };
      }
      if (ability.kind === "secondWind") {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: ["Heals 1d10+3 (4–13)", "Recharges at the next short rest", "Confirm on the ring when ready", "Nothing is spent yet"],
        };
      }
      if (ability.kind === "guard") {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: activeState?.row === "front"
            ? ["+3 AC", "Melee intents re-aim at you this round", "Confirm on the ring when ready", "Nothing is spent yet"]
            : ["+3 AC", "Back row can't draw melee intent", "Move front to taunt", "Nothing is spent yet"],
        };
      }
      if (ability.kind === "hide") {
        return {
          title: `${activeHero.name} · ${ability.name}`,
          bullets: ["Intents targeting you re-aim this round", "Next attack has advantage", "Sneak Attack can apply", "Nothing is spent yet"],
        };
      }
      return {
        title: `${activeHero.name} · ${ability.name}`,
        bullets: [...splitBullets(ability.blurb), "Confirm on the ring when ready", "Nothing is spent yet"],
      };
    }
    if (state.inCombat && activeHero && activeState && focusedAbilityId === "row-switch") {
      // Row switching is a ring card like any other action: the outcome is
      // spelled out here before the tap that commits it — nothing on the
      // board itself switches rows.
      const toBack = activeState.row === "front";
      return {
        title: `${activeHero.name} · Move to the ${toBack ? "back" : "front"} row`,
        bullets: activeState.moved
          ? [
              "Already switched rows this turn",
              `Staying in the ${activeState.row} row`,
              "One row switch per turn",
            ]
          : toBack
            ? [
                "Melee enemies can't reach you — they target the front row",
                "Arrows and spells can still reach you",
                "Your melee abilities need the front row",
                "Uses your one row switch this turn · doesn't end your turn",
              ]
            : [
                "Melee enemies can target you — you shield the back row",
                "Your melee abilities become available",
                "Uses your one row switch this turn · doesn't end your turn",
                "Tap the focused key to commit",
              ],
      };
    }
    if (state.inCombat && activeHero && focusedAbility) {
      const usable = abilityUsable(focusedAbility);
      return {
        title: `${activeHero.name} · ${focusedAbility.name}`,
        bullets: [
          ...splitBullets(focusedAbility.blurb),
          usable.ok ? "Tap the focused key to choose it" : `Unavailable: ${usable.why}`,
          ...(usable.ok ? ["Nothing spent yet"] : []),
        ],
      };
    }
    if (!state.inCombat) {
      // Story scene: preview the focused choice's expected outcome.
      const choices = scene.choices(state);
      const focused = choices.find((c) => c.label === focusedChoiceLabel) ?? choices[0];
      if (focused) return { title: focused.label, bullets: splitBullets(focused.sub) };
    }
    // Enemy turn / resolution: no decision to preview — the outcome
    // lines themselves are the feed's newest entries.
    return { title: "", bullets: [] };
  })();

  // One chat line: title, then the segmented facts. Pure ring-handling
  // instructions drop out — the hint under the ring already says those.
  const previewLine = contextInfo.title
    ? [contextInfo.title, ...contextInfo.bullets.filter((b) =>
        !/^(tap the focused key|confirm on the ring|nothing (is )?spent yet|rotate the ring|or tap the highlighted)/i.test(b),
      )].join(" · ")
    : null;

  // Keep the feed pinned to its newest line (outcome or preview) unless
  // the player has scrolled up to review earlier lines.
  useEffect(() => {
    const el = chatRef.current;
    if (el && chatPinnedRef.current) el.scrollTop = el.scrollHeight;
  }, [state.log.length, previewLine, state.screen]);

  // ---- render ---------------------------------------------------------------
  if (!loaded) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg)]">
        <p className="font-display text-lg text-[var(--ink-panel)]">Rolling initiative…</p>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <div className="relative mx-auto flex h-dvh max-w-[520px] flex-col overflow-hidden px-3 pb-safe">
        {state.screen === "camp" ? (
          <Camp
            state={state}
            handedness={handedness}
            onToggleParty={toggleParty}
            onStart={startRun}
            onResume={() => update((s) => { s.screen = "run"; })}
            onRetry={retryFight}
            onAbandon={() => update((s) => { const meta = s.meta; const partyIds = s.partyIds; Object.assign(s, initialState(), { meta, partyIds }); })}
          />
        ) : (
          <>
            {/* Scene stage — status lives on nameplates under each sprite.
                The board no longer stretches to the bottom of the screen:
                its height is capped so its lower edge is dragged up until
                the chat gradient (same size as before) starts right
                underneath the party cards, and the sage area below belongs
                to the decision carousel. The deeper drop shadow sells it
                as a screen hovering over that carousel. */}
            <section className="relative mt-2 h-[min(clamp(430px,64dvh,545px),calc(100dvh-176px))] shrink-0 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)] shadow-[0_20px_30px_rgba(29,43,33,0.24)]">
              <div className="pointer-events-none absolute inset-x-0 top-8 z-20 flex flex-col items-center gap-1">
                {floaters.map((f) => (
                  <span
                    key={f.id}
                    className={`float-pop font-display rounded-full px-3 py-0.5 text-lg font-bold ${
                      f.kind === "dmg" ? "bg-[var(--danger)] text-white"
                      : f.kind === "heal" ? "bg-[var(--accent)] text-white"
                      : "bg-[var(--ink-panel)] text-[var(--surface)]"
                    }`}
                  >
                    {f.text}
                  </span>
                ))}
              </div>

              {state.inCombat ? (
                <div className="flex h-full flex-col justify-between gap-0.5 px-2 pb-[96px] pt-2">
                  {/* Enemies */}
                  <div className="flex items-start justify-center gap-2">
                    {state.enemies.map((e) => {
                      const et = enemyTpl(e.templateId);
                      const targetable = ability?.target === "enemy" && e.hp > 0;
                      const spriteSize = state.enemies.length === 1
                        ? (e.templateId === "chief" || e.templateId === "brute"
                          ? "clamp(84px, 13.6dvh, 122px)" : "clamp(74px, 12dvh, 106px)")
                        : state.enemies.length === 2 ? "clamp(66px, 11dvh, 100px)" : "clamp(60px, 10dvh, 88px)";
                      return (
                        <button
                          key={e.uid}
                          type="button"
                          disabled={!targetable}
                          aria-label={`${et.name}, ${Math.max(0, e.hp)} of ${et.maxHp} hit points${e.intent ? `, intent: ${e.intent.label}` : ""}${highlightedEnemyUids.has(e.uid) ? ", highlighted target" : ""}${targetable ? ". Tap to target." : ""}`}
                          onClick={() => resolveAbility(e.uid)}
                          className={`flex ${state.enemies.length === 1 ? "w-[82%]" : state.enemies.length === 2 ? "w-[47%]" : "w-[31%]"} flex-col items-center rounded-2xl px-1 pb-1 pt-1.5 transition-opacity duration-200 motion-reduce:transition-none ${
                            e.hp <= 0 ? "opacity-45"
                            : heroTurn && !highlightedEnemyUids.has(e.uid) ? "opacity-90"
                            : ""
                          }`}
                        >
                          {e.hp > 0 && e.intent ? (
                            <span className={`mb-0.5 max-w-full rounded-full px-2 py-0.5 text-[10px] font-bold leading-tight ${
                              state.enemies.length === 1 ? "text-center" : "truncate whitespace-nowrap"
                            } ${
                              e.intent.kind === "heal" || e.intent.kind === "buff"
                                ? "bg-[var(--accent)] text-white" : "bg-[var(--danger)] text-white"
                            }`}>
                              {e.intent.kind === "attack" ? "⚔ " : e.intent.kind === "heal" ? "✚ " : "★ "}{e.intent.label}
                            </span>
                          ) : (
                            <span className="mb-0.5 whitespace-nowrap rounded-full bg-[var(--ink-panel)]/20 px-2 py-0.5 text-[10px] font-bold">down</span>
                          )}
                          <span className={`relative inline-flex rounded-[26%] ${highlightedEnemyUids.has(e.uid) ? "bg-[#f6dfae]/75 shadow-[0_0_0_3px_var(--amber),0_0_18px_rgba(199,116,20,0.65)]" : ""}`}>
                            {highlightedEnemyUids.has(e.uid) && (
                              <span aria-hidden="true" className="absolute -top-2 left-1/2 z-10 -translate-x-1/2 text-[11px] font-bold leading-none text-[var(--amber)]">▼</span>
                            )}
                            <Sprite kind={et.sprite} state={e.hp <= 0 ? "down" : e.pose} size={spriteSize} label={et.name} />
                          </span>
                          <span className="mt-0.5 w-full rounded-xl bg-[var(--surface-2)] px-1.5 py-0.5">
                            <span className="block truncate text-[11px] font-bold leading-tight">{et.name}</span>
                            <HpBar hp={e.hp} max={et.maxHp} enemy />
                            <span className="mt-0.5 block text-[9.5px] font-semibold leading-tight text-[var(--dim)]">
                              {Math.max(0, e.hp)}/{et.maxHp} HP · AC {et.ac}
                              {e.conditions.length ? ` · ${e.conditions.join(", ")}` : ""}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Party on stage — nameplate under each sprite */}
                  <div className="flex items-end justify-center gap-2">
                    {state.partyIds.map((id) => {
                      const t = heroTpl(id);
                      const h = state.heroes[id]!;
                      const isActive = state.activeHeroId === id && !state.awaitingEnemy;
                      const allyTargetable = ability?.target === "ally";
                      const engaged = h.engagedUid ? state.enemies.find((e) => e.uid === h.engagedUid && e.hp > 0) : undefined;
                      const plate = (
                        <>
                          <span className={`relative inline-flex rounded-[26%] ${highlightedHeroIds.has(id) ? "bg-[#f6dfae]/75 shadow-[0_0_0_3px_var(--amber),0_0_18px_rgba(199,116,20,0.65)]" : ""}`}>
                            {highlightedHeroIds.has(id) && (
                              <span aria-hidden="true" className="absolute -top-2 left-1/2 z-10 -translate-x-1/2 text-[11px] font-bold leading-none text-[var(--amber)]">▼</span>
                            )}
                            <Sprite kind={t.sprite} state={h.hp <= 0 ? "down" : h.pose} size="clamp(58px, 9.4dvh, 86px)" label={t.name} />
                          </span>
                          <span className={`mt-0.5 block w-full rounded-xl px-1.5 py-0.5 text-left ${
                            isActive ? "bg-[#f6dfae] ring-2 ring-[var(--amber)]"
                            : "bg-[var(--surface-2)]"
                          }`}>
                            <span className="flex items-baseline justify-between gap-1">
                              <span className="truncate text-[11.5px] font-bold leading-tight">{t.name}</span>
                              <span className={`shrink-0 rounded-full px-1.5 py-px text-[8.5px] font-bold leading-tight ${
                                isActive ? "bg-[var(--amber)] text-white" : "bg-[var(--ink-panel)]/12 text-[var(--ink-panel)]"
                              }`}>
                                {isActive ? "Your move" : h.acted ? "Acted ✓" : h.row === "front" ? "Front" : "Back"}
                              </span>
                            </span>
                            <HpBar hp={h.hp} max={t.maxHp} />
                            <span className="mt-0.5 block whitespace-nowrap text-[9.5px] font-semibold leading-tight">
                              {Math.max(0, h.hp)}/{t.maxHp} HP · AC {t.ac}
                            </span>
                            <span
                              aria-label={`${t.resourceLabel}: ${h.resource} of ${t.resourceMax}${(t.slots2Max ?? 0) > 0 ? `, 2nd-level slots ${h.slots2 ?? 0} of ${t.slots2Max}` : ""}`}
                              className="block whitespace-nowrap text-[8.5px] font-bold leading-tight text-[var(--amber)]"
                            >
                              {t.resourceShort} <span className="tracking-[0.5px]">{"●".repeat(h.resource)}{"○".repeat(Math.max(0, t.resourceMax - h.resource))}</span>
                              {(t.slots2Max ?? 0) > 0 && <span className="tracking-[0.5px]"> {"◆".repeat(h.slots2 ?? 0)}{"◇".repeat(Math.max(0, (t.slots2Max ?? 0) - (h.slots2 ?? 0)))}</span>} · {h.row}
                            </span>
                            {(h.conditions.length > 0 || engaged) && (
                              <span className="block truncate whitespace-nowrap text-[9px] font-bold leading-tight text-[var(--accent)]">
                                {[...h.conditions, ...(engaged ? [`engaged: ${enemyTpl(engaged.templateId).short}`] : [])].join(" · ")}
                              </span>
                            )}
                          </span>
                        </>
                      );
                      const dimmed = heroTurn && !isActive && !highlightedHeroIds.has(id);
                      const cls = `flex w-[31%] flex-col items-center transition-opacity duration-200 motion-reduce:transition-none ${
                        highlightedHeroIds.has(id) ? ""
                        : h.hp <= 0 ? "opacity-55"
                        : dimmed ? "opacity-60"
                        : ""
                      }`;
                      return allyTargetable ? (
                        <button
                          key={id} type="button" className={cls}
                          aria-label={`${t.name}, ${Math.max(0, h.hp)} of ${t.maxHp} hit points${highlightedHeroIds.has(id) ? ", highlighted target" : ""}. Tap to target with ${ability?.name}.`}
                          onClick={() => resolveAbility(undefined, id)}
                        >
                          {plate}
                        </button>
                      ) : (
                        <div
                          key={id} className={cls}
                          aria-label={`${t.name}, ${t.subclass} ${t.className}, ${Math.max(0, h.hp)} of ${t.maxHp} hit points, ${h.row} row${isActive ? ", your move" : ""}${highlightedHeroIds.has(id) ? ", highlighted target" : ""}`}
                        >
                          {plate}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="flex h-full flex-col justify-center px-4 pb-[104px] pt-4">
                  <div className="mt-1 flex items-start gap-3">
                    <div className="shrink-0 rounded-2xl bg-[var(--surface-2)] p-1.5">
                      <Sprite kind={scene.sprite} size="clamp(66px, 10.6dvh, 96px)" label={scene.speaker} />
                    </div>
                    <div className="min-w-0">
                      <h2 className="font-display text-[17px] font-bold leading-snug">{scene.speaker}</h2>
                      <p className="mt-1 text-[14px] leading-snug">{scene.text(state)}</p>
                    </div>
                  </div>
                  <div className="mt-3 flex items-end justify-center gap-2 border-t border-[var(--border)] pt-2.5">
                    {state.partyIds.map((id) => {
                      const t = heroTpl(id);
                      const h = state.heroes[id]!;
                      return (
                        <span key={id} className="flex w-[31%] max-w-[118px] flex-col items-center">
                          <Sprite kind={t.sprite} state={h.hp <= 0 ? "down" : "idle"} size="clamp(50px, 8dvh, 66px)" label={t.name} />
                          <span className="mt-0.5 block w-full rounded-xl bg-[var(--surface-2)] px-1.5 py-0.5">
                            <span className="block truncate text-[11px] font-bold leading-tight">{t.name}</span>
                            <HpBar hp={h.hp} max={t.maxHp} />
                            <span className="mt-0.5 block whitespace-nowrap text-[9px] font-semibold leading-tight text-[var(--dim)]">
                              {Math.max(0, h.hp)}/{t.maxHp} HP · AC {t.ac}
                            </span>
                            <span className="block whitespace-nowrap text-[8.5px] font-bold leading-tight text-[var(--amber)]">
                              {t.resourceShort} {"●".repeat(h.resource)}{"○".repeat(Math.max(0, t.resourceMax - h.resource))}
                              {(t.slots2Max ?? 0) > 0 && ` ${"◆".repeat(h.slots2 ?? 0)}${"◇".repeat(Math.max(0, (t.slots2Max ?? 0) - (h.slots2 ?? 0)))}`} · {h.row}
                            </span>
                            {h.conditions.length > 0 && (
                              <span className="block truncate whitespace-nowrap text-[9px] font-bold leading-tight text-[var(--accent)]">
                                {h.conditions.join(" · ")}
                              </span>
                            )}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Game chat: outcomes land as lines at the bottom of the
                  board card and shift up as new ones arrive, RuneScape
                  style. The feed is tall enough to fill the gap under the
                  party nameplates (the characters stay anchored where
                  they are; the chat grows up to meet them). The fade is
                  staged in two layers: the text mask fades out first,
                  while the dark background is still solid underneath it,
                  and only above that does the background colour itself
                  fade into the board — a line disappears into the colour
                  before the colour disappears. Scroll to review earlier
                  lines. The focused action's preview rides as the last
                  line. */}
              <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[clamp(140px,21dvh,176px)]">
                <span
                  className="absolute inset-0 block"
                  style={{
                    background: "linear-gradient(to top, color-mix(in srgb, var(--ink-panel) 92%, transparent) 68%, transparent 100%)",
                  }}
                />
              </div>
              <div
                ref={chatRef}
                role="region"
                tabIndex={0}
                aria-label="Game chat: what happened, and a preview of the focused choice. Scroll for earlier lines."
                onScroll={(e) => {
                  const el = e.currentTarget;
                  chatPinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
                }}
                className="absolute inset-x-0 bottom-0 z-10 h-[clamp(140px,21dvh,176px)] touch-pan-y overflow-y-auto overscroll-contain px-3 pb-2 pt-1 [-webkit-overflow-scrolling:touch]"
                style={{
                  maskImage: "linear-gradient(to top, #000 42%, transparent 64%)",
                  WebkitMaskImage: "linear-gradient(to top, #000 42%, transparent 64%)",
                  textShadow: "0 1px 2px rgba(20, 38, 28, 0.85)",
                }}
              >
                <div className="flex min-h-full flex-col">
                  <ol className="mt-auto flex flex-col gap-0.5">
                    {state.log.map((line, i) => (
                      <li key={i} className="chat-line text-[11.5px] font-medium leading-[1.35] text-[var(--surface)]">
                        {line}
                      </li>
                    ))}
                  </ol>
                  {previewLine && (
                    <p aria-live="polite" className="mt-0.5 text-[11.5px] font-semibold italic leading-[1.35] text-[#f2d492]">
                      ▸ {previewLine}
                    </p>
                  )}
                </div>
              </div>

              {/* Wipe overlay */}
              {state.wiped && (
                <div className="absolute inset-0 z-30 flex flex-col items-center justify-center bg-[var(--ink-panel)]/92 p-5 text-center text-[var(--surface)]">
                  <h2 className="font-display text-2xl font-bold">The party is down</h2>
                  <p className="mt-2 text-sm leading-relaxed">{state.lastCause || "The fight went wrong."}</p>
                  <p className="mt-1 text-sm opacity-80">Death costs seconds, not the run. Retry this fight at full strength.</p>
                  <button
                    type="button" onClick={retryFight}
                    className="mt-4 w-full max-w-[300px] rounded-2xl bg-[var(--accent)] px-4 py-3 font-display text-lg font-bold text-white"
                  >
                    Retry this fight
                  </button>
                  <button
                    type="button" onClick={retreatToCamp}
                    className="mt-2 w-full max-w-[300px] rounded-2xl border border-[var(--surface)]/40 px-4 py-2.5 font-semibold"
                  >
                    Retreat to camp (fight still waiting)
                  </button>
                </div>
              )}
            </section>

            {/* Decision keyring — centered in whatever sage area the
                lifted board leaves behind, not stuck to the bottom edge. */}
            <div className="flex min-h-0 flex-1 items-center">
              {state.inCombat ? (
                state.awaitingEnemy || busy ? (
                  // Not a button: the enemy turn resolves on its own after
                  // a brief beat. This banner is the turn-change signal.
                  <div
                    key={`enemy-turn-${state.round}`}
                    role="status" aria-live="polite"
                    className="turn-banner w-full rounded-2xl bg-[var(--danger)] px-4 py-3.5 text-center font-display text-lg font-bold text-white"
                  >
                    {busy ? "Enemies act…" : "Enemy turn — their intent resolves"}
                  </div>
                ) : activeHero && activeState ? (
                  ability ? (
                    <Keyring
                      key={`target-${activeHero.id}-${ability.id}`}
                      title={`${activeHero.name} · ${ability.name}`}
                      resetKey={`target-${activeHero.id}-${ability.id}`}
                      initialIndex={Math.max(0, ability.target === "enemy"
                        ? state.enemies.filter((e) => e.hp > 0).findIndex((e) => e.uid === focusedEnemy?.uid)
                        : ability.target === "ally"
                          ? state.partyIds.findIndex((id) => id === defaultAllyId)
                          : 0)}
                      onFocusItem={(item) => setFocusedTargetKey(item?.id ?? null)}
                      items={[
                        ...(ability.target === "enemy"
                          ? state.enemies.filter((e) => e.hp > 0).map((e) => {
                              const et = enemyTpl(e.templateId);
                              return {
                                id: e.uid,
                                label: `${Math.max(0, e.hp)}/${et.maxHp} HP · AC ${et.ac}`,
                                sub: e.conditions.length ? e.conditions.join(", ") : undefined,
                                ariaLabel: `Use ${ability.name} on ${et.name}: ${damagePreview(ability, e)}`,
                                onChoose: () => resolveAbility(e.uid),
                              };
                            })
                          : ability.target === "ally"
                            ? state.partyIds.map((id) => {
                                const t = heroTpl(id);
                                const h = state.heroes[id]!;
                                return {
                                  id,
                                  label: `${Math.max(0, h.hp)}/${t.maxHp} HP`,
                                  sub: `${h.row} row${h.conditions.length ? ` · ${h.conditions.join(", ")}` : ""}`,
                                  ariaLabel: `Use ${ability.name} on ${t.name}, ${Math.max(0, h.hp)} of ${t.maxHp} hit points`,
                                  onChoose: () => resolveAbility(undefined, id),
                                };
                              })
                            : [{
                                id: "confirm",
                                label: `Confirm ${ability.name}`,
                                sub: ability.kind === "thunder" ? "Every enemy, CON save 13" : costLabel(ability),
                                ariaLabel: `Confirm ${ability.name}. ${ability.blurb}`,
                                onChoose: () => resolveAbility(),
                              }]),
                        {
                          id: "back",
                          label: "← Back",
                          sub: "Choose a different ability",
                          ariaLabel: "Back to abilities, nothing spent",
                          onChoose: () => { setSelectedAbility(null); setFocusedTargetKey(null); },
                        },
                      ]}
                    />
                  ) : (
                    <Keyring
                      key={`ability-${activeHero.id}`}
                      title={`${activeHero.name}'s turn · Round ${state.round}`}
                      resetKey={`ability-${activeHero.id}`}
                      initialIndex={Math.max(0, activeHero.abilities.findIndex((a) => a.id === focusedAbilityId))}
                      onFocusItem={(item) => { if (item) setFocusedAbilityId(item.id); }}
                      items={[
                        ...activeHero.abilities.map((a) => {
                          const { ok, why } = abilityUsable(a);
                          return {
                            id: a.id,
                            label: a.name,
                            sub: ok ? costLabel(a) : why,
                            disabled: !ok,
                            ariaLabel: `${a.name}. ${a.blurb}${ok ? "" : ` Unavailable: ${why}.`}`,
                            onChoose: () => { setFocusedTargetKey(null); setSelectedAbility(a.id); },
                          };
                        }),
                        {
                          // Row switch as a ring card: previewed in the chat
                          // feed like any action, committed only by choosing
                          // the card. Nothing on the board switches rows.
                          id: "row-switch",
                          label: `Move to ${activeState.row === "front" ? "back" : "front"} row`,
                          sub: activeState.moved ? "already switched this turn" : "once / turn",
                          disabled: activeState.moved,
                          ariaLabel: activeState.moved
                            ? `Move to the ${activeState.row === "front" ? "back" : "front"} row. Unavailable: already switched rows this turn.`
                            : `Move ${activeHero.name} to the ${activeState.row === "front" ? "back" : "front"} row. Uses the one row switch this turn and does not end the turn.`,
                          onChoose: () => update((s) => {
                            const h = s.heroes[activeHero.id];
                            if (h && !h.moved) {
                              h.row = h.row === "front" ? "back" : "front";
                              if (h.row === "back") h.engagedUid = null;
                              h.moved = true;
                              s.log.push(`${activeHero.name} moves to the ${h.row} row.`);
                            }
                          }),
                        },
                      ]}
                    />
                  )
                ) : null
              ) : (
                <Keyring
                  key={`scene-${state.node}`}
                  title="Your call"
                  resetKey={`scene-${state.node}`}
                  onFocusItem={(item) => setFocusedChoiceLabel(item?.id ?? null)}
                  items={scene.choices(state).map((c) => ({
                    id: c.label,
                    label: c.label,
                    sub: c.sub,
                    tag: c.tag,
                    disabled: c.disabled,
                    ariaLabel: `${c.label}. ${c.sub}`,
                    onChoose: () => { setSelectedAbility(null); setFocusedTargetKey(null); setRecap(null); update((s) => { (s.trail ??= []).push({ stageIdx: s.stageIdx, label: c.label, tag: c.tag }); c.run(s); }); },
                  }))}
                />
              )}

            </div>

          </>
        )}

        {/* Settings gear, permanently top-right: handedness and the DEV
            tools live behind it, out of the player-navigation stack. */}
        <button
          type="button" aria-label="Open settings" aria-haspopup="dialog"
          onClick={() => setSheet("settings")}
          className="absolute right-3 top-2 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface)]/92 text-[19px] leading-none text-[var(--ink-panel)] shadow-md backdrop-blur-sm"
        >
          <span aria-hidden="true">⚙</span>
        </button>

        {/* One collapsed floating MENU button: tap to unstack the plain
            button stack, long-press and drag to park it wherever it
            covers nothing. */}
        <FloatingTabStack
          pos={tabPos}
          setPos={setTabPos}
          showParty={state.screen === "run"}
          partySprite={heroTpl(state.activeHeroId ?? state.partyIds[0] ?? "kael").sprite}
          onRoute={() => setSheet("route")}
          onParty={() => { setInspectHero(state.activeHeroId ?? state.partyIds[0] ?? null); setSheet("party"); }}
          onReturnToCamp={state.screen === "run" ? () => update((s) => { s.screen = "camp"; }) : undefined}
          onInventory={() => setSheet("inventory")}
        />

        {/* Bottom sheet */}
        {sheet && (
          <div className="absolute inset-0 z-40 flex items-end bg-[var(--ink-panel)]/45" role="dialog" aria-modal="true" aria-label="Sheet">
            <button type="button" aria-label="Close sheet" className="absolute inset-0 h-full w-full" onClick={() => setSheet(null)} />
            <div className="sheet-up relative max-h-[86dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-4 pb-safe">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="font-display text-xl font-bold">
                  {sheet === "party" ? "The Party" : sheet === "route" ? "Route" : sheet === "inventory" ? "Inventory" : sheet === "settings" ? "Settings" : sheet === "log" ? "Adventure Log" : sheet === "notes" ? "Why it's built this way" : "Help"}
                </h2>
                <button type="button" aria-label="Close" onClick={() => setSheet(null)} className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-2)] text-lg font-bold">×</button>
              </div>
              {sheet === "party" && (
                <PartySheet
                  state={state} inspectHero={inspectHero} setInspectHero={setInspectHero}
                  posePreview={posePreview} setPosePreview={setPosePreview}
                />
              )}
              {sheet === "route" && (
                <RouteSheet state={state} recap={recap} setRecap={setRecap} />
              )}
              {sheet === "inventory" && <InventorySheet state={state} />}
              {sheet === "settings" && (
                <div className="flex flex-col gap-3 text-[14px] leading-relaxed">
                  <div className="rounded-2xl bg-[var(--surface-2)] p-3">
                    <p className="font-bold">Handedness</p>
                    <p className="mt-0.5 text-[13px] text-[var(--dim)]">
                      Camp's action row puts Continue nearest your thumb, the rest tapering outwards by how often you use them.
                    </p>
                    <div className="mt-2 flex gap-1.5" role="group" aria-label="Handedness">
                      {(["left", "right"] as const).map((h) => (
                        <button
                          key={h} type="button" aria-pressed={handedness === h}
                          aria-label={`${h === "right" ? "Right" : "Left"}-handed: Continue at the bottom ${h}`}
                          onClick={() => setHandedness(h)}
                          className={`flex-1 rounded-full px-3 py-2 text-[12px] font-bold tracking-widest ${
                            handedness === h ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--surface)] text-[var(--ink-panel)] ring-1 ring-[var(--border)]"
                          }`}
                        >
                          {h.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="rounded-2xl bg-[var(--surface-2)] p-3">
                    <p className="font-bold">Developer tools</p>
                    <p className="mt-0.5 text-[13px] text-[var(--dim)]">Not player navigation — the log, the design notes, and help.</p>
                    <div className="mt-2 flex flex-col gap-1.5">
                      {([
                        ["log", "Adventure log"],
                        ["notes", "Design notes"],
                        ["help", "Help"],
                      ] as const).map(([target, label]) => (
                        <button
                          key={target} type="button" onClick={() => setSheet(target)}
                          aria-label={`Open ${label.toLowerCase()}`}
                          className="rounded-full bg-[var(--surface)] px-3 py-2 text-left text-[12px] font-bold tracking-widest text-[var(--ink-panel)] ring-1 ring-[var(--border)]"
                        >
                          {label.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}
              {sheet === "log" && (
                <ol className="flex flex-col gap-1.5">
                  {[...state.log].reverse().map((line, i) => (
                    <li key={i} className="rounded-xl bg-[var(--surface-2)] px-3 py-2 text-[13px] leading-snug">{line}</li>
                  ))}
                </ol>
              )}
              {sheet === "notes" && (
                <div className="flex flex-col gap-3">
                  <p className="text-[13px] leading-relaxed text-[var(--dim)]">
                    A game-jam adventure built on Game Maker's Toolkit principles. GMTK has no single episode on
                    turn-based RPGs, so these are translations from the episodes that cover the underlying systems —
                    each note says what was added beyond a bare decision loop, and why.
                  </p>
                  {DESIGN_NOTES.map((n) => (
                    <article key={n.title} className="rounded-2xl bg-[var(--surface-2)] p-3">
                      <h3 className="font-display text-[15px] font-bold">{n.title}</h3>
                      <p className="mt-1 text-[13px] leading-relaxed">{n.why}</p>
                      <a href={n.url} target="_blank" rel="noreferrer" className="mt-1.5 block text-[12px] font-semibold text-[var(--accent)] underline">
                        {n.source}
                      </a>
                    </article>
                  ))}
                </div>
              )}
              {sheet === "help" && (
                <div className="flex flex-col gap-3 text-[14px] leading-relaxed">
                  <p><strong>How to play:</strong> read the intent badges above enemies (exact damage range for a normal hit; a crit doubles the dice), drag the decision keyring to browse the active hero's abilities (the focused key previews as a line in the game chat at the bottom of the board, and its target is highlighted on the board), tap the focused key to choose, then pick a target on the ring — the highlight follows — or tap a sprite. When the whole party has acted, the enemy turn resolves on its own — no click needed. A miss refunds any slot, die or dose spent. Switching rows is a card in the ring — its outcome previews in the game chat before you commit, once per turn, and it doesn't end your turn. Front-row heroes absorb melee; arrows and spells reach the back. Prone, marked and hidden grant advantage. Wren's Sneak Attack needs advantage, an ally engaged with that enemy, or a solo duel. Guarding front re-aims melee intent onto you this round; hiding shakes intent off you. Outcomes land as lines in the game chat at the bottom of the board and shift up as new ones arrive, fading toward the characters — scroll the chat to review earlier lines. Route, party, return to camp and inventory live in the floating MENU stack — tap it and the buttons unstack, tap one to open it, Close restacks it. Settings and the developer tools live behind the gear at the top right. Long-press the collapsed stack and drag to move it wherever it covers nothing. The route view fits the whole trajectory in the window; tap FITTED to go back to full size and scroll.</p>
                  <button
                    type="button"
                    onClick={() => { setSheet(null); update((s) => { const meta = s.meta; Object.assign(s, initialState(), { meta }); }); }}
                    className="rounded-2xl border border-[var(--danger)] px-4 py-2.5 font-bold text-[var(--danger)]"
                  >
                    Abandon run & reset
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// One collapsed MENU button instead of a permanent column of hover tabs
// sitting on the game UI. Tap it and the buttons unstack into a plain
// vertical stack — Route, Party, Return to camp, Inventory — player
// navigation only, every button at full opacity; tap Close (or
// anywhere else) and they restack. Settings and the DEV tools live
// behind the gear at the top right. Long-press the
// collapsed button to pick the stack up and drag it somewhere it covers
// nothing; the spot is remembered, and the stack opens upward when
// parked low, toward the middle when parked at an edge.
type MenuPiece = {
  id: string;
  label: string;
  ariaLabel: string;
  icon: ReactNode;
  action: () => void;
};

function FloatingTabStack({
  pos, setPos, showParty, partySprite, onRoute, onParty, onReturnToCamp, onInventory,
}: {
  pos: { x: number; y: number } | null;
  setPos: (p: { x: number; y: number }) => void;
  showParty: boolean;
  partySprite: SpriteKind;
  onRoute: () => void;
  onParty: () => void;
  onReturnToCamp?: () => void;
  onInventory: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pressRef = useRef<{
    id: number; el: HTMLElement; timer: ReturnType<typeof setTimeout>;
    startX: number; startY: number; origX: number; origY: number; active: boolean;
  } | null>(null);
  const suppressClickUntilRef = useRef(0);

  const clampPos = (x: number, y: number) => ({
    x: Math.max(2, Math.min(x, Math.min(520, window.innerWidth) - 58)),
    y: Math.max(2, Math.min(y, window.innerHeight - 66)),
  });
  const shown = pos ? clampPos(pos.x, pos.y) : null;

  const closeMenu = () => setExpanded(false);
  // Opening a sheet (or returning to camp) restacks at once — the sheet
  // or the camp screen is the feedback.
  const pick = (fn: () => void) => () => {
    closeMenu();
    fn();
  };

  // Escape closes the stack wherever focus is — opening it unmounts
  // the MENU button, so focus is rarely inside the stack itself.
  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenu();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const glyph = (g: string) => (
    <span aria-hidden="true" className="w-6 shrink-0 text-center text-[15px] font-bold leading-none text-[var(--accent)]">{g}</span>
  );
  const mainPieces: MenuPiece[] = [
    { id: "route", label: "ROUTE", ariaLabel: "Open route", icon: glyph("⌁"), action: pick(onRoute) },
    ...(showParty
      ? [{
          id: "party", label: "PARTY", ariaLabel: "Open party sheet",
          icon: <span className="flex w-6 shrink-0 justify-center"><Sprite kind={partySprite} size={24} label="" /></span>,
          action: pick(onParty),
        }]
      : []),
    ...(onReturnToCamp
      ? [{
          id: "camp", label: "RETURN TO CAMP", ariaLabel: "Return to camp",
          icon: glyph("⌂"), action: pick(onReturnToCamp),
        }]
      : []),
    {
      id: "inventory", label: "INVENTORY", ariaLabel: "Open inventory",
      icon: <span aria-hidden="true" className="w-6 shrink-0 text-center text-[15px] leading-none">🎒</span>,
      action: pick(onInventory),
    },
    { id: "close", label: "CLOSE", ariaLabel: "Close menu", icon: glyph("×"), action: closeMenu },
  ];
  const pieces = mainPieces;

  // Long-press drag to reposition the collapsed stack.
  const startPress = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === "mouse" && e.button > 0) return;
    const wrap = wrapRef.current;
    if (!wrap) return;
    const parent = wrap.offsetParent as HTMLElement | null;
    const wr = wrap.getBoundingClientRect();
    const pr = parent?.getBoundingClientRect();
    const origX = pr ? wr.left - pr.left : wr.left;
    const origY = pr ? wr.top - pr.top : wr.top;
    const id = e.pointerId;
    const el = e.currentTarget;
    const timer = setTimeout(() => {
      const p = pressRef.current;
      if (!p || p.id !== id) return;
      p.active = true;
      setDragging(true);
      setPos(clampPos(origX, origY));
      try { el.setPointerCapture(id); } catch { /* capture is a nicety */ }
    }, 420);
    pressRef.current = { id, el, timer, startX: e.clientX, startY: e.clientY, origX, origY, active: false };
  };
  const movePress = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = pressRef.current;
    if (!p || p.id !== e.pointerId) return;
    if (!p.active) {
      // Moved before the long-press landed: it was a scroll or a swipe.
      if (Math.hypot(e.clientX - p.startX, e.clientY - p.startY) > 12) clearTimeout(p.timer);
      return;
    }
    e.preventDefault();
    setPos(clampPos(p.origX + e.clientX - p.startX, p.origY + e.clientY - p.startY));
  };
  const endPress = (e: ReactPointerEvent<HTMLButtonElement>) => {
    const p = pressRef.current;
    if (!p || p.id !== e.pointerId) return;
    clearTimeout(p.timer);
    if (p.active) {
      suppressClickUntilRef.current = Date.now() + 450;
      setDragging(false);
    }
    pressRef.current = null;
  };

  // The stack opens away from the nearest edges: upward when parked low,
  // and aligned to whichever side of the screen the button sits on.
  const parentW = Math.min(520, window.innerWidth);
  const stackCx = shown ? shown.x + 28 : parentW - 32;
  const stackCy = shown ? shown.y + 30 : window.innerHeight * 0.34 + 30;
  const openUp = stackCy > window.innerHeight * 0.55;
  const alignRight = stackCx > parentW / 2;

  return (
    <>
      {expanded && (
        <button
          type="button" aria-label="Close menu"
          className="absolute inset-0 z-20 cursor-default"
          onClick={closeMenu}
        />
      )}
      <div
        ref={wrapRef}
        className="absolute z-30 h-[60px] w-[56px]"
        style={shown ? { left: shown.x, top: shown.y } : { right: 4, top: "34%" }}
      >
        {!expanded && (
          <>
            {/* The rest of the stack, peeking out behind the top card. */}
            <span aria-hidden="true" className="absolute inset-0 -translate-x-[5px] translate-y-[5px] -rotate-[7deg] rounded-2xl bg-[var(--surface)] shadow" />
            <span aria-hidden="true" className="absolute inset-0 translate-x-[3px] translate-y-[3px] rotate-[5deg] rounded-2xl bg-[var(--surface)] shadow" />
            {dragging && (
              <span aria-hidden="true" className="absolute -top-6 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-[var(--ink-panel)] px-2 py-0.5 text-[9px] font-bold tracking-widest text-[var(--surface)]">
                DRAG TO MOVE
              </span>
            )}
            <button
              type="button" aria-expanded={expanded} aria-haspopup="menu"
              aria-label={`Open menu: route, ${showParty ? "party, " : ""}${onReturnToCamp ? "return to camp, " : ""}inventory. Long-press and drag to move it.`}
              onPointerDown={startPress}
              onPointerMove={movePress}
              onPointerUp={endPress}
              onPointerCancel={endPress}
              onContextMenu={(e) => e.preventDefault()}
              onClick={() => {
                if (Date.now() < suppressClickUntilRef.current) return;
                setExpanded(true);
              }}
              className={`relative flex h-full w-full touch-none select-none flex-col items-center justify-center rounded-2xl bg-[var(--surface)] shadow-lg [-webkit-touch-callout:none] ${
                dragging ? "scale-105 ring-2 ring-[var(--amber)]" : ""
              }`}
            >
              <Sprite kind={partySprite} size={30} label="" />
              <span className="text-[8px] font-bold tracking-widest">MENU</span>
            </button>
          </>
        )}
        {expanded && (
          <div
            role="menu"
            aria-label="Game menu"
            className={`absolute flex w-[168px] flex-col gap-1.5 ${alignRight ? "right-0" : "left-0"} ${openUp ? "bottom-0" : "top-0"}`}
          >
            {pieces.map((piece, i) => (
              <button
                key={piece.id}
                type="button"
                role="menuitem"
                aria-label={piece.ariaLabel}
                onClick={piece.action}
                className="stack-in flex h-[46px] w-full items-center gap-2 rounded-2xl bg-[var(--surface)] px-3 text-left shadow-md ring-1 ring-[var(--border)]"
                style={{ animationDelay: `${(openUp ? pieces.length - 1 - i : i) * 30}ms` }}
              >
                {piece.icon}
                <span className="whitespace-nowrap text-[10.5px] font-bold tracking-[0.12em]">{piece.label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Decision keyring: every option sits equispaced on one circle, folded in
// behind the focused key. The focused card is ~80% of the Paper Mario demo's
// (196px vs 242px wide) on a slightly smaller radius (146px vs 180px), and
// the circle is squashed vertically so the keys on the far side only just
// poke out above the top of the focused card. Drag across to rotate; it
// snaps to the nearest key. Tap the focused key to choose it, tap a
// neighbour to bring it round; arrow keys rotate it too.
// ---------------------------------------------------------------------------

type RingItem = {
  id: string;
  label: string;
  sub?: string;
  tag?: string;
  disabled?: boolean;
  ariaLabel: string;
  onChoose: () => void;
};

function Keyring({
  title, items, resetKey, initialIndex = 0, onFocusItem,
}: {
  title: string;
  items: RingItem[];
  resetKey: string;
  initialIndex?: number;
  onFocusItem?: (item: RingItem | undefined, index: number) => void;
}) {
  const n = items.length;
  const [ringFloat, setRingFloat] = useState(initialIndex);
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{ id: number; x: number; float: number; moved: number } | null>(null);
  const suppressUntilRef = useRef(0);

  // A new decision (new hero, new scene, new target list) starts the ring
  // on its initial key.
  useEffect(() => {
    setRingFloat(initialIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const focusIndex = n > 0 ? ((Math.round(ringFloat) % n) + n) % n : 0;

  useEffect(() => {
    onFocusItem?.(items[focusIndex], focusIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusIndex, resetKey]);

  if (n === 0) return null;

  const rotate = (delta: number) => setRingFloat((f) => Math.round(f) + delta);
  const bringTo = (i: number) => {
    let rel = ((i - ringFloat) % n + n) % n;
    if (rel > n / 2) rel -= n;
    setRingFloat((f) => f + rel);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    dragRef.current = { id: e.pointerId, x: e.clientX, float: ringFloat, moved: 0 };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* mouse */ }
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    drag.moved = Math.max(drag.moved, Math.abs(dx));
    if (drag.moved > 6) {
      setDragging(true);
      setRingFloat(drag.float - dx / 76); // drag left: next key swings round
    }
  };
  const endDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || e.pointerId !== drag.id) return;
    dragRef.current = null;
    setDragging(false);
    if (drag.moved > 6) suppressUntilRef.current = Date.now() + 350;
    setRingFloat((f) => Math.round(f)); // always snap to the nearest key
  };

  // Equispaced on the circle. With fewer than 4 options the keys still sit
  // on a 6-slot circle so neighbours stay readable at ±60°.
  const step = (Math.PI * 2) / (n <= 3 ? 6 : n);

  // No header row and no drag hint: the focused card, its peeking
  // neighbours and the oval track under them already say "this goes
  // round" without words.
  return (
    <div className="w-full">
      <div
        role="group"
        aria-label={`${title} keyring. Drag to rotate, tap the focused option to choose it.`}
        className={`relative h-[136px] touch-none select-none overflow-hidden ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
        style={{
          maskImage: "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)",
          WebkitMaskImage: "linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent)",
        }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); rotate(1); }
          if (e.key === "ArrowLeft") { e.preventDefault(); rotate(-1); }
        }}
      >
        {/* Ground: a soft shadowed oval the cards hover over, with a
            dashed elliptical track inside it — the circular pattern
            made visible, and the surface each card's drop shadow
            falls on as the ring turns. */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 left-1/2 h-16 w-[94%] -translate-x-1/2 rounded-[50%] blur-[3px]"
          style={{
            background: "radial-gradient(ellipse at center, rgba(29,58,44,0.30) 0%, rgba(29,58,44,0.16) 55%, transparent 72%)",
          }}
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-2 left-1/2 h-12 w-[86%] -translate-x-1/2 rounded-[50%] border border-dashed border-[var(--ink-panel)]/30"
        />
        {items.map((item, i) => {
          let rel = ((i - ringFloat) % n + n) % n;
          if (rel > n / 2) rel -= n;
          const ang = rel * step;
          const cos = Math.cos(ang);
          const sin = Math.sin(ang);
          // Folded vertical: far-side keys rise only ~10px above the
          // focused card's top edge instead of clearing it.
          const y = 14 - (1 - cos) * 15;
          const scale = Math.max(0.58, 1 - 0.22 * Math.abs(rel));
          const opacity = Math.max(0.72, 1 - 0.12 * Math.abs(rel));
          const focused = Math.abs(rel) < 0.5;
          // Light from above: the nearer a card is to the front of the
          // ring, the longer and darker the shadow it drops onto the
          // oval ground; far-side cards barely shadow at all. It
          // tracks rel continuously, so shadows sweep as you drag.
          const shadowDepth = Math.max(0, 1 - Math.abs(rel) * 0.28);
          return (
            <button
              key={item.id}
              type="button"
              tabIndex={focused ? 0 : -1}
              aria-current={focused ? "true" : undefined}
              aria-disabled={item.disabled || undefined}
              aria-label={`${item.ariaLabel}${focused ? " Focused — tap to choose." : " Tap to bring into focus."}`}
              onClick={() => {
                if (Date.now() < suppressUntilRef.current) return;
                if (!focused) { bringTo(i); return; }
                if (!item.disabled) item.onChoose();
              }}
              className={`absolute left-1/2 top-1/2 flex h-[92px] w-[min(196px,58vw)] flex-col items-center justify-center rounded-2xl px-3 pb-2 pt-3.5 text-center ${
                dragging ? "" : "transition-[transform,opacity,background-color] duration-300 ease-out motion-reduce:transition-none"
              } ${
                focused
                  ? "bg-[#f6dfae] text-[var(--ink-panel)] ring-2 ring-[var(--amber)]"
                  : "bg-[var(--surface)] text-[var(--text)] ring-1 ring-[var(--border)]"
              }`}
              style={{
                transform: `translate(-50%,-50%) translate(calc(${sin.toFixed(3)} * min(146px, 38vw)), ${y.toFixed(1)}px) rotate(${(rel * 6).toFixed(1)}deg) scale(${scale.toFixed(3)})`,
                filter: `drop-shadow(0 ${(7 + 9 * shadowDepth).toFixed(1)}px ${(6 + 9 * shadowDepth).toFixed(1)}px rgba(29,43,33,${(0.14 + 0.16 * shadowDepth).toFixed(2)}))`,
                opacity: item.disabled && focused ? 0.75 : opacity,
                zIndex: 30 - Math.round(Math.abs(rel) * 8),
                pointerEvents: Math.abs(rel) > 1.6 ? "none" : "auto",
              }}
            >
              {/* Keyring hole */}
              <span
                aria-hidden="true"
                className="absolute left-1/2 top-[5px] h-[9px] w-[9px] -translate-x-1/2 rounded-full border-[2.5px] border-[var(--ink-panel)]/45 bg-[var(--bg)]"
              />
              {item.tag && (
                <span className={`text-[8.5px] font-bold uppercase leading-none tracking-[0.14em] ${focused ? "text-[var(--amber)]" : "text-[var(--dim)]"}`}>
                  {item.tag}
                </span>
              )}
              <span
                className={`font-display mt-0.5 line-clamp-2 font-bold leading-[1.12] ${
                  item.label.length > 34 ? "text-[13.5px]" : "text-[15.5px]"
                } ${item.disabled ? "opacity-45" : ""}`}
              >
                {item.label}
              </span>
              {item.sub && (
                <span className={`mt-0.5 line-clamp-2 leading-tight ${
                  item.sub.length > 44 ? "text-[10.5px]" : "text-[11px]"
                } ${item.disabled ? "font-bold text-[var(--danger)]" : "font-semibold text-[var(--dim)]"}`}>
                  {item.sub}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function costLabel(a: Ability): string {
  switch (a.cost) {
    case "slot": return "1 slot";
    case "die": return "1 superiority die";
    case "poison": return "1 dose";
    case "potion": return "shared stock";
    case "once": return "once / adventure";
    case "wind": return "once / short rest";
    default: return a.melee ? "melee" : "at will";
  }
}

function HpBar({ hp, max, enemy = false }: { hp: number; max: number; enemy?: boolean }) {
  const pct = Math.max(0, Math.min(100, (hp / max) * 100));
  const color = pct > 50 ? "bg-[var(--accent)]" : pct > 25 ? "bg-[var(--amber)]" : "bg-[var(--danger)]";
  return (
    <span className={`mt-1 block h-[7px] w-full overflow-hidden rounded-full ${enemy ? "bg-[var(--ink-panel)]/15" : "bg-[var(--ink-panel)]/12"}`} aria-hidden="true">
      <span className={`block h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Camp scene: fills the middle of the camp screen. No labels, no caption —
// the party just lives there, and their lives are a state space, not a
// script. There is a pool of camp work (make the tent, make the fire, chop
// wood, cook, lay out the beds), each task with a progress bar at its prop.
// Each hero has energy to spend and their own probabilities of picking each
// activity, so Kael gravitates to the axe while Mira gravitates to the pot
// and the scene plays differently every day. Idle is a real state with a
// probability of leaving it toward any unfinished job; a completed task
// leaves the pool and its workers move on to what remains. When the pool is
// empty the day ends: dusk, night, sleep in the dark, morning, pack-up —
// and a fresh pool of work for the next day. Low-opacity name plates with a
// small energy bar float over their heads and travel with them.
// ---------------------------------------------------------------------------

type CampTaskId = "tent" | "fire" | "chop" | "cook" | "beds";
type CampActivity = CampTaskId | "idle";
type CampDayPhase = "work" | "dusk" | "night" | "morning" | "pack";
type CampSpot = { x: number; y: number; pose: SpriteState; flip?: boolean };
type CampHeroSim = {
  activity: CampActivity;
  energy: number; // 0..100, spent working, recovered idling/sleeping
  bout: number; // ticks in the current activity (travel + commitment)
  idleSpot: number; // index into CAMP_IDLE_SPOTS while idle
};
type CampSim = {
  phase: CampDayPhase;
  phaseTicks: number;
  tasks: Record<CampTaskId, number>; // work done, of CAMP_TASK_WORK
  heroes: Record<string, CampHeroSim>;
};

// The pool of work: how much each job takes, where it happens, the pose it
// is done in, and where its progress bar sits by its prop.
const CAMP_TASK_WORK: Record<CampTaskId, number> = {
  tent: 120, fire: 80, chop: 100, cook: 90, beds: 70,
};
const CAMP_TASKS: {
  id: CampTaskId;
  spot: CampSpot;
  bar: { left?: string; right?: string; bottom: string; transform?: string };
}[] = [
  { id: "tent", spot: { x: 29, y: 29, pose: "attack" }, bar: { left: "13%", bottom: "34%" } },
  { id: "fire", spot: { x: 47, y: 18, pose: "cast" }, bar: { left: "50%", bottom: "19%", transform: "translateX(-50%)" } },
  { id: "chop", spot: { x: 13, y: 10, pose: "attack" }, bar: { left: "17%", bottom: "4.5%", transform: "translateX(-50%)" } },
  { id: "cook", spot: { x: 79, y: 18, pose: "cast" }, bar: { right: "4%", bottom: "7.5%" } },
  { id: "beds", spot: { x: 39, y: 5, pose: "idle" }, bar: { left: "52%", bottom: "1.2%", transform: "translateX(-50%)" } },
];
const CAMP_TASK_SPOT: Record<CampTaskId, CampSpot> = Object.fromEntries(
  CAMP_TASKS.map((t) => [t.id, t.spot]),
) as Record<CampTaskId, CampSpot>;

// Idle spots: the first four are where heroes arrive from, then fireside
// and wandering spots around the clearing.
const CAMP_IDLE_SPOTS: CampSpot[] = [
  { x: 9, y: 14, pose: "idle" }, { x: 8, y: 27, pose: "idle" },
  { x: 16, y: 6, pose: "idle" }, { x: 22, y: 24, pose: "idle" },
  { x: 33, y: 13, pose: "idle" }, { x: 60, y: 11, pose: "idle", flip: true },
  { x: 47, y: 4, pose: "idle" }, { x: 68, y: 24, pose: "idle", flip: true },
  { x: 86, y: 8, pose: "idle", flip: true }, { x: 24, y: 18, pose: "idle" },
];
const CAMP_SLEEP_SPOTS: CampSpot[] = [
  { x: 27, y: 23, pose: "idle" }, { x: 53, y: 7, pose: "idle" },
  { x: 69, y: 17, pose: "idle", flip: true },
];
const CAMP_PACK_SPOTS: CampSpot[] = [
  { x: 39, y: 5, pose: "idle" }, { x: 74, y: 14, pose: "cast" },
  { x: 29, y: 29, pose: "attack", flip: true },
];

// Each hero's leanings: relative probability of picking each job (and how
// fast they work at it), how likely they are to leave idle on any tick,
// and the energy they start the day with.
const CAMP_PREFS: Record<string, {
  weights: Record<CampTaskId, number>;
  idleExit: number;
  energy: number;
}> = {
  kael: { weights: { tent: 5, fire: 2, chop: 6, cook: 1.5, beds: 2.5 }, idleExit: 0.52, energy: 92 },
  wren: { weights: { tent: 2, fire: 4, chop: 2, cook: 3, beds: 5 }, idleExit: 0.62, energy: 84 },
  mira: { weights: { tent: 2.5, fire: 3, chop: 1, cook: 6, beds: 4 }, idleExit: 0.48, energy: 88 },
  sable: { weights: { tent: 1.5, fire: 6, chop: 1, cook: 3.5, beds: 3 }, idleExit: 0.44, energy: 80 },
};
const CAMP_PREF_FALLBACK = {
  weights: { tent: 3, fire: 3, chop: 3, cook: 3, beds: 3 }, idleExit: 0.5, energy: 86,
};

function campPref(id: string) {
  return CAMP_PREFS[id] ?? CAMP_PREF_FALLBACK;
}

function freshCampSim(): CampSim {
  return {
    phase: "work",
    phaseTicks: 0,
    tasks: { tent: 0, fire: 0, chop: 0, cook: 0, beds: 0 },
    heroes: Object.fromEntries(HEROES.map((h, i) => [h.id, {
      activity: "idle" as CampActivity,
      energy: Math.max(40, Math.min(100, campPref(h.id).energy + Math.random() * 8 - 4)),
      bout: 0,
      idleSpot: i % CAMP_IDLE_SPOTS.length,
    }])),
  };
}

// Reduced motion: frozen at the fireside gather with the day's work done.
function settledCampSim(): CampSim {
  const sim = freshCampSim();
  for (const t of CAMP_TASKS) sim.tasks[t.id] = CAMP_TASK_WORK[t.id];
  HEROES.forEach((h, i) => {
    const hs = sim.heroes[h.id];
    if (hs) { hs.energy = 72; hs.bout = 99; hs.idleSpot = 4 + (i % 3); }
  });
  return sim;
}

// Weighted pick among the unfinished jobs. A job someone is already on is
// less likely to draw another pair of hands; a nearly-finished job draws
// help to close it out.
function pickCampTask(
  heroId: string,
  tasks: Record<CampTaskId, number>,
  workers: Record<string, CampHeroSim>,
  partyIds: string[],
  exclude?: CampTaskId,
): CampTaskId | null {
  const weights = campPref(heroId).weights;
  let total = 0;
  const options: { id: CampTaskId; w: number }[] = [];
  for (const t of CAMP_TASKS) {
    if (t.id === exclude || tasks[t.id] >= CAMP_TASK_WORK[t.id]) continue;
    const hands = partyIds.filter((id) => workers[id]?.activity === t.id).length;
    let w = weights[t.id] * (hands > 0 ? 0.55 : 1);
    if (tasks[t.id] / CAMP_TASK_WORK[t.id] > 0.75) w *= 1.35;
    options.push({ id: t.id, w });
    total += w;
  }
  if (!options.length || total <= 0) return null;
  let roll = Math.random() * total;
  for (const o of options) {
    roll -= o.w;
    if (roll <= 0) return o.id;
  }
  return options[options.length - 1]?.id ?? null;
}

// One tick of the state space (~450ms). Work drains energy and fills the
// pool's progress bars; idle recovers energy and rolls to leave; working
// heroes occasionally stop or switch. An empty pool ends the day.
function stepCampSim(sim: CampSim, partyIds: string[]): CampSim {
  const tasks = { ...sim.tasks };
  const heroes: Record<string, CampHeroSim> = Object.fromEntries(
    Object.entries(sim.heroes).map(([id, hs]) => [id, { ...hs }]),
  );
  const party = partyIds.filter((id) => heroes[id]);

  if (sim.phase !== "work") {
    const ticks = sim.phaseTicks + 1;
    for (const id of party) {
      const hs = heroes[id]!;
      hs.activity = "idle";
      hs.bout += 1;
      if (sim.phase === "night" || sim.phase === "morning" || sim.phase === "dusk") {
        hs.energy = Math.min(100, hs.energy + 2.2);
      }
    }
    if (sim.phase === "pack") {
      for (const t of CAMP_TASKS) tasks[t.id] = Math.max(0, tasks[t.id] - CAMP_TASK_WORK[t.id] / 9);
    }
    const span = sim.phase === "dusk" ? 6 : sim.phase === "night" ? 12 : sim.phase === "morning" ? 7 : 10;
    if (ticks < span) return { phase: sim.phase, phaseTicks: ticks, tasks, heroes };
    if (sim.phase === "pack") return freshCampSim(); // a new day, a fresh pool
    const next: CampDayPhase = sim.phase === "dusk" ? "night" : sim.phase === "night" ? "morning" : "pack";
    for (const id of party) heroes[id]!.bout = 0;
    return { phase: next, phaseTicks: 0, tasks, heroes };
  }

  // Work: progress toward completion, energy spent. Idle: energy back.
  const pace = Math.sqrt(3 / Math.max(1, party.length));
  for (const id of party) {
    const hs = heroes[id]!;
    hs.bout += 1;
    if (hs.activity !== "idle" && tasks[hs.activity] < CAMP_TASK_WORK[hs.activity]) {
      const rate = (1.35 + 0.42 * Math.sqrt(campPref(id).weights[hs.activity]))
        * pace * (0.72 + hs.energy / 180);
      tasks[hs.activity] = Math.min(CAMP_TASK_WORK[hs.activity], tasks[hs.activity] + rate);
      hs.energy = Math.max(0, hs.energy - 0.72);
    } else {
      hs.energy = Math.min(100, hs.energy + 1.05);
    }
  }

  // Decisions: finished jobs release their workers to the remaining pool;
  // idle heroes roll to leave idle (tired heroes mostly rest); working
  // heroes sometimes stop or switch after a committed bout.
  for (const id of party) {
    const hs = heroes[id]!;
    if (hs.activity !== "idle" && tasks[hs.activity] >= CAMP_TASK_WORK[hs.activity]) {
      hs.activity = "idle";
      hs.bout = 0;
      hs.idleSpot = 4 + Math.floor(Math.random() * (CAMP_IDLE_SPOTS.length - 4));
    } else if (hs.activity === "idle") {
      let exitP = campPref(id).idleExit * Math.max(0.25, Math.min(1.15, hs.energy / 80));
      if (hs.energy < 24) exitP = 0.02;
      else if (hs.energy < 42) exitP *= 0.35;
      if (Math.random() < exitP) {
        const task = pickCampTask(id, tasks, heroes, party);
        if (task) { hs.activity = task; hs.bout = 0; }
      } else if (hs.bout > 10 && Math.random() < 0.07) {
        hs.idleSpot = Math.floor(Math.random() * CAMP_IDLE_SPOTS.length);
        hs.bout = 0;
      }
    } else if (hs.bout >= 6) {
      const switchP = 0.06 + (hs.energy < 35 ? 0.14 : 0);
      if (Math.random() < switchP) {
        if (Math.random() < 0.55) {
          hs.activity = "idle";
          hs.idleSpot = 4 + Math.floor(Math.random() * (CAMP_IDLE_SPOTS.length - 4));
        } else {
          const task = pickCampTask(id, tasks, heroes, party, hs.activity);
          hs.activity = task ?? "idle";
        }
        hs.bout = 0;
      }
    }
  }

  const poolEmpty = CAMP_TASKS.every((t) => tasks[t.id] >= CAMP_TASK_WORK[t.id]);
  if (poolEmpty) {
    for (const id of party) { heroes[id]!.activity = "idle"; heroes[id]!.bout = 0; }
    return { phase: "dusk", phaseTicks: 0, tasks, heroes };
  }
  return { phase: "work", phaseTicks: 0, tasks, heroes };
}

function CampfireScene({ partyIds }: { partyIds: string[] }) {
  const [reducedMotion] = useState(
    () => typeof window !== "undefined"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [sim, setSim] = useState<CampSim>(() => (reducedMotion ? settledCampSim() : freshCampSim()));
  const partyKey = partyIds.join(",");

  useEffect(() => {
    if (reducedMotion) return;
    const ids = partyKey.split(",").filter(Boolean);
    const timer = setInterval(() => setSim((s) => stepCampSim(s, ids)), 450);
    return () => clearInterval(timer);
  }, [partyKey, reducedMotion]);

  const heroes = partyIds.slice(0, 3).map((id) => heroTpl(id));
  const progress = (id: CampTaskId) => Math.max(0, Math.min(1, sim.tasks[id] / CAMP_TASK_WORK[id]));
  const tent = progress("tent");
  const fire = progress("fire");
  const chop = progress("chop");
  const table = progress("cook");
  const bedroll = progress("beds");
  const dark = reducedMotion ? 0.22
    : sim.phase === "dusk" ? 0.48
    : sim.phase === "night" ? 0.84
    : sim.phase === "morning" ? 0.1
    : 0;
  const torch = reducedMotion ? 1
    : sim.phase === "dusk" || sim.phase === "night" ? fire
    : sim.phase === "work" && fire >= 1 ? 0.3
    : 0;
  const someoneCooking = heroes.some((h) => sim.heroes[h.id]?.activity === "cook");
  const steam = table >= 1 || (someoneCooking && fire > 0.25);
  const chopping = sim.phase === "work"
    && heroes.some((h) => {
      const hs = sim.heroes[h.id];
      return hs?.activity === "chop" && hs.bout >= 3;
    });
  const sleeping = sim.phase === "night";
  const propTransition = "opacity 1.1s ease, transform 1.3s ease";

  return (
    <figure className="mt-3 flex min-h-0 flex-1 flex-col">
      <div
        role="img"
        aria-label={`Camp: ${heroes.map((h) => h.name).join(", ")} living their camp day — each drifting between idling and the camp work that remains (tent, fire, wood, cooking, beds) as their energy allows, then sleeping as night falls, waking and packing up.`}
        className="relative isolate min-h-[260px] flex-1 overflow-hidden rounded-[var(--radius)] bg-[var(--surface)]/35 shadow-inner"
      >
        {/* Ground */}
        <span aria-hidden="true" className="absolute inset-x-[4%] bottom-[6%] h-[46%] rounded-[50%] bg-[var(--ink-panel)]/10" />
        <span aria-hidden="true" className="absolute inset-x-[14%] bottom-[3%] h-[30%] rounded-[50%] bg-[var(--ink-panel)]/8" />

        {/* Tent, back left — pitched and struck with the day */}
        <svg
          aria-hidden="true" viewBox="0 0 120 92"
          className="absolute bottom-[38%] left-[2%] w-[42%] max-w-[170px] origin-bottom"
          style={{
            transform: `scaleY(${0.1 + tent * 0.9})`,
            opacity: 0.55 + tent * 0.45,
            transition: propTransition,
          }}
        >
          <polygon points="60,4 116,88 4,88" fill="#c9b18c" />
          <polygon points="60,4 116,88 60,88" fill="#b39a72" />
          <polygon points="60,34 84,88 36,88" fill="#1d3a2c" />
          <polygon points="60,34 84,88 60,88" fill="#14261c" />
          <rect x="57" y="0" width="6" height="14" fill="#6b4a2b" />
          <polygon points="63,1 82,6 63,12" fill="#b3392e" />
          <line x1="10" y1="84" x2="2" y2="92" stroke="#8a6d4b" strokeWidth="2" />
          <line x1="110" y1="84" x2="118" y2="92" stroke="#8a6d4b" strokeWidth="2" />
        </svg>

        {/* Rope coil by the tent */}
        <span aria-hidden="true" className="absolute bottom-[34%] left-[30%] z-10">
          <svg viewBox="0 0 36 22" className="w-9">
            <ellipse cx="18" cy="14" rx="16" ry="7" fill="none" stroke="#a98a5b" strokeWidth="4" />
            <ellipse cx="18" cy="10" rx="11" ry="5" fill="none" stroke="#c2a06c" strokeWidth="4" />
            <path d="M30 16 q8 2 5 6" fill="none" stroke="#a98a5b" strokeWidth="3" strokeLinecap="round" />
          </svg>
        </span>

        {/* Torch stuck in the ground, back right — lit at dusk */}
        <span aria-hidden="true" className="absolute bottom-[40%] right-[6%] z-10 flex flex-col items-center">
          <svg
            viewBox="0 0 24 30" className="camp-torch-flame w-6 origin-bottom"
            style={{ opacity: torch, transform: `scale(${0.4 + torch * 0.6})`, transition: propTransition }}
          >
            <path d="M12 1 C16 8 19 12 19 18 a7 7 0 1 1 -14 0 C5 12 8 8 12 1Z" fill="#e07b24" />
            <path d="M12 9 C14.5 13 16 15.5 16 19 a4 4 0 1 1 -8 0 C8 15.5 9.5 13 12 9Z" fill="#ffd166" />
          </svg>
          <span className="-mt-1 block h-12 w-[5px] rounded bg-[#6b4a2b]" />
        </span>

        {/* Campfire, centre — logs always there, flames follow the day */}
        <span aria-hidden="true" className="absolute bottom-[24%] left-1/2 z-10 -translate-x-1/2">
          <svg viewBox="0 0 96 84" className="w-[104px] overflow-visible">
            <g style={{ opacity: fire, transition: "opacity 2.2s ease" }}>
              <circle className="camp-smoke" cx="48" cy="16" r="5" fill="rgba(247,242,228,0.75)" />
              <circle className="camp-smoke camp-smoke-late" cx="54" cy="10" r="4" fill="rgba(247,242,228,0.6)" />
            </g>
            <g
              style={{
                opacity: fire,
                transform: `scale(${0.35 + fire * 0.65})`,
                transformOrigin: "48px 62px",
                transition: propTransition,
              }}
            >
              <path className="camp-flame" d="M48 6 C58 24 66 34 66 48 a18 15 0 1 1 -36 0 C30 34 38 24 48 6Z" fill="#d95d1e" />
              <path className="camp-flame camp-flame-mid" d="M48 20 C55 32 60 39 60 49 a12 10.5 0 1 1 -24 0 C36 39 41 32 48 20Z" fill="#e8930c" />
              <path className="camp-flame camp-flame-core" d="M48 34 C52 41 55 45 55 51 a7 6 0 1 1 -14 0 C41 45 44 41 48 34Z" fill="#ffd166" />
            </g>
            <rect x="24" y="62" width="48" height="7" rx="3.5" fill="#6b4a2b" transform="rotate(9 48 65)" />
            <rect x="24" y="62" width="48" height="7" rx="3.5" fill="#54381f" transform="rotate(-9 48 65)" />
            <ellipse cx="18" cy="72" rx="9" ry="5" fill="#8d99ae" />
            <ellipse cx="38" cy="76" rx="10" ry="5" fill="#7d8590" />
            <ellipse cx="60" cy="76" rx="10" ry="5" fill="#8d99ae" />
            <ellipse cx="79" cy="72" rx="9" ry="5" fill="#7d8590" />
          </svg>
        </span>

        {/* Chopping stump, front left — the wood pile grows as the
            chopping job progresses */}
        <span aria-hidden="true" className="absolute bottom-[8%] left-[17%] z-10 block">
          <span className="mx-auto block h-[26px] w-[30px] rounded-t-md bg-[#8a6d4b]" />
          <span className="mx-auto -mt-[26px] block h-[9px] w-[30px] rounded-[50%] bg-[#d9bc8a] ring-1 ring-[#8a6d4b]" />
          {chopping && (
            <span className="camp-log-split absolute -top-3 left-1/2 block h-[16px] w-[9px] rounded-sm bg-[#c2a06c]" />
          )}
        </span>
        <span
          aria-hidden="true"
          className="absolute bottom-[7%] left-[24%] z-10 block origin-bottom-left"
          style={{ opacity: chop, transform: `scale(${0.3 + chop * 0.7})`, transition: propTransition }}
        >
          <span className="block h-[8px] w-[34px] rounded-full bg-[#6b4a2b]" />
          <span className="ml-2 -mt-[3px] block h-[8px] w-[30px] rounded-full bg-[#54381f]" />
          <span className="ml-4 -mt-[3px] block h-[8px] w-[24px] rounded-full bg-[#8a6d4b]" />
        </span>

        {/* Camp table + pot and pack, right — set up and folded away */}
        <span
          aria-hidden="true"
          className="absolute bottom-[12%] right-[3%] z-10 block origin-bottom"
          style={{
            opacity: table,
            transform: `scaleY(${0.25 + table * 0.75})`,
            transition: propTransition,
          }}
        >
          <span className="flex items-end gap-1.5 px-1">
            <span className="relative block h-[18px] w-[26px] rounded-b-xl bg-[#3e4a42]">
              {steam && (
                <span className="camp-steam absolute -top-2 left-1/2 block h-2.5 w-1 -translate-x-1/2 rounded-full bg-[var(--surface)]/90" />
              )}
            </span>
            <span className="block h-[20px] w-[18px] rounded-t-lg bg-[#a98a5b]">
              <span className="mx-auto mt-1 block h-[5px] w-[10px] rounded-full bg-[#6b4a2b]" />
            </span>
          </span>
          <span className="block h-[7px] w-[92px] rounded bg-[#8a6d4b]" />
          <span className="mx-2 flex justify-between">
            <span className="block h-6 w-[6px] bg-[#6b4a2b]" />
            <span className="block h-6 w-[6px] bg-[#6b4a2b]" />
          </span>
        </span>

        {/* Bedroll, front centre — unrolled for the night, rolled at dawn */}
        <span aria-hidden="true" className="absolute bottom-[4%] left-[43%] z-10 block h-[16px] w-[86px]">
          <span
            className="absolute inset-y-0 left-0 block w-full origin-left rounded-md bg-[#31597f]"
            style={{ transform: `scaleX(${0.18 + bedroll * 0.82})`, transition: propTransition }}
          />
          <span className="absolute inset-y-0 left-0 block w-[16px] rounded-full bg-[#3e6b99] ring-1 ring-[#274a6b]" />
        </span>

        {/* The pool of work: a progress bar by each unfinished job's
            prop. A completed job's bar leaves the pool with it. */}
        {sim.phase === "work" && CAMP_TASKS.map((t) => {
          const p = progress(t.id);
          if (p >= 1) return null;
          return (
            <span
              key={t.id}
              aria-hidden="true"
              className="absolute z-30 block h-[5px] w-[46px] overflow-hidden rounded-full bg-[var(--ink-panel)]/25 ring-1 ring-[var(--surface)]/50"
              style={t.bar}
            >
              <span
                className="block h-full rounded-full bg-[var(--amber)]"
                style={{ width: `${p * 100}%`, transition: "width 0.5s ease" }}
              />
            </span>
          );
        })}

        {/* The party, living their day; name plates with an energy bar
            ride above their heads. Where each hero stands — and whether
            they are working or idling — comes from the state space. */}
        {heroes.map((h, i) => {
          const hs = sim.heroes[h.id] ?? { activity: "idle" as CampActivity, energy: 80, bout: 99, idleSpot: 4 + i };
          let spot: CampSpot;
          let pose: SpriteState;
          let moving = false;
          if (sim.phase === "dusk" || sim.phase === "night" || sim.phase === "morning") {
            spot = CAMP_SLEEP_SPOTS[i] ?? CAMP_SLEEP_SPOTS[0]!;
            pose = sleeping ? "down" : sim.phase === "morning" ? "cast" : "idle";
            moving = sim.phase === "dusk" && hs.bout < 3;
          } else if (sim.phase === "pack") {
            spot = CAMP_PACK_SPOTS[i] ?? CAMP_PACK_SPOTS[0]!;
            pose = hs.bout < 3 ? "idle" : spot.pose;
            moving = hs.bout < 3;
          } else if (hs.activity === "idle") {
            spot = CAMP_IDLE_SPOTS[hs.idleSpot % CAMP_IDLE_SPOTS.length] ?? CAMP_IDLE_SPOTS[0]!;
            pose = "idle";
            moving = hs.bout < 3;
          } else {
            const base = CAMP_TASK_SPOT[hs.activity];
            // Hands on the same job stand side by side, not stacked:
            // spread by rank among that job's current workers.
            const sameJob = heroes.filter((o) => sim.heroes[o.id]?.activity === hs.activity);
            const rank = sameJob.findIndex((o) => o.id === h.id);
            const spread = (rank - (sameJob.length - 1) / 2) * 13;
            spot = {
              ...base,
              x: Math.max(7, Math.min(90, base.x + spread)),
              y: base.y + (rank % 2) * 2,
            };
            // Walk there idle, then settle into the work pose — nobody
            // chops wood mid-stride.
            pose = hs.bout < 3 ? "idle" : base.pose;
            moving = hs.bout < 3;
          }
          return (
            <span
              key={h.id}
              aria-hidden="true"
              className="absolute z-20 block -translate-x-1/2"
              style={{
                left: `${spot.x}%`,
                bottom: `${spot.y}%`,
                transition: "left 1.5s ease-in-out, bottom 1.5s ease-in-out",
              }}
            >
              <span className="pointer-events-none absolute -top-7 left-1/2 z-30 flex -translate-x-1/2 flex-col items-center gap-[3px]">
                <span className="whitespace-nowrap rounded-full bg-[var(--ink-panel)]/35 px-1.5 py-px text-[9px] font-bold tracking-wide text-[var(--surface)] opacity-60">
                  {h.name}
                </span>
                <span className="block h-[3.5px] w-[34px] overflow-hidden rounded-full bg-[var(--ink-panel)]/25 opacity-70">
                  <span
                    className={`block h-full rounded-full ${hs.energy > 35 ? "bg-[var(--accent)]" : "bg-[var(--amber)]"}`}
                    style={{ width: `${Math.max(0, Math.min(100, hs.energy))}%`, transition: "width 0.5s ease" }}
                  />
                </span>
              </span>
              {sleeping && (
                <span className="camp-zzz pointer-events-none absolute -top-12 right-0 z-30 font-display text-[13px] font-bold text-[var(--surface)]">
                  z
                </span>
              )}
              <span className="block" style={spot.flip ? { transform: "scaleX(-1)" } : undefined}>
                <span className={`block ${moving ? "camp-walk" : ""}`}>
                  <Sprite kind={h.sprite} state={pose} size="clamp(50px, 7.8dvh, 66px)" label="" />
                </span>
              </span>
            </span>
          );
        })}

        {/* Night falls over the whole scene */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-40 bg-[#0e1a2b]"
          style={{ opacity: dark, transition: "opacity 2.8s ease" }}
        />
        {/* Moon and stars, out while it's dark */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[45]"
          style={{ opacity: Math.max(0, dark - 0.25), transition: "opacity 2.8s ease" }}
        >
          <span className="absolute right-[12%] top-[7%] block h-6 w-6 rounded-full bg-[#f2e7c9] shadow-[0_0_18px_rgba(242,231,201,0.8)]" />
          {[[14, 10], [30, 6], [46, 13], [62, 7], [78, 15], [22, 20], [56, 20], [88, 26]].map(([x, y]) => (
            <span
              key={`${x}-${y}`}
              className="absolute block h-[3px] w-[3px] rounded-full bg-[#f7f2e4]"
              style={{ left: `${x}%`, top: `${y}%` }}
            />
          ))}
        </span>
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------------------
// Camp (the rest stop between stages): meta progress up top, and the run
// actions pinned to the bottom of the screen in thumb reach
// ---------------------------------------------------------------------------

function Camp({
  state, handedness, onToggleParty, onStart, onResume, onRetry, onAbandon,
}: {
  state: GameState;
  handedness: "right" | "left";
  onToggleParty: (id: string) => void;
  onStart: () => void;
  onResume: () => void;
  onRetry: () => void;
  onAbandon: () => void;
}) {
  const inRun = Boolean(state.runActive);
  // Party selection lives behind its own button beside Start: minimal
  // cards first, the full stat block one tap deeper in a modal. Camp
  // itself is no longer a wall of four full cards.
  const [partyOpen, setPartyOpen] = useState(false);
  const [inspectId, setInspectId] = useState<string | null>(null);
  const inspectHero = inspectId ? HEROES.find((h) => h.id === inspectId) ?? null : null;

  const toggleReason = (picked: boolean): string | null => {
    if (inRun) return "Party locked while a run is in progress.";
    if (picked && state.partyIds.length <= 2) return "Keep at least two heroes picked.";
    if (!picked && state.partyIds.length >= 3) return "Party full — remove someone first.";
    return null;
  };

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-3 pt-3">
        <p className="pr-12 text-[10px] font-bold tracking-[0.22em] text-[var(--ink-panel)]/70">A GAME-JAM ADVENTURE · LEVEL 3 PARTY</p>
        <h1 className="font-display mt-1 pr-12 text-[34px] font-bold leading-none text-[var(--ink-panel)]">The Stopped Mill</h1>
        <p className="mt-2 text-[14px] leading-snug text-[var(--ink-panel)]/85">
          The mill stopped because the village stopped noticing — an ember in the grain, the miller gone
          quiet, the river running low. Pick three heroes who notice and decide. Deferring feeds the fire.
        </p>


        <div className="mt-3 flex gap-1.5 text-center" aria-label="Meta progress">
          {[
            [`${state.meta.runs}`, "runs"],
            [`${state.meta.wins}`, "mills restarted"],
            [`${state.partyIds.length}/3`, "party picked"],
          ].map(([v = "", label = ""]) => (
            <div key={label} className="flex-1 rounded-2xl bg-[var(--surface)] px-2 py-2 shadow-sm">
              <span className="font-display block text-lg font-bold leading-none">{v}</span>
              <span className="text-[10px] font-bold tracking-widest text-[var(--dim)]">{label.toUpperCase()}</span>
            </div>
          ))}
        </div>

        <CampfireScene partyIds={state.partyIds} />

        {/* Continue / party / start over / abandon in one compact row at
            the bottom of the screen, in thumb reach — the stat tiles sit
            up above so the buttons never require reaching up the phone. */}
        <div className="mt-auto pt-3">
        {(() => {
          // Ordered by frequency of use from the thumb outwards:
          // Continue (or Retry / Start) nearest, then Party selection,
          // Start over, Abandon farthest. Right-handed mirrors the row
          // so Continue lands at the bottom right.
          const primary = (
        inRun && state.wiped ? (
          <button
            type="button" onClick={onRetry}
            aria-label="Retry the fight you wiped on"
            className="min-w-0 flex-1 rounded-2xl bg-[var(--danger)] px-2 py-2.5 font-display text-[15px] font-bold leading-tight text-white shadow-sm"
          >
            Retry fight
            <span className="block font-sans text-[10px] font-bold tracking-wide opacity-85">you wiped here</span>
          </button>
        ) : inRun ? (
          <button
            type="button" onClick={onResume}
            aria-label={`Continue run — stage ${state.stageIdx + 1} of 8`}
            className="min-w-0 flex-1 rounded-2xl bg-[var(--amber)] px-2 py-2.5 font-display text-[15px] font-bold leading-tight text-white shadow-sm"
          >
            Continue
            <span className="block font-sans text-[10px] font-bold tracking-wide opacity-85">stage {state.stageIdx + 1} of 8</span>
          </button>
        ) : null
          );
          const partyBtn = (
        <button
          type="button" onClick={() => setPartyOpen(true)} aria-haspopup="dialog"
          aria-label={`Party selection: ${state.partyIds.length} of 3 picked${inRun ? ", party locked while a run is in progress" : ""}. Open to choose heroes.`}
          className="min-w-0 flex-1 rounded-2xl bg-[var(--ink-panel)] px-2 py-2.5 font-display text-[15px] font-bold leading-tight text-[var(--surface)] shadow-sm"
        >
          Party selection
          <span className="block font-sans text-[10px] font-bold tracking-wide opacity-85">
            {state.partyIds.length}/3 picked{inRun ? " · locked" : ""}
          </span>
        </button>
          );
          const startBtn = (
        <button
          type="button" onClick={onStart} disabled={state.partyIds.length !== 3}
          aria-label={state.partyIds.length !== 3
            ? `Pick ${3 - state.partyIds.length} more heroes to start`
            : inRun ? "Start over (abandons current run)" : "Start the adventure"}
          className="min-w-0 flex-1 rounded-2xl bg-[var(--accent)] px-2 py-2.5 font-display text-[15px] font-bold leading-tight text-white shadow-sm disabled:opacity-40"
        >
          {state.partyIds.length !== 3
            ? `Pick ${3 - state.partyIds.length} more`
            : inRun ? "Start over" : "Start adventure ▸"}
          <span className="block font-sans text-[10px] font-bold tracking-wide opacity-85">
            {state.partyIds.length !== 3 ? "heroes needed" : inRun ? "abandons run" : "stage 1 of 8"}
          </span>
        </button>
          );
          const abandonBtn = (
        inRun ? (
          <button
            type="button" onClick={onAbandon}
            aria-label="Abandon current run (unlocks party)"
            className="min-w-0 flex-1 rounded-2xl border border-[var(--danger)] bg-[var(--surface)]/60 px-2 py-2.5 font-display text-[15px] font-bold leading-tight text-[var(--danger)] shadow-sm"
          >
            Abandon
            <span className="block font-sans text-[10px] font-bold tracking-wide opacity-85">unlocks party</span>
          </button>
        ) : null
          );
          const byFrequency = inRun
            ? [primary, partyBtn, startBtn, abandonBtn]
            : [startBtn, partyBtn];
          const ordered = handedness === "right" ? [...byFrequency].reverse() : byFrequency;
          return (
            <div className="flex gap-1.5">
              {ordered.map((btn, i) => (
                <span key={i} className="flex min-w-0 flex-1 [&>button]:w-full">{btn}</span>
              ))}
            </div>
          );
        })()}
        {inRun && state.wiped && (
          <p className="mt-1.5 text-[12px] font-semibold text-[var(--ink-panel)]/75">
            Continue is locked until you retry the fight you wiped on.
          </p>
        )}
        </div>

      </div>

      {/* Minimal party cards, partitioned sprite-left / info-right at the
          same card size: stats as a vertical bullet list in plain words
          (Health / Armour / Speed) instead of one line of abbreviations.
          Tap a card for the full stat block; the chip adds/removes. */}
      {partyOpen && (
        <div
          className="absolute inset-0 z-40 flex items-end bg-[var(--ink-panel)]/45"
          role="dialog" aria-modal="true" aria-label="Choose your party"
          onKeyDown={(e) => { if (e.key === "Escape") setPartyOpen(false); }}
        >
          <button
            type="button" aria-label="Close party selection"
            className="absolute inset-0 h-full w-full"
            onClick={() => setPartyOpen(false)}
          />
          <div className="sheet-up relative max-h-[86dvh] w-full overflow-y-auto rounded-t-3xl bg-[var(--surface)] p-4 pb-safe">
            <div className="mb-1 flex items-center justify-between">
              <h2 className="font-display text-xl font-bold">Choose your party</h2>
              <button
                type="button" aria-label="Close party selection" onClick={() => setPartyOpen(false)}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-2)] text-lg font-bold"
              >
                ×
              </button>
            </div>
            <p className="text-[12px] leading-snug text-[var(--dim)]">
              Four level-3 templates, three seats. Tap a card for the full stat block and abilities.
              Wren notices hidden options and paths; who you leave behind changes which lines exist.
              {inRun && <strong className="block pt-1 text-[var(--text)]">Party locked while a run is in progress — finish it or abandon it to change heroes.</strong>}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {HEROES.map((h) => {
                const picked = state.partyIds.includes(h.id);
                const reason = toggleReason(picked);
                return (
                  <div
                    key={h.id}
                    className={`rounded-2xl p-2.5 shadow-sm ${picked ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--surface-2)]"}`}
                  >
                    <button
                      type="button" onClick={() => setInspectId(h.id)} aria-haspopup="dialog"
                      aria-label={`View ${h.name}'s full card: ${h.subclass} ${h.className}, level 3, health ${h.maxHp}, armour ${h.ac}, speed ${h.speed}${picked ? ", in party" : ""}`}
                      className="flex w-full items-start gap-2 text-left"
                    >
                      <span className="shrink-0 pt-0.5">
                        <Sprite kind={h.sprite} size={44} label="" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="font-display block text-[16px] font-bold leading-tight">{h.name}</span>
                        <span className={`block text-[10.5px] font-bold leading-tight ${picked ? "opacity-85" : "text-[var(--dim)]"}`}>
                          {h.subclass} {h.className}
                        </span>
                        <span className="mt-1 block text-[10.5px] font-semibold leading-[1.35]">
                          <span className="block">• Health {h.maxHp}</span>
                          <span className="block">• Armour {h.ac}</span>
                          <span className="block">• Speed {h.speed}</span>
                          <span className={`block font-bold ${picked ? "text-[#f2d492]" : "text-[var(--amber)]"}`}>
                            • {h.resourceLabel} ×{h.resourceMax}{(h.slots2Max ?? 0) > 0 ? ` + ${h.slots2Max} stronger` : ""}
                          </span>
                          <span className="block">• Starts {h.defaultRow === "front" ? "up front" : "at the back"}</span>
                        </span>
                      </span>
                    </button>
                    <button
                      type="button" aria-pressed={picked} disabled={reason !== null}
                      aria-label={`${picked ? "Remove" : "Add"} ${h.name} ${picked ? "from" : "to"} party${reason ? `. ${reason}` : ""}`}
                      onClick={() => onToggleParty(h.id)}
                      className={`mt-2 w-full rounded-full px-2 py-1.5 text-[10px] font-bold tracking-widest disabled:opacity-50 ${
                        picked ? "bg-[var(--accent)] text-white" : "bg-[var(--surface)] text-[var(--ink-panel)] ring-1 ring-[var(--border)]"
                      }`}
                    >
                      {picked ? "IN PARTY ✓" : inRun ? "LOCKED" : state.partyIds.length >= 3 ? "PARTY FULL" : "+ ADD"}
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Full-size hero card, pushed up over the minimal cards. Backdrop
          shows around the sides; tap it or the X to go back. */}
      {inspectHero && (
        <div
          className="absolute inset-0 z-50 flex items-center justify-center bg-[var(--ink-panel)]/55 px-4 py-6"
          role="dialog" aria-modal="true" aria-label={`${inspectHero.name} full card`}
          onKeyDown={(e) => { if (e.key === "Escape") setInspectId(null); }}
        >
          <button
            type="button" aria-label={`Close ${inspectHero.name} card`}
            className="absolute inset-0 h-full w-full"
            onClick={() => setInspectId(null)}
          />
          <div className="sheet-up relative max-h-[88dvh] w-[min(92vw,440px)] overflow-y-auto rounded-3xl shadow-xl">
            <HeroFullCard hero={inspectHero} picked={state.partyIds.includes(inspectHero.id)} inRun={inRun} />
            <button
              type="button" aria-label={`Close ${inspectHero.name} card`} onClick={() => setInspectId(null)}
              className="absolute right-3 top-3 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--surface-2)] text-lg font-bold text-[var(--ink-panel)] shadow"
            >
              ×
            </button>
            <div className={`px-3 pb-3 ${state.partyIds.includes(inspectHero.id) ? "bg-[var(--ink-panel)]" : "bg-[var(--surface)]"}`}>
              {(() => {
                const picked = state.partyIds.includes(inspectHero.id);
                const reason = toggleReason(picked);
                return (
                  <button
                    type="button" aria-pressed={picked} disabled={reason !== null}
                    aria-label={`${picked ? "Remove" : "Add"} ${inspectHero.name} ${picked ? "from" : "to"} party${reason ? `. ${reason}` : ""}`}
                    onClick={() => onToggleParty(inspectHero.id)}
                    className="w-full rounded-2xl bg-[var(--accent)] px-4 py-3 font-display text-[16px] font-bold text-white shadow-sm disabled:opacity-50"
                  >
                    {reason ?? (picked ? `Remove ${inspectHero.name} from party` : `Add ${inspectHero.name} to party`)}
                  </button>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

// The full stat block, one tap deeper than the minimal party cards.
function HeroFullCard({ hero: h, picked, inRun }: { hero: HeroTemplate; picked: boolean; inRun: boolean }) {
  const mod = (v: number) => `${v >= 10 ? "+" : ""}${Math.floor((v - 10) / 2)}`;
  return (
    <article className={`p-3 text-left ${picked ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--surface)]"}`}>
      <div className="flex items-start gap-3 pr-10">
        <Sprite kind={h.sprite} size={56} label={h.name} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-display text-[18px] font-bold leading-tight">{h.name}</h3>
            <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ${picked ? "bg-[var(--accent)] text-white" : "bg-[var(--surface-2)]"}`}>
              {picked ? "IN PARTY ✓" : inRun ? "LOCKED" : "NOT IN PARTY"}
            </span>
          </div>
          <p className={`text-[11.5px] font-bold ${picked ? "opacity-85" : "text-[var(--dim)]"}`}>
            {h.subclass} {h.className} · Level 3 · HP {h.maxHp} · AC {h.ac} · Speed {h.speed} · {h.defaultRow} row
          </p>
          <p className={`text-[11.5px] font-bold ${picked ? "text-[#f2d492]" : "text-[var(--amber)]"}`}>
            {h.resourceShort}: {h.resourceDetail}
          </p>
        </div>
      </div>
      <p className={`mt-1.5 text-[12px] leading-snug ${picked ? "opacity-90" : "text-[var(--dim)]"}`}>{h.hook}</p>
      <div className="mt-2 grid grid-cols-6 gap-1 text-center" aria-label={`${h.name} ability scores`}>
        {Object.entries(h.stats).map(([k, v]) => (
          <span key={k} className={`rounded-lg px-0.5 py-1 ${picked ? "bg-white/10" : "bg-[var(--surface-2)]"}`}>
            <span className="block text-[8.5px] font-bold tracking-widest opacity-70">{k}</span>
            <span className="font-display block text-[13px] font-bold leading-tight">{v} ({mod(v)})</span>
          </span>
        ))}
      </div>
      <div className="mt-2">
        {h.abilities.map((a) => (
          <p key={a.id} className="text-[11.5px] leading-snug">
            <strong className="font-display">{a.name}</strong>
            <span className={picked ? "opacity-75" : "text-[var(--dim)]"}> ({costLabel(a)}) — {a.blurb}</span>
          </p>
        ))}
      </div>
      <p className={`mt-2 text-[12px] leading-snug ${picked ? "text-[#a8d5ba]" : "text-[var(--accent)]"}`}>
        <strong>Synergy:</strong> {h.synergy}
      </p>
    </article>
  );
}

// ---------------------------------------------------------------------------
// Party sheet: character state + sprite state controls
// ---------------------------------------------------------------------------

function PartySheet({
  state, inspectHero, setInspectHero, posePreview, setPosePreview,
}: {
  state: GameState;
  inspectHero: string | null;
  setInspectHero: (id: string) => void;
  posePreview: SpriteState;
  setPosePreview: (p: SpriteState) => void;
}) {
  const id = inspectHero && state.partyIds.includes(inspectHero) ? inspectHero : state.partyIds[0] ?? "kael";
  const t = heroTpl(id);
  const h = state.heroes[id]!;
  const poses: SpriteState[] = ["idle", "attack", "hurt", "cast", "down"];
  const [replay, setReplay] = useState(0);
  return (
    <div>
      <div className="flex gap-1.5" role="tablist" aria-label="Party members">
        {state.partyIds.map((pid) => (
          <button
            key={pid} type="button" role="tab" aria-selected={pid === id}
            aria-label={`Inspect ${heroTpl(pid).name}`}
            onClick={() => setInspectHero(pid)}
            className={`flex flex-1 flex-col items-center rounded-2xl px-2 py-1.5 ${pid === id ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--surface-2)]"}`}
          >
            <Sprite kind={heroTpl(pid).sprite} size={36} label="" />
            <span className="text-[11px] font-bold">{heroTpl(pid).name}</span>
          </button>
        ))}
      </div>

      <div className="mt-3 flex gap-3">
        <div className="flex shrink-0 flex-col items-center rounded-2xl bg-[var(--surface-2)] px-3 py-2">
          <Sprite key={`${id}-${posePreview}-${replay}`} kind={t.sprite} state={posePreview} size={100} label={`${t.name} sprite, ${posePreview} state`} />
          <span className="mt-1 text-[10px] font-bold tracking-widest text-[var(--dim)]">STATE: {posePreview.toUpperCase()}</span>
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-display text-lg font-bold leading-tight">{t.name}</h3>
          <p className="text-[12px] font-bold text-[var(--dim)]">{t.subclass} {t.className} · Level 3 · {h.row} row</p>
          <p className="mt-1 text-[13px] leading-snug">{t.hook}</p>
          <p className="mt-1 text-[12.5px] leading-snug text-[var(--accent)]"><strong>Synergy:</strong> {t.synergy}</p>
        </div>
      </div>

      <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Sprite state controls">
        {poses.map((p) => (
          <button
            key={p} type="button" aria-pressed={posePreview === p}
            aria-label={`Preview ${t.name} sprite in ${p} state`}
            onClick={() => { setPosePreview(p); setReplay((r) => r + 1); }}
            className={`rounded-full px-3 py-1.5 text-[12px] font-bold capitalize ${posePreview === p ? "bg-[var(--accent)] text-white" : "bg-[var(--surface-2)]"}`}
          >
            {p}
          </button>
        ))}
      </div>
      <p className="mt-1.5 text-[12px] leading-snug text-[var(--dim)]" aria-live="polite">
        {ANIMATION_NOTES[posePreview]} Tap a state again to replay it.
      </p>

      <dl className="mt-3 grid grid-cols-4 gap-1.5 text-center">
        {[
          [`${Math.max(0, h.hp)}/${t.maxHp}`, "HP"],
          [`${t.ac}`, "AC"],
          [(t.slots2Max ?? 0) > 0 ? `${h.resource}×1st + ${h.slots2 ?? 0}×2nd` : `${h.resource}/${t.resourceMax}`, t.resourceLabel],
          [t.speed, "Speed"],
          ...Object.entries(t.stats).map(([k, v]) => [`${v}`, k] as [string, string]),
        ].map(([v = "", label = ""]) => (
          <div key={label} className="rounded-xl bg-[var(--surface-2)] px-1 py-1.5">
            <dt className="text-[9px] font-bold tracking-widest text-[var(--dim)]">{label.toUpperCase()}</dt>
            <dd className="font-display text-[15px] font-bold leading-tight">{v}</dd>
          </div>
        ))}
      </dl>

      <h4 className="font-display mt-3 text-[15px] font-bold">Abilities</h4>
      <ul className="mt-1 flex flex-col gap-1.5">
        {t.abilities.map((a) => (
          <li key={a.id} className="rounded-xl bg-[var(--surface-2)] px-3 py-2">
            <strong className="font-display text-[14px]">{a.name}</strong>
            <span className="ml-2 text-[11px] font-bold text-[var(--amber)]">{costLabel(a)}</span>
            <span className="block text-[12.5px] leading-snug text-[var(--dim)]">{a.blurb}</span>
          </li>
        ))}
      </ul>
      {h.conditions.length > 0 && (
        <p className="mt-2 text-[13px] font-bold text-[var(--accent)]">Conditions: {h.conditions.join(", ")}</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Route sheet: the temporal map. A flowchart on a scrollable 2D surface —
// each decision made is a node, connected in the order it happened.
// Completed stages are green, the current stage dark green. Future stages
// are not shown at all (never grayed out in advance): they appear when the
// player reaches them. Branches not chosen are pruned — only the path
// actually taken is plotted.
// ---------------------------------------------------------------------------

function RouteSheet({ state, recap, setRecap }: {
  state: GameState;
  recap: string | null;
  setRecap: (r: string | null) => void;
}) {
  const ended = state.node === "ending";
  const stage = STAGES[state.stageIdx] ?? STAGES[0]!;
  // Saves from before the trail existed derive their path from flags.
  const trail = state.trail && state.trail.length > 0
    ? state.trail
    : Array.from({ length: state.stageIdx }, (_, i) => ({
        stageIdx: i, label: stageRecap(state, i), tag: undefined as string | undefined,
      }));
  type Node = { stageIdx: number; label: string; tag?: string; current: boolean };
  const nodes: Node[] = trail.map((t) => ({ ...t, current: false }));
  if (!ended) {
    const scene = SCENES[state.node] ?? SCENES.gate1!;
    nodes.push({
      stageIdx: state.stageIdx,
      label: state.inCombat
        ? `Fighting: ${state.enemies.filter((e) => e.hp > 0).map((e) => enemyTpl(e.templateId).name).join(", ") || "…"}`
        : scene.speaker,
      tag: "Now",
      current: true,
    });
  }
  const rowH = 96;
  const width = 540;
  const height = Math.max(rowH, nodes.length * rowH + 16);
  // Winding flowchart: nodes alternate across the surface.
  const xs = [150, 390, 270];
  const pos = nodes.map((_, i) => ({ x: xs[i % xs.length]!, y: 52 + i * rowH }));
  // Fit mode zooms the whole trajectory into the window at once — the
  // 540px-wide tree is wider than a phone, so at full size the right-hand
  // nodes sit off-screen until you scroll. Full size is one tap back.
  const [fit, setFit] = useState(true);
  const viewRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = viewRef.current;
    if (!el) return;
    const measure = () => setView({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [fit]);
  const scale = fit && view.w > 0 && view.h > 0
    ? Math.min(1, view.w / width, view.h / height)
    : 1;
  return (
    <div>
      <p className="text-[11px] font-bold tracking-[0.16em] text-[var(--dim)]">
        THE STOPPED MILL · RUN {Math.max(1, state.meta.runs)} · {stage.chip} · STAGE {state.stageIdx + 1}/8
      </p>
      <div className="mt-1 flex items-start justify-between gap-3">
        <p className="text-[12.5px] leading-snug text-[var(--dim)]">
          The decisions you made, in order. Roads not taken are pruned away;
          what lies ahead appears when you reach it.
        </p>
        <button
          type="button" aria-pressed={fit}
          aria-label={fit ? "Route is fitted to the window. Tap for full size." : "Fit the whole route in the window"}
          onClick={() => setFit((f) => !f)}
          className={`shrink-0 rounded-full px-3 py-1.5 text-[11px] font-bold tracking-wide shadow-sm ${
            fit ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--surface-2)] text-[var(--ink-panel)] ring-1 ring-[var(--border)]"
          }`}
        >
          {fit ? "⤢ FITTED" : "⤢ FIT WHOLE ROUTE"}
        </button>
      </div>
      <div
        ref={viewRef}
        className={`mt-3 max-h-[58dvh] overscroll-contain rounded-2xl bg-[var(--surface-2)] [-webkit-overflow-scrolling:touch] ${fit ? "flex items-center justify-center overflow-hidden" : "overflow-auto"}`}
        style={fit ? { height: "58dvh" } : undefined}
        role="region" aria-label={fit ? "Route map, whole trajectory fitted to the window." : "Route map. Scroll to follow your decisions."}
        tabIndex={0}
      >
        <div
          className="relative mx-auto"
          style={fit
            ? { width: width * scale, height: height * scale }
            : { width, height }}
        >
        <div
          className="relative origin-top-left"
          style={{ width, height, transform: fit ? `scale(${scale})` : undefined }}
        >
          <svg className="absolute inset-0" width={width} height={height} aria-hidden="true">
            {pos.slice(1).map((pt, i) => {
              const prev = pos[i]!;
              return (
                <path
                  key={i}
                  d={`M ${prev.x} ${prev.y + 34} C ${prev.x} ${prev.y + 62}, ${pt.x} ${pt.y - 62}, ${pt.x} ${pt.y - 34}`}
                  fill="none" stroke="var(--accent)" strokeWidth="3" strokeDasharray="1 7" strokeLinecap="round"
                />
              );
            })}
          </svg>
          {nodes.map((n, i) => {
            const st = STAGES[n.stageIdx] ?? STAGES[0]!;
            const done = !n.current;
            const cls = `absolute flex w-[216px] -translate-x-1/2 -translate-y-1/2 flex-col items-center rounded-2xl px-3 py-2 text-center shadow-sm ${
              n.current ? "bg-[var(--ink-panel)] text-[var(--surface)]" : "bg-[var(--accent)] text-[var(--on-accent)]"
            }`;
            const inner = (
              <>
                <span className="text-[9px] font-bold tracking-[0.18em] opacity-80">
                  {done ? "✓ " : ""}{st.chip}{n.tag ? ` · ${n.tag.toUpperCase()}` : ""}
                </span>
                <span className="mt-0.5 text-[12px] font-bold leading-snug">{n.label}</span>
              </>
            );
            const style = { left: pos[i]!.x, top: pos[i]!.y };
            return done ? (
              <button
                key={i} type="button" className={cls} style={style}
                aria-label={`${st.title}, completed. Tap for recap.`}
                onClick={() => setRecap(recap === stageRecap(state, n.stageIdx) ? null : stageRecap(state, n.stageIdx))}
              >
                {inner}
              </button>
            ) : (
              <div key={i} className={cls} style={style} aria-label={`${st.title}, current stage`}>
                {inner}
              </div>
            );
          })}
        </div>
        </div>
      </div>
      {recap && (
        <button
          type="button" onClick={() => setRecap(null)} aria-label={`Recap: ${recap} Tap to dismiss.`}
          className="mt-2 w-full rounded-xl bg-[var(--surface-2)] px-3 py-2 text-left text-[12.5px] font-semibold leading-snug text-[var(--ink-panel)] ring-1 ring-[var(--accent)]"
        >
          {recap} <span aria-hidden="true" className="opacity-60">×</span>
        </button>
      )}
    </div>
  );
}

// Inventory sheet: what the top-right pill used to hold, plus anything the
// party is actually carrying. Nothing here needs permanent screen space.
function InventorySheet({ state }: { state: GameState }) {
  const carried: { label: string; detail: string }[] = [
    ...(state.flags.hasKey ? [{ label: "Mill key", detail: "Harlan's key to the great lock." }] : []),
    ...(state.flags.foundLantern ? [{ label: "Harlan's lantern", detail: "Steady light — holds fear off at the fire." }] : []),
    ...(state.sharpened ? [{ label: "Sharpened edges", detail: "+1 damage for the party." }] : []),
    ...(state.flags.catFreed ? [{ label: "The mill cat's regard", detail: "She guards the hatch; no embers will gather." }] : []),
  ];
  return (
    <div>
      <div className="grid grid-cols-3 gap-1.5 text-center">
        {[
          [`${state.gold} gp`, "Gold"],
          [`🧪 ${state.potions}`, "Healing potions"],
          [`🔥 ${state.fire}`, "Fire growth"],
        ].map(([v = "", label = ""]) => (
          <div key={label} className="rounded-2xl bg-[var(--ink-panel)] px-2 py-2.5 text-[#f2d492]">
            <span className="font-display block text-lg font-bold leading-none">{v}</span>
            <span className="mt-1 block text-[9.5px] font-bold tracking-widest opacity-80">{label.toUpperCase()}</span>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[12.5px] leading-snug text-[var(--dim)]">
        Potions heal an ally 2d4+2 from shared party stock. Fire growth is what
        deferring costs — each point makes the fire at the end bigger.
      </p>
      {carried.length > 0 && (
        <>
          <h3 className="font-display mt-3 text-[15px] font-bold">Carried</h3>
          <ul className="mt-1 flex flex-col gap-1.5">
            {carried.map((item) => (
              <li key={item.label} className="rounded-xl bg-[var(--surface-2)] px-3 py-2">
                <strong className="font-display text-[14px]">{item.label}</strong>
                <span className="block text-[12.5px] leading-snug text-[var(--dim)]">{item.detail}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
