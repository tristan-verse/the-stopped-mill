// Pixel sprite assets + frame-by-frame animation, built on the
// pixel-sprite-animation skill (distilled from Pixel Overload, AdamCYounis,
// MortMort, Penusbmic, Saultoons, Brandon James Greer on YouTube):
// 8-12 FPS stepped holds, key poses first, 1-2 anticipation frames before
// every attack/cast, squash & stretch of +-1px, smear frames on fast
// swings, follow-through/overshoot, idle breathing (1px torso shift +
// delayed blink), and the hit-feedback triad (impact frame + hurt flash +
// spark at once). Each state is a real sequence of pixel frames derived
// from the base grid -- lean, recoil, squash, blink, flash, slash arcs,
// sparks, dust -- not a CSS bob of a single drawing.
//
// Sprite packs were researched on itch.io (see Design Notes in game.ts),
// but itch.io's free-download flow could not be completed from the build
// environment, so these remain original hand-authored grids, re-animated
// to the skill's frame budgets. No pack art is used or claimed.

import { useEffect, useMemo, useState } from "react";

export type SpriteKind =
  | "fighter" | "rogue" | "cleric" | "warlock"
  | "goblin" | "archer" | "shaman" | "brute" | "chief"
  | "tam" | "sniv" | "fairy" | "wolf" | "bell" | "flame" | "smoke" | "cat"
  | "imp" | "spitter" | "boss";

export type SpriteState = "idle" | "attack" | "hurt" | "cast" | "down";

type SpriteDef = { palette: Record<string, string>; rows: string[] };

const K = "#22301f"; // outline

