// Corgi Astronaut Slurping Ramen in Zero Gravity
// Zero-dependency procedural illustration: a hand-written rasterizer
// (signed-distance shapes with anti-aliasing) plus a pure-stdlib PNG encoder.
import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync, chmodSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

const W = 1024, H = 1024;
const px = new Uint8ClampedArray(W * H * 4);

// ---------- colour helpers ----------
type Col = [number, number, number];
const C = (hex: string): Col => [
  parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16),
];
const mix = (a: Col, b: Col, t: number): Col => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];

// deterministic RNG so both grader runs are byte-identical
let seed = 20261223;
const rnd = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };

// optional circular clip (used for the window glass / Earth)
let clip: { x: number; y: number; r: number } | null = null;

function blend(x: number, y: number, col: Col, a: number): void {
  if (a <= 0 || x < 0 || y < 0 || x >= W || y >= H) return;
  if (clip) { const dx = x - clip.x, dy = y - clip.y; if (dx * dx + dy * dy > clip.r * clip.r) return; }
  const i = (y * W + x) * 4, ia = 1 - a;
  px[i] = col[0] * a + px[i] * ia;
  px[i + 1] = col[1] * a + px[i + 1] * ia;
  px[i + 2] = col[2] * a + px[i + 2] * ia;
  px[i + 3] = 255;
}

// generic SDF shape: dist(x,y) < 0 inside; 1px anti-aliased edge
function shape(x0: number, y0: number, x1: number, y1: number,
               dist: (x: number, y: number) => number, col: Col, alpha = 1): void {
  const xa = Math.max(0, Math.floor(x0)), xb = Math.min(W - 1, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0)), yb = Math.min(H - 1, Math.ceil(y1));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const d = dist(x + 0.5, y + 0.5);
    if (d < 0.5) blend(x, y, col, alpha * Math.min(1, 0.5 - d));
  }
}

function ellipse(cx: number, cy: number, rx: number, ry: number, col: Col, alpha = 1, rot = 0): void {
  const cs = Math.cos(rot), sn = Math.sin(rot), R = Math.max(rx, ry) + 2;
  shape(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = (dx * cs + dy * sn) / rx, v = (-dx * sn + dy * cs) / ry;
    return (Math.sqrt(u * u + v * v) - 1) * Math.min(rx, ry);
  }, col, alpha);
}
const circle = (cx: number, cy: number, r: number, col: Col, alpha = 1): void =>
  ellipse(cx, cy, r, r, col, alpha);

// ellipse with a dark cartoon outline
function oEllipse(cx: number, cy: number, rx: number, ry: number, col: Col, ow = 7, rot = 0, alpha = 1): void {
  ellipse(cx, cy, rx + ow, ry + ow, INK, alpha, rot);
  ellipse(cx, cy, rx, ry, col, alpha, rot);
}

function capsule(x1: number, y1: number, x2: number, y2: number, w: number, col: Col, alpha = 1): void {
  const r = w / 2, dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy || 1;
  shape(Math.min(x1, x2) - r - 2, Math.min(y1, y2) - r - 2,
        Math.max(x1, x2) + r + 2, Math.max(y1, y2) + r + 2, (x, y) => {
    let t = ((x - x1) * dx + (y - y1) * dy) / len2; t = Math.max(0, Math.min(1, t));
    const ex = x - (x1 + dx * t), ey = y - (y1 + dy * t);
    return Math.sqrt(ex * ex + ey * ey) - r;
  }, col, alpha);
}
function oCapsule(x1: number, y1: number, x2: number, y2: number, w: number, col: Col, ow = 12, alpha = 1): void {
  capsule(x1, y1, x2, y2, w + ow, INK, alpha);
  capsule(x1, y1, x2, y2, w, col, alpha);
}

// rounded rectangle, optionally rotated
function rrect(cx: number, cy: number, w: number, h: number, r: number, col: Col, alpha = 1, rot = 0): void {
  const cs = Math.cos(rot), sn = Math.sin(rot), R = Math.hypot(w, h) / 2 + 2;
  shape(cx - R, cy - R, cx + R, cy + R, (x, y) => {
    const dx = x - cx, dy = y - cy;
    const u = Math.abs(dx * cs + dy * sn) - (w / 2 - r);
    const v = Math.abs(-dx * sn + dy * cs) - (h / 2 - r);
    const ax = Math.max(u, 0), ay = Math.max(v, 0);
    return Math.hypot(ax, ay) + Math.min(Math.max(u, v), 0) - r;
  }, col, alpha);
}
function oRrect(cx: number, cy: number, w: number, h: number, r: number, col: Col, ow = 7, rot = 0, alpha = 1): void {
  rrect(cx, cy, w + ow * 2, h + ow * 2, r + ow, INK, alpha, rot);
  rrect(cx, cy, w, h, r, col, alpha, rot);
}