const SPRITES: Record<SpriteKind, SpriteDef> = {
  fighter: {
    palette: { k: K, r: "#b3392e", m: "#c8ccd4", d: "#7d8590", s: "#e8b48c", a: "#3e5c76", g: "#d9a441", w: "#f4f1e6", e: "#1c1c1c" },
    rows: [
      "....rrrr....",
      "...rmmmmr...",
      "..mmmmmmmm..",
      "..mssssssm..",
      "..msessems..",
      "...ssssss...",
      ".ddaaaaaadd.",
      "dwwaagggaawwd",
      "dwmaaaaaamwd",
      ".dmaaaaaamd.",
      "..aa....aa..",
      "..dd....dd..",
      ".kkk....kkk.",
    ],
  },
  rogue: {
    palette: { k: K, h: "#2e6b4f", d: "#1d4633", s: "#d99e73", e: "#1c1c1c", a: "#5b4632", b: "#8a6d4b", m: "#c8ccd4", r: "#b3392e" },
    rows: [
      "....hhhh....",
      "...hhhhhh...",
      "..hhssssh...",
      "..hsessesh..",
      "...ssssss...",
      ".ddhhhhhhdd.",
      "dhhaaaaaahhd",
      "dhaabbbbaahm",
      ".dhaaaaaahd.",
      "..aa....aa..",
      "..dd....dd..",
      ".kkk....kkk.",
      "............",
    ],
  },
  cleric: {
    palette: { k: K, h: "#6b4a2b", s: "#f0c297", e: "#1c1c1c", w: "#f4f1e6", g: "#d9a441", y: "#ffd166", a: "#31597f", m: "#c8ccd4" },
    rows: [
      "...hhhhhh...",
      "..hhhhhhhh..",
      "..hssssssh..",
      "..hsessesh..",
      "...ssssss...",
      ".wwaaaaaaww.",
      "wwwaagyggaawm",
      "wwaaaaaaaaam",
      ".waaaaaaaaw.",
      "..wwwwwwww..",
      "..ww....ww..",
      ".kkk....kkk.",
      "............",
    ],
  },
  warlock: {
    palette: { k: K, p: "#4b2e63", d: "#2e1c40", s: "#c9a0dc", e: "#ffd166", a: "#241533", c: "#9b5de5", m: "#e0aaff" },
    rows: [
      ".p........p.",
      ".pp.pppp.pp.",
      "..pppppppp..",
      "..pssssssp..",
      "..pseesse p.".replace(" ", "s"),
      "...ssssss...",
      ".ddppppppdd.",
      "ddpaacccapmd",
      "dpaaaaaaaapm",
      ".dpaaaaaapd.",
      "..aa....aa..",
      "..dd....dd..",
      ".kkk....kkk.",
    ],
  },
  goblin: {
    palette: { k: K, g: "#6a994e", d: "#386641", s: "#a7c957", e: "#bc4749", a: "#6b4a2b", m: "#c8ccd4" },
    rows: [
      ".g........g.",
      ".gg.gggg.gg.",
      "..gggggggg..",
      "..gseeseg...",
      "...gssssg...",
      "....gggg....",
      ".ddaaaaaadd.",
      "dgaaaaaaaagm",
      ".daaaaaaad..",
      "..aa....aa..",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
    ],
  },
  archer: {
    palette: { k: K, g: "#588157", d: "#344e41", s: "#a7c957", e: "#bc4749", a: "#588157", b: "#8a6d4b", w: "#f4f1e6" },
    rows: [
      ".g........g.",
      ".gg.gggg.gg.",
      "..gggggggg..",
      "..gseeseg.b.",
      "...gssssg.bw",
      "....gggg..b.",
      ".ddaaaaaadb.",
      "dgaaaaaaagb.",
      ".daaaaaaad.b",
      "..aa....aa..",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
    ],
  },
  shaman: {
    palette: { k: K, g: "#6a994e", s: "#a7c957", e: "#ffd166", a: "#7f5539", d: "#5c3d24", b: "#b08968", r: "#b3392e", w: "#f4f1e6" },
    rows: [
      "..r..rr..r..",
      "...wwwwww...",
      "..wggggggw..",
      "..gseeseg...",
      "...gssssg.b.",
      "....gggg..b.",
      ".ddaaaaaadb.",
      "dgaarrraagb.",
      ".daaaaaaad.b",
      "..aaaaaaaa..",
      "..dd....dd..",
      ".kkk....kkk.",
      "............",
    ],
  },
  brute: {
    palette: { k: K, g: "#7a8450", d: "#4c5530", s: "#b5bd89", e: "#bc4749", a: "#5c3d24", m: "#9aa3ad", r: "#8c2f26" },
    rows: [
      "...mmmmmm...",
      "..mmmmmmmm..",
      "..gssssssg..",
      "..gseeseg...",
      "...ssssss...",
      ".ddaaaaaadd.",
      "dgaarrrraagm",
      "dgaaaaaaaagm",
      ".daaaaaaad..",
      "..aa....aa..",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
    ],
  },
  chief: {
    palette: { k: K, g: "#6a994e", s: "#a7c957", e: "#bc4749", a: "#8c2f26", d: "#5e2019", y: "#d9a441", m: "#c8ccd4", w: "#f4f1e6" },
    rows: [
      "..y.y..y.y..",
      "...yyyyyy...",
      "..gggggggg..",
      "..gseeseg...",
      "...gwwwwg...",
      "....gggg....",
      ".ddaaaaaadd.",
      "dgaayyyyaagm",
      "dgaaaaaaaagm",
      ".daaaaaaad..",
      "..aa....aa..",
      ".kkk....kkk.",
      "............",
    ],
  },
  tam: {
    palette: { k: K, s: "#e8b48c", e: "#1c1c1c", w: "#e9e4d8", a: "#7a6a53", d: "#57493a", b: "#8a6d4b" },
    rows: [
      "....wwww....",
      "...wwwwww...",
      "..wssssssw..",
      "..wsessew...",
      "..wwwwwwww..",
      "...wwwwww.b.",
      ".ddaaaaaadb.",
      "dsaaaaaaaab.",
      ".daaaaaaad.b",
      "..aa....aa..",
      "..dd....dd..",
      ".kkk....kkk.",
      "............",
    ],
  },
  sniv: {
    palette: { k: K, g: "#7fb069", d: "#386641", s: "#c5d86d", e: "#1c1c1c", a: "#9c6644", y: "#d9a441" },
    rows: [
      ".g........g.",
      ".gg.gggg.gg.",
      "..gggggggg..",
      "..gseeseg...",
      "...gssssg...",
      "....gggg....",
      ".ddaaaaaadd.",
      "dgaayyyyaag.",
      ".daaaaaaad..",
      "..aa....aa..",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
    ],
  },
  fairy: {
    palette: { k: K, w: "#cfe8ef", s: "#f0c297", e: "#1c1c1c", h: "#e9c46a", a: "#2a9d8f", y: "#ffd166" },
    rows: [
      "ww..hhhh..ww",
      "www.hhhh.www",
      ".wwssssssww.",
      "..hsessesh..",
      "...ssssss...",
      "ww.aaaaaa.ww",
      "wwwaaaaaawww",
      ".w.aaaaaa.w.",
      "....aaaa....",
      "....a..a....",
      "...y....y...",
      "............",
      "............",
    ],
  },
  wolf: {
    palette: { k: K, g: "#6c757d", d: "#495057", s: "#adb5bd", e: "#bc4749", w: "#f4f1e6" },
    rows: [
      "............",
      ".dd......dd.",
      ".dgd....dgd.",
      "..gggggggg..",
      ".gsegggggesg",
      ".gssggggssg.",
      "..gwwwwwwg..",
      "...gggggg...",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
      "............",
      "............",
    ],
  },
  bell: {
    palette: { k: K, y: "#d9a441", d: "#a8742a", w: "#f2d492", b: "#6b4a2b" },
    rows: [
      "....bbbb....",
      ".....yy.....",
      "....yyyy....",
      "...ywwwwy...",
      "...ywyyyy...",
      "..ywwyyyyy..",
      "..ywyyyyyy..",
      ".yyyyyyyyyy.",
      ".dddddddddd.",
      "....yyyy....",
      ".....yy.....",
      "............",
      "............",
    ],
  },
  flame: {
    palette: { k: K, r: "#c1440e", o: "#e76f51", y: "#f4a261", w: "#ffd166", e: "#3d0c02" },
    rows: [
      ".....r......",
      "....ror.....",
      "...rooor....",
      "..rooyo r...".replace(" ", "o"),
      "..roywwyor..",
      ".rooywwyoor.",
      ".royeewyeor.",
      ".rooywwyoor.",
      "..rooyyoor..",
      "...roooor...",
      "....rrrr....",
      "............",
      "............",
    ],
  },
  smoke: {
    palette: { k: K, g: "#6c757d", d: "#495057", s: "#adb5bd", e: "#ffd166", o: "#e76f51" },
    rows: [
      "...gggggg...",
      "..gssssssg..",
      ".gssggggssg.",
      ".gseggggesg.",
      "..gggggggg..",
      ".ddggggggdd.",
      "ddggooooggdd",
      ".dggggggggd.",
      "..gg....gg..",
      ".dd......dd.",
      "............",
      "............",
      "............",
    ],
  },
  cat: {
    palette: { k: K, g: "#8a6d4b", d: "#5c4632", s: "#c9a87c", e: "#1c1c1c", p: "#e8a2b4" },
    rows: [
      ".dd......dd.",
      ".dgd....dgd.",
      "..gggggggg..",
      "..gseeggesg.",
      "...gsspsg...",
      "....gggg....",
      ".ddggggggdd.",
      "dgssssssssgd",
      ".dggggggggd.",
      "..gg....gg..",
      ".kkk....kkk.",
      "............",
      "............",
    ],
  },
  // Ember Imp -- a small warning that learned to walk (horns, arms, feet).
  imp: {
    palette: { k: K, r: "#c1440e", o: "#e76f51", y: "#f4a261", w: "#ffd166", e: "#3d0c02", d: "#7a2a08" },
    rows: [
      ".d........d.",
      ".dd..rr..dd.",
      "...roooor...",
      "..rooyyoor..",
      "..roywwyor..",
      ".royeewyeor.",
      "drooywwyoord",
      ".drooyyoord.",
      "..rroooorr..",
      "...dd..dd...",
      "..ddd..ddd..",
      "............",
      "............",
    ],
  },
  // Spark Spitter -- open mouth, a spark always about to leave it.
  spitter: {
    palette: { k: K, r: "#c1440e", o: "#e76f51", y: "#f4a261", w: "#ffd166", e: "#3d0c02", d: "#7a2a08" },
    rows: [
      ".....r..w...",
      "....ror.....",
      "...roooor.w.",
      "..rooyyoor..",
      ".royeewyeor.",
      ".rooyee oor.".replace(" ", "y"),
      "drooyeeeeord",
      ".drooyyoord.",
      "..rroooorr..",
      "...dd..dd...",
      "..ddd..ddd..",
      "............",
      "............",
    ],
  },
  // The Fire, Made Big -- crown of flame, arms, a white-hot core.
  boss: {
    palette: { k: K, r: "#9c2b0a", o: "#e76f51", y: "#f4a261", w: "#ffd166", e: "#2b0701", d: "#5e1a05" },
    rows: [
      "r..r.rr.r..r",
      "rr.rroorr.rr",
      ".rrooyyoorr.",
      ".roywwwwyor.",
      "rroyeewyeorr",
      "drooywwyoord",
      "droowwww oord".replace(" ", "w"),
      ".droowwword.",
      ".drrooyyorrd",
      "..rrrooorrr.",
      "...dd...dd..",
      "..ddd...ddd.",
      "............",
    ],
  },
};

// ---- Frame animation engine --------------------------------------------------
// A frame is the base grid transformed in whole pixels (lean / recoil /
// squash / blink / flash) plus optional pixel FX (slash arc, impact spark,
// cast motes, dust). Holds are 70-220 ms: the stepped 8-12 FPS cadence the
// sources teach. Idle loops; attack/hurt/cast/down are one-shots that end
// on a settled pose, so a pose held by game state never freezes mid-swing.

type Fx = { x: number; y: number; c: string; w?: number; h?: number };
type Frame = {
  rows: string[];
  hold: number; // ms this drawing is held
  flash?: string; // silhouette colour swap (hurt / impact)
  grey?: boolean;
  fx?: Fx[];
  shadow?: number; // ground-shadow width factor (squash reads wider)
};

const W = 12;
const pad = (rows: string[]): string[] =>
  rows.map((r) => (r + ".".repeat(W)).slice(0, W));

function shiftX(rows: string[], dx: number): string[] {
  if (dx === 0) return rows;
  return rows.map((r) =>
    dx > 0 ? (".".repeat(dx) + r).slice(0, W) : (r.slice(-dx) + ".".repeat(-dx)).slice(0, W),
  );
}

/** Lean: top rows move dx, feet stay planted (no sliding feet). */
function lean(rows: string[], dx: number): string[] {
  return rows.map((r, y) => {
    const d = y < 5 ? dx : y < 9 ? Math.sign(dx) * Math.ceil(Math.abs(dx) / 2) : 0;
    return shiftX([r], d)[0] ?? r;
  });
}