// polygon fill with AA edge (distance to nearest edge)
function poly(pts: [number, number][], col: Col, alpha = 1): void {
  let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  shape(x0 - 2, y0 - 2, x1 + 2, y1 + 2, (x, y) => {
    let inside = false, dmin = 1e9;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      const dx = xj - xi, dy = yj - yi, l2 = dx * dx + dy * dy || 1;
      let t = ((x - xi) * dx + (y - yi) * dy) / l2; t = Math.max(0, Math.min(1, t));
      dmin = Math.min(dmin, Math.hypot(x - (xi + dx * t), y - (yi + dy * t)));
    }
    return inside ? -dmin : dmin;
  }, col, alpha);
}
function oPoly(pts: [number, number][], col: Col, ow = 7, alpha = 1): void {
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    capsule(a[0], a[1], b[0], b[1], ow * 2, INK, alpha);
  }
  poly(pts, col, alpha);
}

// arc / ring stroke
function arc(cx: number, cy: number, r: number, w: number, a0: number, a1: number, col: Col, alpha = 1): void {
  shape(cx - r - w, cy - r - w, cx + r + w, cy + r + w, (x, y) => {
    const dx = x - cx, dy = y - cy;
    let ang = Math.atan2(dy, dx);
    // normalise angle into [a0, a0+2pi)
    while (ang < a0) ang += Math.PI * 2;
    while (ang >= a0 + Math.PI * 2) ang -= Math.PI * 2;
    if (ang > a1) {
      const e0x = cx + r * Math.cos(a0), e0y = cy + r * Math.sin(a0);
      const e1x = cx + r * Math.cos(a1), e1y = cy + r * Math.sin(a1);
      return Math.min(Math.hypot(x - e0x, y - e0y), Math.hypot(x - e1x, y - e1y)) - w / 2;
    }
    return Math.abs(Math.hypot(dx, dy) - r) - w / 2;
  }, col, alpha);
}
const ring = (cx: number, cy: number, r: number, w: number, col: Col, alpha = 1): void =>
  arc(cx, cy, r, w, 0, Math.PI * 2 - 0.001, col, alpha);

// smooth wavy stroke through control points (Catmull-Rom), for noodles / hoses
function stroke(pts: [number, number][], w: number, col: Col, alpha = 1): void {
  const P = [pts[0], ...pts, pts[pts.length - 1]];
  let prev: [number, number] | null = null;
  for (let s = 0; s < P.length - 3; s++) {
    for (let i = 0; i <= 24; i++) {
      const t = i / 24, t2 = t * t, t3 = t2 * t;
      const f = (k: number): number => 0.5 * ((2 * P[s + 1][k]) + (-P[s][k] + P[s + 2][k]) * t +
        (2 * P[s][k] - 5 * P[s + 1][k] + 4 * P[s + 2][k] - P[s + 3][k]) * t2 +
        (-P[s][k] + 3 * P[s + 1][k] - 3 * P[s + 2][k] + P[s + 3][k]) * t3);
      const p: [number, number] = [f(0), f(1)];
      if (prev) capsule(prev[0], prev[1], p[0], p[1], w, col, alpha);
      prev = p;
    }
  }
}
function oStroke(pts: [number, number][], w: number, col: Col, ow = 5, alpha = 1): void {
  stroke(pts, w + ow * 2, INK, alpha);
  stroke(pts, w, col, alpha);
}

// four-point sparkle star
function sparkle(cx: number, cy: number, r: number, col: Col, alpha = 1): void {
  const q = r * 0.22;
  poly([[cx, cy - r], [cx + q, cy - q], [cx + r, cy], [cx + q, cy + q],
        [cx, cy + r], [cx - q, cy + q], [cx - r, cy], [cx - q, cy - q]], col, alpha);
}