/** Breathing exhale: everything above the hips drops 1px. */
function torsoDown(rows: string[]): string[] {
  const out = [...rows];
  for (let y = 8; y >= 1; y--) out[y] = rows[y - 1] ?? rows[y] ?? "";
  out[0] = ".".repeat(W);
  return out;
}

/** Squash: compress by dropping a mid row, body settles 1px lower/wider feel. */
function squash(rows: string[]): string[] {
  const out = [...rows];
  out.splice(8, 1);
  out.unshift(".".repeat(W));
  return out.slice(0, rows.length);
}

/** Stretch: duplicate a mid row, head rises 1px (full extension of a swing). */
function stretch(rows: string[]): string[] {
  const out = [...rows];
  out.splice(6, 0, rows[6] ?? "");
  return out.slice(0, rows.length);
}

function blink(rows: string[], def: SpriteDef): string[] {
  const skin = def.palette["s"] ? "s" : ".";
  return rows.map((r) => r.replaceAll("e", skin));
}

/** Collapse: sink the whole body toward the ground line, row by row. */
function sink(rows: string[], by: number): string[] {
  const out = Array.from({ length: rows.length }, () => ".".repeat(W));
  rows.forEach((r, y) => {
    const ny = Math.min(rows.length - 1, y + by);
    // merge instead of overwrite so the fallen pile keeps its silhouette
    const cur = out[ny] ?? ".".repeat(W);
    out[ny] = cur.split("").map((c, x) => (c !== "." ? c : r[x] ?? ".")).join("");
  });
  return out;
}

const ACCENT: Partial<Record<SpriteKind, string>> = {
  fighter: "#e8edf2", rogue: "#a7c957", cleric: "#ffd166", warlock: "#c77dff",
  goblin: "#c8ccd4", archer: "#f4f1e6", shaman: "#ffd166", brute: "#e8b48c",
  chief: "#ffd166", imp: "#ffd166", spitter: "#ffd166", boss: "#ffd166",
  flame: "#ffd166", smoke: "#e76f51", fairy: "#ffd166", wolf: "#e8edf2",
  tam: "#d9a441", sniv: "#ffd166", bell: "#ffd166", cat: "#e8a2b4",
};

const slashFx = (c: string, stage: 0 | 1): Fx[] =>
  stage === 0
    ? [
        { x: 11, y: 2, c }, { x: 12, y: 3, c }, { x: 12, y: 4, c, h: 2 },
        { x: 11, y: 6, c }, { x: 10, y: 7, c },
      ]
    : [
        { x: 12, y: 2, c }, { x: 13, y: 4, c, h: 3 }, { x: 12, y: 7, c },
        { x: 13, y: 3, c: "#ffffff" }, { x: 11, y: 8, c },
      ];

const sparkFx = (c: string): Fx[] => [
  { x: 12, y: 4, c: "#ffffff" }, { x: 13, y: 3, c }, { x: 13, y: 5, c },
  { x: 12, y: 2, c }, { x: 12, y: 6, c }, { x: 14, y: 4, c },
];

const moteFx = (c: string, stage: number): Fx[] => {
  const spots: [number, number][][] = [
    [[1, 9], [10, 10], [5, 11]],
    [[0, 7], [11, 8], [3, 10], [8, 11]],
    [[0, 4], [11, 5], [2, 7], [9, 8], [5, 1]],
    [[1, 2], [10, 3], [0, 6], [11, 7]],
  ];
  return (spots[stage] ?? spots[0] ?? []).map(([x, y]) => ({ x, y, c }));
};

const dustFx = (stage: number): Fx[] =>
  stage === 0
    ? [{ x: 0, y: 11, c: "#cbbfa3" }, { x: 11, y: 11, c: "#cbbfa3" }, { x: 1, y: 12, c: "#b7a888" }, { x: 10, y: 12, c: "#b7a888" }]
    : [{ x: -1, y: 10, c: "#cbbfa3" }, { x: 12, y: 10, c: "#cbbfa3" }, { x: 0, y: 12, c: "#b7a888", w: 2 }, { x: 10, y: 12, c: "#b7a888", w: 2 }];

const EMBER_KINDS: SpriteKind[] = ["imp", "spitter", "boss", "flame", "chief"];
const FLOAT_KINDS: SpriteKind[] = ["fairy", "smoke", "shaman"];