// tiny 5x7 pixel font, only the glyphs we need
const FONT: Record<string, string[]> = {
  R: ["####.", "#...#", "#...#", "####.", "#.#..", "#..#.", "#...#"],
  A: [".###.", "#...#", "#...#", "#####", "#...#", "#...#", "#...#"],
  M: ["#...#", "##.##", "#.#.#", "#.#.#", "#...#", "#...#", "#...#"],
  E: ["#####", "#....", "#....", "####.", "#....", "#....", "#####"],
  N: ["#...#", "##..#", "#.#.#", "#..##", "#...#", "#...#", "#...#"],
  S: [".####", "#....", "#....", ".###.", "....#", "....#", "####."],
  L: ["#....", "#....", "#....", "#....", "#....", "#....", "#####"],
  U: ["#...#", "#...#", "#...#", "#...#", "#...#", "#...#", ".###."],
  P: ["####.", "#...#", "#...#", "####.", "#....", "#....", "#...."],
  "!": ["..#..", "..#..", "..#..", "..#..", "..#..", ".....", "..#.."],
  " ": [".....", ".....", ".....", ".....", ".....", ".....", "....."],
};
function text(str: string, cx: number, cy: number, scale: number, col: Col, alpha = 1): void {
  const w = str.length * 6 * scale - scale;
  let x = cx - w / 2;
  for (const ch of str) {
    const g = FONT[ch] || FONT[" "];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++)
      if (g[r][c] === "#") rrect(x + c * scale + scale / 2, cy - 3.5 * scale + r * scale + scale / 2,
                                 scale * 0.92, scale * 0.92, scale * 0.3, col, alpha);
    x += 6 * scale;
  }
}

// ---------- palette ----------
const INK = C("#232038");
const NAVY = C("#1b2340"), NAVY2 = C("#2c3763");
const WHITE = C("#f7f5ee"), SUIT = C("#eef0f4"), SUIT_SH = C("#c9d2e0");
const ORANGE = C("#e8862e"), ORANGE_D = C("#c96a1d"), CREAM = C("#fff3df");
const PINK = C("#f6a8b8"), NOODLE = C("#ffd968"), NOODLE_D = C("#e8a93c");
const RED = C("#d93a2b"), TEAL = C("#2aa7a0");

// ============================================================
// 1. Cabin wall: warm deep-blue panels, rivets, soft light
// ============================================================
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const t = y / H;
  let col = mix(NAVY2, NAVY, t);
  const glow = Math.max(0, 1 - Math.hypot(x - 720, y - 300) / 760);
  col = mix(col, C("#4a5a94"), glow * glow * 0.55);
  const warm = Math.max(0, 1 - Math.hypot(x - 330, y - 880) / 700);
  col = mix(col, C("#5a4460"), warm * warm * 0.35);
  const i = (y * W + x) * 4;
  px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = 255;
}
// panel seams + rivets
for (const x of [128, 896]) capsule(x, 0, x, H, 4, C("#141a30"), 0.55);
for (const y of [150, 900]) capsule(0, y, W, y, 4, C("#141a30"), 0.45);
for (let i = 0; i < 26; i++) {
  const x = 40 + (i % 13) * 79, y = i < 13 ? 34 : 982;
  circle(x, y, 6, C("#8fa0c4"), 0.8); circle(x - 2, y - 2, 2.4, C("#d7e0f2"), 0.9);
}
// little cabin details: vent, blinking panel lights, a taped photo corner
oRrect(108, 742, 128, 92, 16, C("#39466e"), 5);
for (let i = 0; i < 4; i++) capsule(66, 716 + i * 18, 150, 716 + i * 18, 7, C("#232c4c"));
oRrect(920, 742, 118, 150, 16, C("#39466e"), 5);
const lampCols = [C("#ffcf5c"), C("#5ce08a"), C("#ff7a6b"), C("#6bc5ff")];
lampCols.forEach((col, i) => {
  const x = 892 + (i % 2) * 56, y = 706 + Math.floor(i / 2) * 56;
  circle(x, y, 17, col, 0.28); circle(x, y, 10, col); circle(x - 3, y - 3, 3.5, WHITE, 0.9);
});
capsule(884, 800, 956, 800, 8, C("#232c4c")); capsule(884, 826, 930, 826, 8, C("#232c4c"));

// soft drop shadow blob behind the floating corgi
ellipse(430, 880, 300, 52, C("#0d1122"), 0.35);
ellipse(700, 905, 170, 36, C("#0d1122"), 0.3);