function framesFor(kind: SpriteKind, state: SpriteState): { frames: Frame[]; loop: boolean } {
  const def = SPRITES[kind];
  const base = pad(def.rows);
  const accent = ACCENT[kind] ?? "#ffd166";
  const ember = EMBER_KINDS.includes(kind);
  const floats = FLOAT_KINDS.includes(kind);

  if (state === "idle") {
    if (ember) {
      // Flame idle: tip flickers side to side, embers rise on their own rhythm.
      const tipL = lean(base, -1);
      const tipR = lean(base, 1);
      return {
        loop: true,
        frames: [
          { rows: base, hold: 150, fx: [{ x: 2, y: 1, c: accent }] },
          { rows: tipL, hold: 120, fx: [{ x: 9, y: 0, c: accent }] },
          { rows: stretch(base), hold: 150, fx: [{ x: 9, y: -1, c: accent }, { x: 1, y: 2, c: "#e76f51" }] },
          { rows: tipR, hold: 120 },
          { rows: base, hold: 170, fx: [{ x: 3, y: 0, c: "#e76f51" }] },
          { rows: blink(tipL, def), hold: 110 },
        ],
      };
    }
    if (floats) {
      // Hover: whole body drifts up/down 1px, wings/smoke lag behind.
      const up = sink(base, 0).map((_, y) => base[y + 1] ?? ".".repeat(W));
      return {
        loop: true,
        frames: [
          { rows: base, hold: 200, shadow: 0.8 },
          { rows: up, hold: 200, shadow: 0.65, fx: moteFx(accent, 0) },
          { rows: base, hold: 200, shadow: 0.8 },
          { rows: torsoDown(base), hold: 200, shadow: 0.9 },
          { rows: blink(base, def), hold: 130, shadow: 0.8 },
          { rows: base, hold: 220, shadow: 0.8 },
        ],
      };
    }
    // Breathing idle (AdamCYounis): inhale, feathered mid, exhale torso
    // down 1px, mid, and a blink on its own slower rhythm.
    const exhale = torsoDown(base);
    return {
      loop: true,
      frames: [
        { rows: base, hold: 210 },
        { rows: lean(base, 0), hold: 150 },
        { rows: exhale, hold: 230, shadow: 1.05 },
        { rows: base, hold: 150 },
        { rows: base, hold: 210 },
        { rows: blink(base, def), hold: 120 },
        { rows: exhale, hold: 230, shadow: 1.05 },
        { rows: base, hold: 170 },
      ],
    };
  }

  if (state === "attack") {
    // Penusbmic's three key poses -- prep, impact, recovery -- with a smear
    // frame carrying the swing. Anticipation telegraphs the move.
    return {
      loop: false,
      frames: [
        { rows: squash(lean(base, -1)), hold: 130, shadow: 1.1 }, // anticipation crouch
        { rows: lean(shiftX(base, -1), -2), hold: 120 }, // wind-up, weapon drawn back
        { rows: stretch(shiftX(base, 2)), hold: 70, fx: slashFx(accent, 0) }, // smear swing
        { rows: shiftX(base, 3), hold: 90, fx: [...slashFx(accent, 1), ...sparkFx(accent)] }, // impact
        { rows: lean(shiftX(base, 2), 1), hold: 120 }, // follow-through overshoot
        { rows: shiftX(base, 1), hold: 130 }, // recovery
        { rows: base, hold: 160 },
      ],
    };
  }

  if (state === "hurt") {
    // Two held frames first: the attacker's wind-up lands, then flash +
    // recoil + spark together (the hit-feedback triad, synchronised).
    return {
      loop: false,
      frames: [
        { rows: base, hold: 120 },
        { rows: base, hold: 110 },
        { rows: squash(shiftX(base, -2)), hold: 80, flash: "#ffffff", fx: sparkFx("#e76f51"), shadow: 1.15 },
        { rows: lean(shiftX(base, -2), -2), hold: 110, flash: "#d64541" },
        { rows: lean(shiftX(base, -1), -1), hold: 130 },
        { rows: base, hold: 160 },
      ],
    };
  }

  if (state === "cast") {
    // Wind-up glow builds, release is the brightest frame, motes follow
    // through and settle. Cleric gold, warlock violet, wraith ember.
    return {
      loop: false,
      frames: [
        { rows: squash(base), hold: 130, fx: moteFx(accent, 0), shadow: 1.1 },
        { rows: lean(base, -1), hold: 130, fx: moteFx(accent, 1) },
        { rows: stretch(base), hold: 110, fx: moteFx(accent, 2) },
        { rows: stretch(base), hold: 90, flash: accent, fx: [...moteFx("#ffffff", 2), ...sparkFx(accent)] },
        { rows: lean(base, 1), hold: 140, fx: moteFx(accent, 3) },
        { rows: base, hold: 160, fx: moteFx(accent, 0) },
        { rows: base, hold: 160 },
      ],
    };
  }

  // down: collapse, squash on ground contact, dust, settle grey. Holds.
  return {
    loop: false,
    frames: [
      { rows: lean(base, -2), hold: 110 },
      { rows: sink(squash(base), 2), hold: 110, fx: dustFx(0), shadow: 1.2 },
      { rows: sink(base, 4), hold: 130, fx: dustFx(1), shadow: 1.3 },
      { rows: sink(base, 5), hold: 200, grey: true, shadow: 1.3 },
      { rows: sink(blink(base, def), 5), hold: 400, grey: true, shadow: 1.3 },
    ],
  };
}

/** What each state is doing, shown beside the party-sheet state controls. */
export const ANIMATION_NOTES: Record<SpriteState, string> = {
  idle: "8-frame breathing loop — torso drops 1px on the exhale, blink on its own rhythm (flames flicker, fairies hover).",
  attack: "7 frames — anticipation crouch, wind-up, smear swing, impact flash + spark, follow-through overshoot, recovery.",
  hurt: "6 frames — held for the attacker's wind-up, then white flash, recoil and squash land with the impact spark.",
  cast: "7 frames — glow motes build through the wind-up, brightest release frame, particles follow through and settle.",
  down: "5 frames — collapse, squash on ground contact, dust puff, grey settle. It stays down; no loop.",
};

export function Sprite({
  kind,
  state = "idle",
  size = 72,
  flip = false,
  label,
}: {
  kind: SpriteKind;
  state?: SpriteState;
  size?: number | string;
  flip?: boolean;
  label: string;
}) {
  const def = SPRITES[kind];
  const { frames, loop } = useMemo(() => framesFor(kind, state), [kind, state]);
  const [idx, setIdx] = useState(0);
  const [reduced] = useState(
    () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );

  useEffect(() => {
    setIdx(0);
    if (reduced || frames.length < 2) return;
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    const step = () => {
      const hold = frames[i]?.hold ?? 150;
      timer = setTimeout(() => {
        if (i + 1 < frames.length) {
          i += 1;
          setIdx(i);
          step();
        } else if (loop) {
          i = 0;
          setIdx(0);
          step();
        }
      }, hold);
    };
    step();
    return () => clearTimeout(timer);
  }, [frames, loop, reduced]);

  // Reduced motion: show the state's key pose, held still.
  const keyIdx = state === "attack" || state === "cast" ? 3 : state === "down" ? frames.length - 1 : 0;
  const frame = frames[reduced ? keyIdx : Math.min(idx, frames.length - 1)] ?? frames[0]!;
  const rows = pad(frame.rows);

  const rects: React.ReactNode[] = [];
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      const ch = row[x] ?? ".";
      const fill = frame.flash ?? def.palette[ch];
      if (ch === "." || !fill) {
        x += 1;
        continue;
      }
      let end = x;
      while (end + 1 < row.length && row[end + 1] === ch) end += 1;
      rects.push(
        <rect key={`${y}-${x}`} x={x} y={y} width={end - x + 1} height={1} fill={fill} />,
      );
      x = end + 1;
    }
  });

  const shadowW = 8 * (frame.shadow ?? 1);
  return (
    <span
      role="img"
      aria-label={label}
      className="sprite"
      style={{
        width: size,
        height: size,
        transform: flip ? "scaleX(-1)" : undefined,
        filter: frame.grey ? "grayscale(0.85) opacity(0.75)" : undefined,
      }}
    >
      <svg viewBox="-2 -2 16 17" width="100%" height="100%" shapeRendering="crispEdges" aria-hidden="true">
        <ellipse cx={6} cy={12.6} rx={shadowW / 2} ry={0.7} fill="rgba(29,43,33,0.22)" />
        {rects}
        {(frame.fx ?? []).map((f, i) => (
          <rect key={`fx-${i}`} x={f.x} y={f.y} width={f.w ?? 1} height={f.h ?? 1} fill={f.c} />
        ))}
      </svg>
    </span>
  );
}