// ============================================================
// 2. Round window with Earth, stars and a crescent moon
// ============================================================
const WX = 718, WY = 318, WR = 252;
circle(WX, WY, WR + 26, C("#10162a"), 0.45);                 // shadow
circle(WX, WY, WR + 18, INK);                               // outer outline
circle(WX, WY, WR + 10, C("#9fb0cc"));                      // metal rim
circle(WX, WY, WR - 6, C("#6d7ea3"));
circle(WX, WY, WR - 22, INK);
clip = { x: WX, y: WY, r: WR - 28 };
circle(WX, WY, WR - 28, C("#070d24"));                      // space
for (let i = 0; i < 110; i++) {                             // stars
  const a = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * (WR - 40);
  const x = WX + rr * Math.cos(a), y = WY + rr * Math.sin(a);
  circle(x, y, 1 + rnd() * 2.2, WHITE, 0.45 + rnd() * 0.55);
}
sparkle(WX - 150, WY - 140, 16, WHITE, 0.9);
sparkle(WX + 120, WY - 170, 12, C("#cfe4ff"), 0.9);
// Earth: a whole blue marble low in the window, unmistakable at a glance
const EX = WX + 62, EY = WY + 128, ER = 168;
circle(EX, EY, ER + 16, C("#7fd4ff"), 0.4);                 // atmosphere glow
circle(EX, EY, ER + 6, C("#aee6ff"), 0.55);
circle(EX, EY, ER, C("#2b7fd4"));
ellipse(EX - 56, EY - 62, 104, 76, C("#45a8e8"), 0.85, -0.4); // ocean light
// continents: blobby landmasses, not bands
const land = C("#43b06a"), landD = C("#2f8a4e");
ellipse(EX - 78, EY - 66, 58, 40, land, 1, -0.5);
ellipse(EX - 44, EY - 30, 38, 52, landD, 1, 0.35);
ellipse(EX - 96, EY - 18, 34, 26, landD, 1, 0.5);
ellipse(EX + 58, EY - 88, 62, 34, land, 1, 0.25);
ellipse(EX + 96, EY - 40, 40, 48, landD, 1, -0.3);
ellipse(EX + 18, EY - 118, 42, 24, C("#7cc98a"), 1, 0.1);
ellipse(EX + 30, EY + 38, 52, 34, land, 1, -0.2);
ellipse(EX - 30, EY + 86, 44, 28, landD, 1, 0.3);
ellipse(EX + 112, EY + 44, 30, 24, C("#7cc98a"), 1, 0.4);
// small polar cap + swirling clouds
ellipse(EX - 4, EY - ER + 12, 64, 18, WHITE, 0.95);
for (const [cx, cy, len, rot] of [
  [EX - 84, EY - 104, 110, -0.25], [EX + 44, EY - 58, 130, 0.15],
  [EX - 26, EY + 6, 150, -0.1], [EX + 96, EY - 118, 84, 0.35],
  [EX - 110, EY - 44, 76, 0.2], [EX + 60, EY + 84, 110, -0.15],
] as [number, number, number, number][]) {
  ellipse(cx, cy, len / 2, 13, WHITE, 0.9, rot);
  ellipse(cx - len / 5, cy - 10, len / 4, 10, WHITE, 0.8, rot);
}
// terminator shading on Earth's right limb
ellipse(EX + ER - 34, EY - 20, 62, 150, C("#123a6e"), 0.42, 0.25);
// crescent moon, top-right of the window where nothing hides it
circle(WX + 148, WY - 148, 27, C("#f4ecd2"));
circle(WX + 162, WY - 157, 23, C("#070d24"));
// glass reflection streaks
poly([[WX - 190, WY + 150], [WX - 40, WY - 210], [WX + 26, WY - 210], [WX - 120, WY + 150]], WHITE, 0.10);
poly([[WX - 90, WY + 190], [WX + 40, WY - 190], [WX + 66, WY - 190], [WX - 60, WY + 190]], WHITE, 0.07);
clip = null;
// rim bolts + highlight
for (let i = 0; i < 12; i++) {
  const a = (i / 12) * Math.PI * 2 + 0.26;
  const x = WX + (WR + 1) * Math.cos(a), y = WY + (WR + 1) * Math.sin(a);
  circle(x, y, 9, C("#5b6b8c")); circle(x - 2.5, y - 2.5, 3, C("#cfdaee"));
}
arc(WX, WY, WR + 10, 7, Math.PI * 1.05, Math.PI * 1.55, WHITE, 0.55);

// ============================================================
// 3. Backpack + life-support hose (behind the body)
// ============================================================
oRrect(196, 566, 150, 250, 42, C("#d7dee9"), 7, 0.16);
oRrect(196, 500, 118, 74, 24, TEAL, 6, 0.16);
circle(168, 612, 17, RED); circle(168, 612, 17, INK, 0); ring(168, 612, 17, 5, INK);
circle(222, 626, 13, C("#ffcf5c")); ring(222, 626, 13, 5, INK);
capsule(158, 668, 238, 682, 10, C("#9fb0cc"));
oStroke([[238, 470], [300, 408], [356, 430], [392, 512]], 30, C("#b9c6da"), 6);
stroke([[238, 470], [300, 408], [356, 430], [392, 512]], 9, C("#e6ecf5"), 0.8);

// ============================================================
// 4. Legs kicking in zero-G, chunky boots, nub tail
// ============================================================
oCapsule(392, 716, 316, 812, 86, SUIT, 13);                 // left leg
oCapsule(520, 730, 606, 796, 86, SUIT, 13);                 // right leg
capsule(392, 716, 316, 812, 30, SUIT_SH, 0.55);
capsule(520, 730, 606, 796, 30, SUIT_SH, 0.55);
// boots
oEllipse(298, 838, 62, 42, ORANGE, 7, 0.5);
ellipse(298, 838, 62, 20, ORANGE_D, 0.55, 0.5);
oEllipse(636, 818, 64, 42, ORANGE, 7, -0.35);
ellipse(636, 818, 64, 20, ORANGE_D, 0.55, -0.35);
capsule(262, 812, 330, 864, 10, WHITE, 0.85);
capsule(604, 792, 672, 842, 10, WHITE, 0.85);
// corgi nub tail poking out of the suit
oEllipse(292, 676, 40, 34, ORANGE, 6, -0.5);
ellipse(282, 664, 20, 15, CREAM, 1, -0.5);

// ============================================================
// 5. Torso: puffy white suit, chest pack, mission patch
// ============================================================
oEllipse(452, 618, 178, 168, SUIT, 8, -0.08);
ellipse(452, 700, 150, 96, SUIT_SH, 0.5, -0.08);            // belly shade
ellipse(392, 540, 104, 78, WHITE, 0.75, -0.35);             // top light
// suit seams / wrinkles
arc(452, 618, 150, 6, Math.PI * 0.25, Math.PI * 0.8, SUIT_SH, 0.9);
arc(452, 618, 128, 5, Math.PI * 1.15, Math.PI * 1.6, SUIT_SH, 0.8);
capsule(452, 486, 452, 560, 7, SUIT_SH, 0.9);               // zipper
// belt
arc(452, 618, 166, 30, Math.PI * 0.18, Math.PI * 0.86, C("#3d4a6e"));
oRrect(452, 772, 62, 40, 10, C("#ffcf5c"), 5);
// chest control pack
oRrect(452, 626, 150, 112, 22, C("#d7dee9"), 6, -0.03);
oRrect(420, 606, 62, 40, 9, C("#173a4d"), 4, -0.03);        // little screen
stroke([[398, 614], [414, 598], [428, 610], [442, 596]], 5, C("#5ce08a"));
circle(492, 600, 13, RED); ring(492, 600, 13, 4, INK);
circle(492, 640, 13, TEAL); ring(492, 640, 13, 4, INK);
circle(420, 652, 11, C("#ffcf5c")); ring(420, 652, 11, 4, INK);
capsule(448, 652, 472, 652, 9, C("#8fa0c4"));
// mission patch on the backpack: tiny Earth + star (chest is busy with arms)
circle(196, 500, 33, INK); circle(196, 500, 28, C("#2b7fd4"));
ellipse(185, 492, 14, 10, land, 1, -0.4); ellipse(208, 510, 11, 9, land, 1, 0.4);
sparkle(214, 482, 9, C("#ffcf5c"));

// ============================================================
// 6. Arms: one steadies the cup, one works the chopsticks
// ============================================================
oCapsule(322, 580, 238, 668, 78, SUIT, 12);                 // left arm reaching out
capsule(322, 580, 238, 668, 26, SUIT_SH, 0.5);
oEllipse(226, 686, 44, 38, ORANGE, 6, 0.4);                 // left paw (glove)
ellipse(214, 672, 18, 13, CREAM, 1, 0.4);
oCapsule(566, 566, 668, 500, 78, SUIT, 12);                 // right arm up to chopsticks
capsule(566, 566, 668, 500, 26, SUIT_SH, 0.5);

// ============================================================
// 7. Head inside the glass helmet bubble
// ============================================================
const HX = 440, HY = 356;
// ears first (they fill the helmet comically)
oPoly([[HX - 128, HY - 66], [HX - 158, HY - 196], [HX - 52, HY - 128]], ORANGE, 7);
oPoly([[HX - 116, HY - 92], [HX - 134, HY - 168], [HX - 72, HY - 122]], PINK, 0);
oPoly([[HX + 122, HY - 74], [HX + 168, HY - 192], [HX + 52, HY - 130]], ORANGE, 7);
oPoly([[HX + 112, HY - 98], [HX + 142, HY - 166], [HX + 70, HY - 124]], PINK, 0);
// one ear tip flops over with a noodle looped on it (drawn later)
// head
oEllipse(HX, HY, 148, 128, ORANGE, 8);
ellipse(HX, HY - 66, 118, 62, C("#f09a45"), 0.8);           // forehead light
// white blaze + muzzle
ellipse(HX + 6, HY + 44, 96, 76, CREAM);
ellipse(HX + 2, HY - 30, 34, 74, CREAM, 0.95);
ellipse(HX - 104, HY + 52, 44, 40, CREAM, 0.9);             // cheeks
ellipse(HX + 112, HY + 46, 42, 38, CREAM, 0.9);
// blush
ellipse(HX - 108, HY + 34, 26, 15, PINK, 0.75, -0.2);
ellipse(HX + 116, HY + 28, 24, 14, PINK, 0.75, 0.2);
// eyes: big, shiny, glancing right toward the noodles
for (const ex of [HX - 62, HX + 66]) {
  ellipse(ex, HY - 26, 25, 31, INK);
  circle(ex + 9, HY - 38, 9, WHITE);
  circle(ex - 7, HY - 12, 4.5, WHITE, 0.9);
}
// raised happy brows
arc(HX - 62, HY - 66, 30, 9, Math.PI * 1.15, Math.PI * 1.8, ORANGE_D);
arc(HX + 66, HY - 66, 30, 9, Math.PI * 1.2, Math.PI * 1.85, ORANGE_D);
// nose
oEllipse(HX + 8, HY + 34, 30, 22, C("#2a2438"), 0);
ellipse(HX - 2, HY + 26, 11, 7, WHITE, 0.75, -0.4);
// open slurping mouth: dark oval, tongue, noodle going in
oEllipse(HX + 26, HY + 86, 40, 34, C("#7c2d35"), 5, 0.15);
ellipse(HX + 26, HY + 102, 26, 16, C("#f28ba0"), 1, 0.1);   // tongue
ellipse(HX + 12, HY + 66, 22, 10, WHITE, 0.95, 0.15);       // top teeth
// helmet bubble over everything
circle(HX + 4, HY - 18, 196, C("#bfe6ff"), 0.16);
ring(HX + 4, HY - 18, 196, 10, C("#d9f2ff"), 0.85);
arc(HX + 4, HY - 18, 178, 16, Math.PI * 1.08, Math.PI * 1.52, WHITE, 0.75); // glass shine
arc(HX + 4, HY - 18, 186, 7, Math.PI * 0.12, Math.PI * 0.42, WHITE, 0.4);
// neck ring where helmet meets suit
oRrect(HX + 2, HY + 168, 220, 44, 20, C("#9fb0cc"), 6);
capsule(HX - 70, HY + 168, HX + 74, HY + 168, 8, C("#6d7ea3"));
circle(HX - 88, HY + 168, 9, RED); circle(HX + 92, HY + 168, 9, TEAL);

// ============================================================
// 8. The ramen cup, floating and tilted, noodles escaping
// ============================================================
const CX = 688, CY = 716;
// broth droplets + escaped bits drifting around the cup
for (const [x, y, r] of [[CX - 150, CY - 120, 13], [CX + 158, CY - 96, 10], [CX + 128, CY + 66, 12],
                         [CX - 168, CY + 30, 9], [CX + 30, CY - 190, 8]] as [number, number, number][]) {
  circle(x, y, r + 4, INK, 0.9); circle(x, y, r, C("#f2a541"));
  circle(x - r * 0.35, y - r * 0.35, r * 0.32, C("#ffe3ae"));
}
// cup body (trapezoid, tilted by hand-placed corners)
const cupTop: [number, number][] = [[CX - 118, CY - 66], [CX + 118, CY - 92], [CX + 92, CY + 108], [CX - 88, CY + 122]];
oPoly(cupTop, RED, 8);
// cup shading + white band + label
poly([[CX + 40, CY - 84], [CX + 118, CY - 92], [CX + 92, CY + 108], [CX + 30, CY + 114]], C("#b02a1e"), 0.8);
poly([[CX - 108, CY - 6], [CX + 108, CY - 30], [CX + 102, CY + 26], [CX - 100, CY + 48]], WHITE, 0.96);
text("RAMEN", CX, CY + 8, 5.2, RED);
circle(CX - 6, CY + 78, 30, INK); circle(CX - 6, CY + 78, 25, C("#ffcf5c"));
sparkle(CX - 6, CY + 78, 15, RED);
// rim ellipse
oEllipse(CX, CY - 80, 122, 34, C("#fff8ec"), 7, -0.11);
ellipse(CX, CY - 80, 104, 25, C("#f2a541"), 1, -0.11);      // broth surface
// noodle mound: looping strands piled above the rim
const mound: [number, number][][] = [
  [[CX - 96, CY - 84], [CX - 60, CY - 128], [CX - 6, CY - 104], [CX + 44, CY - 132], [CX + 92, CY - 96]],
  [[CX - 80, CY - 96], [CX - 30, CY - 142], [CX + 30, CY - 118], [CX + 78, CY - 140]],
  [[CX - 50, CY - 112], [CX + 2, CY - 152], [CX + 56, CY - 122]],
];
for (const s of mound) oStroke(s, 15, NOODLE, 4);
// toppings: halved egg, narutomaki swirl, spring onions, shrimp
oEllipse(CX - 62, CY - 118, 34, 26, WHITE, 5, -0.4);
circle(CX - 62, CY - 118, 15, C("#ffb02e")); circle(CX - 67, CY - 123, 5, C("#ffd968"));
circle(CX + 66, CY - 124, 25, INK); circle(CX + 66, CY - 124, 21, WHITE);
arc(CX + 66, CY - 124, 12, 7, 0, Math.PI * 1.6, PINK);
arc(CX + 66, CY - 124, 5, 6, Math.PI, Math.PI * 2.6, PINK);
for (const [x, y] of [[CX - 16, CY - 136], [CX + 24, CY - 104], [CX - 92, CY - 98]] as [number, number][]) {
  ring(x, y, 9, 6, C("#3fae5a")); circle(x, y, 3, C("#bff0c8"));
}
oStroke([[CX + 96, CY - 108], [CX + 128, CY - 132], [CX + 118, CY - 162]], 20, C("#ff9d7a"), 4);
stroke([[CX + 104, CY - 122], [CX + 122, CY - 140]], 6, WHITE, 0.8);

// ============================================================
// 9. Chopsticks + lifted noodle bundle + the slurp strand
// ============================================================
// bundle of noodles dangling from the chopstick tips toward the mouth
const bundle: [number, number][][] = [
  [[664, 486], [640, 556], [664, 624], [646, 664]],
  [[686, 492], [700, 566], [682, 630], [694, 668]],
  [[706, 500], [736, 562], [720, 626], [734, 660]],
  [[676, 490], [668, 560], [690, 618]],
];
for (const s of bundle) oStroke(s, 13, NOODLE, 4);
// chopsticks (drawn over the bundle tops)
oCapsule(656, 478, 796, 372, 13, C("#8a5a2b"), 4);
oCapsule(700, 492, 846, 414, 13, C("#a06a33"), 4);
capsule(656, 478, 796, 372, 4, C("#c98d4e"));
capsule(700, 492, 846, 414, 4, C("#c98d4e"));
// right paw gripping the sticks
oEllipse(684, 492, 42, 36, ORANGE, 6, -0.3);
ellipse(672, 478, 17, 12, CREAM, 1, -0.3);
capsule(660, 506, 700, 486, 7, ORANGE_D, 0.7);              // toe lines
capsule(668, 518, 706, 500, 7, ORANGE_D, 0.7);
// the hero slurp: one long noodle from bundle to mouth, mid-air wiggle
oStroke([[466, 442], [540, 420], [596, 452], [644, 492]], 14, NOODLE, 4);
stroke([[466, 442], [540, 420], [596, 452], [644, 492]], 5, C("#ffe9a3"), 0.9);
// a runaway noodle looped around the left ear like a halo
oStroke([[HX - 188, HY - 118], [HX - 168, HY - 188], [HX - 96, HY - 208], [HX - 58, HY - 158]], 12, NOODLE, 4);
// another escaping strand curling off toward the window, with a meatball
oStroke([[CX + 96, CY - 150], [CX + 176, CY - 210], [CX + 150, CY - 292], [CX + 210, CY - 340]], 12, NOODLE, 4);
circle(CX + 222, CY - 352, 26, INK); circle(CX + 222, CY - 352, 22, C("#a85b3a"));
circle(CX + 214, CY - 360, 7, C("#c97e52"));
stroke([[CX + 206, CY - 366], [CX + 222, CY - 376], [CX + 238, CY - 364]], 6, C("#3fae5a"));

// ============================================================
// 10. Zero-G garnish: sparkles, a floating sock, "SLURP!" bubble
// ============================================================
sparkle(150, 250, 20, C("#ffcf5c"), 0.95);
sparkle(250, 150, 14, WHITE, 0.85);
sparkle(884, 612, 16, C("#ffcf5c"), 0.9);
sparkle(120, 520, 13, C("#cfe4ff"), 0.8);
for (let i = 0; i < 40; i++) circle(rnd() * W, rnd() * H, 1 + rnd() * 1.8, WHITE, 0.25 + rnd() * 0.4);
// a dog-bone biscuit drifting by (emergency rations, also weightless)
oCapsule(96, 404, 168, 344, 34, C("#e8b06a"), 6);
for (const [x, y] of [[84, 392], [108, 420], [156, 330], [182, 356]] as [number, number][]) {
  circle(x, y, 24, INK); circle(x, y, 19, C("#e8b06a"));
}
circle(120, 380, 5, C("#c98d4e")); circle(146, 360, 5, C("#c98d4e"));
// two little hearts: this corgi is having the best day in orbit
for (const [x, y, s] of [[268, 286, 17], [626, 196, 13]] as [number, number, number][]) {
  circle(x - s * 0.55, y - s * 0.3, s * 0.62, PINK);
  circle(x + s * 0.55, y - s * 0.3, s * 0.62, PINK);
  poly([[x - s * 1.12, y], [x + s * 1.12, y], [x, y + s * 1.35]], PINK);
}
// speech bubble
oEllipse(196, 138, 132, 60, WHITE, 6, -0.06);
oPoly([[262, 182], [322, 238], [232, 190]], WHITE, 5);
text("SLURP!", 196, 138, 6.2, RED);
// gentle vignette to finish
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
  const d = Math.hypot(x - 512, y - 512) / 724;
  if (d > 0.72) blend(x, y, C("#0a0e20"), Math.min(0.42, (d - 0.72) * 1.1));
}

// ============================================================
// PNG encoder (pure stdlib) + sandbox-safe output
// ============================================================
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const raw = Buffer.alloc(H * (1 + W * 3));
  for (let y = 0; y < H; y++) {
    const row = y * (1 + W * 3);
    raw[row] = 0; // filter: none
    for (let x = 0; x < W; x++) {
      const si = (y * W + x) * 4, di = row + 1 + x * 3;
      raw[di] = px[si]; raw[di + 1] = px[si + 1]; raw[di + 2] = px[si + 2];
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const OUT_DIR = process.env.MAKEFUN_OUTPUT_DIR || join(process.cwd(), "output");
mkdirSync(OUT_DIR, { recursive: true });
for (const name of readdirSync(OUT_DIR)) {
  try { rmSync(join(OUT_DIR, name), { recursive: true, force: true }); } catch { /* keep going */ }
}
const outPath = join(OUT_DIR, "entry.png");
writeFileSync(outPath, encodePng());
try { chmodSync(outPath, 0o644); } catch { /* best effort */ }
console.log("wrote", outPath);
