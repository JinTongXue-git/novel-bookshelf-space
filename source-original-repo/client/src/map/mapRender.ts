// 地图渲染核心：九宫格 SVG 构图快照 + 地点图 + 中文地名。
// 九宫格只是世界九牛一毛的局部舆图（方位压缩示意，真实距离见 distance.ts 公里制设定）；
// 主角不在世界中心（青崖在中央格东南一小片），
// 修仙圣地玄天圣境在左下极远内陆。每格 SVG 素材填充构图并渲染进瓦片快照，
// 观看拖动只贴快照；审阅通过后再逐格生成相片地图替换。地点图逐个上图，不画道路。
// 三态：去过亮色、听闻半灰+听闻后缀、未知全灰不露真名；作者全图全亮。
import { MATERIAL_MAP, paletteFor, type Material } from "./materials";
import { SPRITES, spriteImage } from "./sprites";

export const PLATE_W = 4000;
export const PLATE_H = 3000;
export const WORLD_X0 = -PLATE_W;
export const WORLD_Y0 = -PLATE_H;
export const WORLD_W = PLATE_W * 3;
export const WORLD_H = PLATE_H * 3;
const TILE = 512;
export const HEARD_SUFFIX = "\u3010\u542c\u95fb\u3011";

export interface MapFeature {
id: number; mapId: number; material: string; name: string;
x: number; y: number; scale: number; flip: boolean;
state: "lit" | "rumor" | "dark"; chapter: number;
faction: string; note: string; zOrder: number;
}

/** 有地点图（相片/AI 生成透明底图）的地点逐个上图；没有的（区域名）只写中文名。 */
export function hasPlaceImage(f: MapFeature): boolean {
return!!SPRITES[f.material];
}

export type EffState = "lit" | "rumor" | "dark";
/** 第 chapter 章时主角对这个地点的认知：去过=lit，听闻=rumor，没听说过=dark。 */
export function effectiveState(f: MapFeature, chapter: number): EffState {
if (f.state === "dark") return chapter >= f.chapter? "lit": "dark";
if (f.state === "rumor") return chapter >= f.chapter? "rumor": "dark";
return chapter >= f.chapter? "lit": "rumor";
}

export interface MapChapter {
id: number; mapId: number; chapter: number; title: string; note: string;
}
export interface ChapterPoint {
id: number; mapId: number; chapter: number; character: string;
featureId: number | null; featureName: string; x: number; y: number; note: string;
}
export interface ChapterLink {
id: number; mapId: number; chapter: number;
fromFeatureId: number; toFeatureId: number;
fromName: string; toName: string; label: string;
}
export interface StateChange {
id: number; mapId: number; chapter: number; featureId: number; state: EffState;
}
const STATE_RANK: Record<EffState, number> = { dark: 0, rumor: 1, lit: 2 };
/** 第 chapter 章真实认知：基础三态与逐章变化记录取更靠前者（只进不退），与服务端同一规则。 */
export function effStateAt(f: MapFeature, changes: StateChange[], chapter: number): EffState {
let s = effectiveState(f, chapter);
for (const c of changes) {
if (c.featureId === f.id && c.chapter <= chapter && STATE_RANK[c.state] > STATE_RANK[s]) s = c.state;
}
return s;
}

/* ---------- 九宫格登记表：局部舆图，不按真实比例 ---------- */
type ScatterSpec = [mat: string, count: number, size: number, rect?: [number, number, number, number] | null, color?: string];
interface CellOverlay { color: string; alpha: number; points: [number, number][] }
export interface Cell {
  key: string; x: number; y: number; state: EffState; chapter: number; name: string;
  ground: string; blob: string; overlays: CellOverlay[]; scatter: ScatterSpec[];
}
export const CELLS: Cell[] = [
  { key: "nw", x: -PLATE_W, y: -PLATE_H, state: "dark", chapter: 999, name: "极北冰原",
    ground: "#dde8ec", blob: "#c8dbe4", overlays: [],
    scatter: [["glacier",26,340],["snowpeak",36,320],["ice",64,180],["icelake",16,280],["pine",42,140,[0,1900,4000,3000],"#33505e"],["auroraice",14,340,[0,0,4000,1500]],["hailsea",12,320,[0,0,4000,800]],["icevolcano",7,320],["eternalnight",8,320,[0,0,2200,1400]]] },
  { key: "n", x: 0, y: -PLATE_H, state: "rumor", chapter: 4, name: "北境雪原",
    ground: "#ccd6c8", blob: "#b4c4ae", overlays: [],
    scatter: [["snowpeak",32,320,[0,0,4000,1500]],["mountain",28,300],["pine",140,150,null,"#2f4a3e"],["icelake",10,260],["lake",6,240],["icevolcano",8,320,[0,0,4000,1400]],["eternalnight",6,320,[2400,0,4000,1100]],["hailsea",6,300,[0,0,4000,600]]] },
  { key: "ne", x: PLATE_W, y: -PLATE_H, state: "rumor", chapter: 12, name: "神秘之地",
    ground: "#939da2", blob: "#7e8a90", overlays: [{ color: "#6e7d88", alpha: 0.55, points: [[0,1200],[4000,700],[4000,3000],[0,3000]] }],
    scatter: [["fogsea",48,420],["mountain",32,320,null,"#4a4f55"],["deadtree",76,150],["rift",13,280],["ruin",15,200],["forbidden",8,190],["riftband",16,330],["voidturbulence",10,320],["swordgrave",10,330,[1800,900,4000,3000]],["boneplain",12,320],["deadzone",8,300],["chaosqi",9,320],["yinvein",10,310],["meteorcrater",7,330],["petrifiedforest",12,260],["invertedpeak",6,320],["styx",8,320,[0,1900,4000,3000]],["seaeye",5,340,[2400,0,4000,1300]]] },
  { key: "w", x: -PLATE_W, y: 0, state: "rumor", chapter: 11, name: "西陲高原",
    ground: "#d3c49c", blob: "#bfae82",
    overlays: [{ color: "#c9a45c", alpha: 0.5, points: [[0,0],[1900,0],[1500,1500],[1900,3000],[0,3000]] }],
    scatter: [["dune",76,260,[0,0,2000,3000]],["canyon",24,280,[600,0,2600,3000]],["stoneforest",38,230,[2400,0,4000,3000]],["hill",44,220,[2200,0,4000,3000]],["oasis",5,260,[300,600,1700,2600]],["grass",42,130,[2400,0,4000,3000]],["blackdune",18,330,[0,0,1800,3000]],["quicksand",14,300,[200,400,2100,2800]],["saltflat",12,300,[1500,0,3300,3000]],["magnetmountain",7,320,[2200,0,4000,2200]],["sinkhole",6,300,[2400,900,4000,3000]]] },
  { key: "c", x: 0, y: 0, state: "lit", chapter: 1, name: "玄苍内陆",
    ground: "#b3c298", blob: "#9db184",
    overlays: [{ color: "#9db184", alpha: 0.55, points: [[3300,0],[4000,0],[4000,3000],[3450,3000],[3350,2000],[3500,1000]] }],
    scatter: [["hill",64,230,[0,0,2600,2200]],["pine",96,150,[600,600,3300,2600]],["mountain",20,300,[0,0,4000,900]],["snowpeak",11,320,[2200,0,4000,800]],["peach",28,140,[1900,1900,2700,2600]],["bamboo",38,140,[1400,2100,2600,3000]],["grass",62,130,[0,2100,3400,3000]],["marsh",30,190,[2950,1900,4000,3000]],["stoneforest",15,220,[0,500,700,1800]],["deadtree",28,150,[3000,1000,3600,1900]],["lake",5,230],["marsh",16,180,[3500,0,4000,1900]],["pine",18,150,[3300,0,4000,2200]],["swordcanyon",6,280,[2400,700,3600,1900]],["sinkhole",4,260,[600,1800,2000,3000]],["weakwater",7,300,[3000,1600,4000,3000]],["miasmaforest",8,260,[2900,900,4000,2000]]] },
  { key: "e", x: PLATE_W, y: 0, state: "rumor", chapter: 7, name: "沧澜海西岸",
    ground: "#8fb8c9", blob: "#76a6bb",
    overlays: [{ color: "#a9bf92", alpha: 0.95, points: [[0,0],[560,0],[430,700],[640,1400],[470,2150],[600,3000],[0,3000]] }],
    scatter: [["wave",150,210,[560,0,4000,3000]],["reef",38,180,[480,0,4000,3000]],["hill",16,220,[0,0,560,3000]],["pine",30,150,[0,0,540,3000]],["marsh",20,180,[380,1800,760,3000]],["hill",11,260,[2100,300,3900,2700]],["pine",14,140,[2150,350,3850,2650]],["stormsea",18,340,[1900,0,4000,3000]],["whirlpool",8,330,[2200,300,4000,2700]],["seaeye",5,350,[2800,0,4000,1500]],["bloodsea",9,330,[2400,1900,4000,3000]],["dragonlair",6,300,[500,600,1800,2600]],["stormeye",5,340,[2600,900,4000,2400]]] },
  { key: "sw", x: -PLATE_W, y: PLATE_H, state: "rumor", chapter: 19, name: "玄天圣境",
    ground: "#a7bd97", blob: "#8fae7f", overlays: [],
    scatter: [["spiritpeak",32,360],["cloudsea",38,420],["spirittree",42,190],["pine",76,150],["lake",13,270],["bamboo",42,150],["waterfall",11,230],["skyislands",13,360],["skytreevine",6,340],["thunderpool",7,310],["chaosqi",5,300,[0,0,1600,1600]]] },
  { key: "s", x: 0, y: PLATE_H, state: "rumor", chapter: 11, name: "南疆十万大山",
    ground: "#7f9c66", blob: "#68854f",
    overlays: [{ color: "#c9a45c", alpha: 0.92, points: [[0,2200],[4000,1980],[4000,3000],[0,3000]] }],
    scatter: [["mountain",58,330,[0,0,4000,2200]],["pine",118,155,[0,0,4000,2050]],["bamboo",54,150,[0,600,4000,2150]],["waterfall",15,230,[0,0,4000,2200]],["spirittree",18,190,[0,0,4000,2100]],["dune",84,320,[0,2050,4000,3000]],["oasis",5,260,[400,2300,3600,2950]],["poisonmarsh",16,320,[0,700,4000,2400]],["miasmaforest",20,280,[0,0,4000,2200]],["sinkhole",9,320,[0,300,4000,2200]],["corpsevalley",8,320,[400,900,3600,2400]],["boneforest",14,270,[0,0,4000,2100]],["beastskeleton",6,360,[600,200,3400,1800]],["volcanos",6,340,[2600,0,4000,1500]],["lavagorge",6,320,[2800,900,4000,2400]]] },
  { key: "se", x: PLATE_W, y: PLATE_H, state: "dark", chapter: 999, name: "无尽海域",
    ground: "#74a9bf", blob: "#5f96ad", overlays: [],
    scatter: [["wave",140,210],["reef",38,180],["hill",15,280],["fogsea",20,420,[0,0,4000,1200]],["stormsea",20,350],["whirlpool",10,340],["seaeye",6,360,[1800,0,4000,1800]],["bloodsea",12,340,[0,1500,4000,3000]],["stormeye",7,350],["lavasea",5,340,[2800,2100,4000,3000]]] },
];

function cellState(c: Cell, opts: SceneOpts): EffState {
  if (opts.authorView) return "lit";
  if (c.state === "lit") return "lit";
  if (c.state === "dark") return opts.chapter >= c.chapter ? "lit" : "dark";
  return opts.chapter >= c.chapter ? "rumor" : "dark";
}

/* 确定性散布：固定种子，每次渲染长得一模一样；只在瓦片快照里画，观看不重算。 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
interface ScatterInstance { x: number; y: number; size: number; flip: boolean; mat: Material; color: string; cell: number }
const SCATTER: ScatterInstance[] = (() => {
  const out: ScatterInstance[] = [];
  CELLS.forEach((cell, ci) => {
    cell.scatter.forEach(([key, count, size, rect, color], si) => {
      const mat = MATERIAL_MAP.get(key);
      if (!mat) return;
      const rng = mulberry32(ci * 100003 + si * 7919 + 17);
      const [rx0, ry0, rx1, ry1] = rect ?? [80, 80, PLATE_W - 80, PLATE_H - 40];
      for (let i = 0; i < count; i++) {
        out.push({
          x: cell.x + rx0 + rng() * (rx1 - rx0),
          y: cell.y + ry0 + rng() * (ry1 - ry0),
          size: size * (0.72 + rng() * 0.62),
          flip: rng() > 0.5, mat, color: color ?? "", cell: ci,
        });
      }
    });
  });
  return out.sort((a, b) => a.y - b.y);
})();

const pathCache = new Map<string, Path2D>();
const colorCache = new Map<string, string>();
function stateColor(hex: string, state: EffState): string {
  if (state === "lit" || !hex.startsWith("#") || hex.length !== 7) return hex;
  const key = hex + state;
  let out = colorCache.get(key);
  if (out) return out;
  const num = parseInt(hex.slice(1), 16);
  let r = num >> 16, g = (num >> 8) & 0xff, b = num & 0xff;
  const gray = Math.round(0.35 * r + 0.5 * g + 0.15 * b);
  const t = state === "rumor" ? 0.55 : 1;
  const bright = state === "rumor" ? 0.92 : 0.52;
  r = Math.round((r + (gray - r) * t) * bright);
  g = Math.round((g + (gray - g) * t) * bright);
  b = Math.round((b + (gray - b) * t) * bright);
  out = `rgb(${r},${g},${b})`;
  colorCache.set(key, out);
  return out;
}
function drawSvgSymbol(ctx: CanvasRenderingContext2D, mat: Material, x: number, y: number, size: number, flip: boolean, color: string, state: EffState = "lit") {
  const base = paletteFor(mat, color);
  const pal = { main: stateColor(base.main, state), dark: stateColor(base.dark, state),
    light: stateColor(base.light, state), accent: stateColor(base.accent, state), extra: stateColor(base.extra, state) };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale((size / 100) * (flip ? -1 : 1), size / 100);
  ctx.translate(-50, -92);
  for (const part of mat.paths) {
    let path = pathCache.get(part.d);
    if (!path) { path = new Path2D(part.d); pathCache.set(part.d, path); }
    ctx.globalAlpha = part.opacity ?? 1;
    if (part.stroke) {
      ctx.strokeStyle = pal[part.role];
      ctx.lineWidth = part.sw ?? 3;
      ctx.lineCap = "round"; ctx.lineJoin = "round";
      ctx.stroke(path);
    } else {
      ctx.fillStyle = pal[part.role];
      ctx.fill(path);
    }
  }
  ctx.restore();
}

export function featureBBox(f: MapFeature): { x0: number; y0: number; x1: number; y1: number} {
const labelHalf = (f.name.length + 4) * 120 + 220;
return { x0: f.x - labelHalf, y0: f.y - 680, x1: f.x + labelHalf, y1: f.y + 320};
}

export interface SceneOpts {
chapter: number; excludeId: number | null;
viewScale?: number;
labelTier?: 0 | 1 | 2;
authorView?: boolean;
}

export function effState(f: MapFeature, opts: SceneOpts): EffState {
return opts.authorView? "lit": effectiveState(f, opts.chapter);
}

/** 地名显示文本：听闻的加后缀，未知的只露？？？（作者全图露真名）。 */
export function displayName(f: MapFeature, opts: SceneOpts): string {
const st = effState(f, opts);
if (st === "dark") return "？ ？ ？";
if (st === "rumor") return f.name + HEARD_SUFFIX;
return f.name;
}

/* ---------- 中文地名标签 ---------- */

interface LabelBox { x0: number; y0: number; x1: number; y1: number}
interface PlacedLabel {
f: MapFeature; state: EffState; font: number; box: LabelBox;
major: boolean; text: string; region: boolean;
}

function labelFont(viewScale: number, major: boolean): number {
const target = major? 16.5: 13.5;
return Math.max(major? 38: 34, Math.min(320, target / Math.max(viewScale, 0.03)));
}

function measureLabel(ctx: CanvasRenderingContext2D, text: string, font: number) {
ctx.font = `700 ${font}px 'Noto Serif SC','Songti SC',serif`;
const w = ctx.measureText(text).width + font * 0.84;
const h = font * 1.42;
return { w, h};
}

function layoutLabels(
ctx: CanvasRenderingContext2D, points: MapFeature[], opts: SceneOpts,
): PlacedLabel[] {
const viewScale = opts.viewScale?? 0.3;
const tier = opts.labelTier?? 2;
const items = points
.filter((f) => f.name)
.map((f) => {
const state = effState(f, opts);
const major = f.scale >= 1.25;
return { f, state, major, prio: (state === "lit"? 20: state === "rumor"? 10: 0) + f.scale * 4};
})
.filter(({ f, major, state}) => {
if (!hasPlaceImage(f)) return tier >= 1 || (f.scale >= 1.3 && state !== "dark");
if (state === "dark") return tier >= 1;
if (tier === 0) return major;
return true;
})
.sort((a, b) => b.prio - a.prio);
const placed: PlacedLabel[] = [];
const taken: LabelBox[] = [];
for (const { f, state, major} of items) {
const region =!hasPlaceImage(f);
const font = labelFont(viewScale, major) * (region? 0.92: 1);
const text = region && state!== "dark"
? f.name.split("").join(" ") + (state === "rumor"? HEARD_SUFFIX: "")
: displayName(f, opts);
const { w, h} = measureLabel(ctx, text, font);
const gap = font * 0.42;
const mat = MATERIAL_MAP.get(f.material);
const iconH = region? 0: (mat?.size?? 160) * f.scale * 1.05;
const candidates: [number, number][] = region? [
[f.x, f.y],
[f.x, f.y - h * 1.35],
[f.x, f.y + h * 1.35],
]: [
[f.x, f.y - iconH - gap - h / 2],
[f.x, f.y + gap + h / 2],
[f.x + iconH / 2 + gap + w / 2, f.y - iconH / 2],
[f.x - iconH / 2 - gap - w / 2, f.y - iconH / 2],
[f.x, f.y - iconH - gap - h * 1.6],
];
let chosen: LabelBox | null = null;
for (const [cx, cy] of candidates) {
const box = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2};
const clash = taken.some((t) =>
box.x0 < t.x1 + 6 && box.x1 > t.x0 - 6 && box.y0 < t.y1 + 6 && box.y1 > t.y0 - 6);
if (!clash) { chosen = box; break;}
}
if (!chosen) {
if (!major && state!== "lit") continue;
const [cx = f.x, cy = f.y] = candidates[0]?? [];
chosen = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2};
}
taken.push(chosen);
placed.push({ f, state, font, box: chosen, major, text, region});
}
return placed;
}

function roundRectPath(ctx: CanvasRenderingContext2D, b: LabelBox, r: number) {
ctx.beginPath();
ctx.moveTo(b.x0 + r, b.y0);
ctx.arcTo(b.x1, b.y0, b.x1, b.y1, r);
ctx.arcTo(b.x1, b.y1, b.x0, b.y1, r);
ctx.arcTo(b.x0, b.y1, b.x0, b.y0, r);
ctx.arcTo(b.x0, b.y0, b.x1, b.y0, r);
ctx.closePath();
}

/** 地名标签：去过=深底金边亮字；听闻=灰底灰边；未知=暗灰。 */
export function drawLabelPill(
ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, font: number,
opts: { state?: EffState; accent?: boolean} = {},
) {
const state = opts.state?? "lit";
const { w, h} = measureLabel(ctx, text, font);
const box = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2};
ctx.save();
ctx.shadowColor = "rgba(0,0,0,0.7)";
ctx.shadowBlur = font * 0.2;
ctx.shadowOffsetY = font * 0.05;
roundRectPath(ctx, box, font * 0.34);
ctx.fillStyle = opts.accent
? "rgba(74,24,14,0.85)"
: state === "lit"? "rgba(10,18,13,0.82)"
: state === "rumor"? "rgba(42,44,42,0.78)": "rgba(22,24,24,0.85)";
ctx.fill();
ctx.shadowBlur = 0;
ctx.shadowOffsetY = 0;
ctx.strokeStyle = opts.accent
? "rgba(242,217,138,0.95)"
: state === "lit"? "rgba(242,217,138,0.85)"
: state === "rumor"? "rgba(190,190,178,0.6)": "rgba(120,126,120,0.55)";
ctx.lineWidth = Math.max(2, font * 0.05);
ctx.stroke();
ctx.textAlign = "center";
ctx.textBaseline = "middle";
ctx.font = `700 ${font}px 'Noto Serif SC','Songti SC',serif`;
ctx.lineJoin = "round";
ctx.strokeStyle = "rgba(0,0,0,0.85)";
ctx.lineWidth = font * 0.14;
const ty = cy + font * 0.03;
ctx.strokeText(text, cx, ty);
ctx.fillStyle = state === "lit"? "#fff6dd": state === "rumor"? "#e8e4d6": "#9aa09a";
ctx.fillText(text, cx, ty);
ctx.restore();
return box;
}

/** 区域名：字距拉开 + 深描边光晕，直接压在地貌上，不带底衬。 */
function drawRegionName(
ctx: CanvasRenderingContext2D, text: string, cx: number, cy: number, font: number, state: EffState,
) {
ctx.save();
ctx.font = `700 ${font}px 'Noto Serif SC','Songti SC',serif`;
ctx.textAlign = "center";
ctx.textBaseline = "middle";
ctx.lineJoin = "round";
ctx.shadowColor = "rgba(0,0,0,0.8)";
ctx.shadowBlur = font * 0.28;
ctx.strokeStyle = "rgba(6,10,8,0.85)";
ctx.lineWidth = font * 0.18;
ctx.strokeText(text, cx, cy);
ctx.fillStyle = state === "lit"? "rgba(255,246,221,0.95)"
: state === "rumor"? "rgba(232,228,214,0.88)": "rgba(154,160,154,0.9)";
ctx.fillText(text, cx, cy);
ctx.restore();
}




/* ---------- 共享边界锚点：衔接边统一 ----------
   每条格边预先定锚点（交点位置 + 地形类型），锚点上的地形符号中心压在格边上，
   相邻两格各画一半，拼起来必然连续：海岸线、山脉、雪线、沙漠边缘跨格不断。
   四格交汇角落单独放混合锚点。 */
interface BorderPatch { x: number; y: number; mat: string; size: number; color?: string }
const BORDER_PATCHES: BorderPatch[] = [];
function borderRun(x0: number, y0: number, x1: number, y1: number, mats: [string, number, string?][], n: number) {
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const [mat, size, color] = mats[i % mats.length]!;
    BORDER_PATCHES.push({ x: x0 + (x1 - x0) * t, y: y0 + (y1 - y0) * t, mat, size, color });
  }
}
// 纵边 x=0：冰原/高原、内陆/高原、圣境/十万大山
borderRun(0, -3000, 0, 0, [["snowpeak", 320], ["canyon", 280], ["ice", 200]], 7);
borderRun(0, 0, 0, 3000, [["stoneforest", 240], ["hill", 230], ["canyon", 260]], 7);
borderRun(0, 3000, 0, 6000, [["spiritpeak", 330], ["mountain", 320], ["pine", 160]], 7);
// 纵边 x=4000：雪原/神秘、内陆海岸/沧澜海、十万大山/无尽海域
borderRun(4000, -3000, 4000, 0, [["fogsea", 420], ["snowpeak", 300], ["deadtree", 160]], 7);
borderRun(4000, 0, 4000, 3000, [["marsh", 200], ["pine", 155], ["reef", 175]], 8);
borderRun(4000, 3000, 4000, 6000, [["wave", 210], ["marsh", 190], ["dune", 280]], 7);
// 横边 y=0：冰原/高原、雪原/内陆、神秘/沧澜海
borderRun(-4000, 0, 0, 0, [["snowpeak", 310], ["pine", 150, "#33505e"], ["ice", 190]], 8);
borderRun(0, 0, 4000, 0, [["mountain", 310], ["pine", 155, "#2f4a3e"], ["snowpeak", 300]], 8);
borderRun(4000, 0, 8000, 0, [["fogsea", 430], ["wave", 210], ["reef", 180]], 8);
// 横边 y=3000：高原/圣境、内陆/十万大山、沧澜海/无尽海域
borderRun(-4000, 3000, 0, 3000, [["oasis", 270], ["spiritpeak", 320], ["dune", 280]], 8);
borderRun(0, 3000, 4000, 3000, [["mountain", 320], ["pine", 160], ["bamboo", 150]], 8);
borderRun(4000, 3000, 8000, 3000, [["wave", 220], ["reef", 190]], 8);
// 四格交汇角落
for (const [jx, jy, mats] of [
  [0, 0, [["snowpeak", 330], ["pine", 160], ["stoneforest", 240]]],
  [4000, 0, [["fogsea", 440], ["mountain", 310], ["wave", 210]]],
  [0, 3000, [["spiritpeak", 340], ["oasis", 270], ["mountain", 320]]],
  [4000, 3000, [["wave", 220], ["marsh", 200], ["mountain", 310]]],
] as [number, number, [string, number][]][]) {
  mats.forEach(([mat, size], i) => {
    BORDER_PATCHES.push({ x: jx + (i - 1) * 260, y: jy + (i % 2 === 0 ? -140 : 160), mat, size });
  });
}


/* ---------- 边界过渡带（元数据）----------
   九格相邻边界不硬切：每条边有过渡带（宽 TRANSITION_BAND 世界单位），
   地面色从邻格颜色渐变过来，过渡地貌素材密度由边向内渐减：
   沙漠向冰雪经戈壁/草原/寒林，雪原向内陆经寒林/丘陵，十万大山向沙漠经干热河谷，
   海岸向深海经浅海/礁盘，海域之间水色渐变。四格交汇角落径向融合四种地形。 */
export const TRANSITION_BAND = 720;
const TRANSITION_MATS: Record<string, string[]> = {
  "n|nw": ["ice", "pine"], "n|ne": ["fogsea", "snowpeak"],
  "c|w": ["stoneforest", "hill", "grass"], "c|e": ["marsh", "reef", "pine"],
  "s|sw": ["spiritpeak", "pine", "bamboo"], "s|se": ["dune", "wave", "marsh"],
  "nw|w": ["snowpeak", "canyon", "pine"], "c|n": ["pine", "mountain", "hill"],
  "e|ne": ["fogsea", "wave", "reef"], "sw|w": ["oasis", "dune", "spiritpeak"],
  "c|s": ["mountain", "pine", "bamboo"], "e|se": ["wave", "reef", "stormsea"],
};
function neighborCell(cell: Cell, dx: number, dy: number): Cell | undefined {
  return CELLS.find((c) => c.x === cell.x + dx * PLATE_W && c.y === cell.y + dy * PLATE_H);
}
function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 0xff, n & 0xff];
}
function drawTransitions(ctx: CanvasRenderingContext2D, cell: Cell, ci: number, state: EffState) {
  const dirs: [number, number, string][] = [[-1, 0, "w"], [1, 0, "e"], [0, -1, "n"], [0, 1, "s"]];
  for (const [dx, dy, side] of dirs) {
    const nb = neighborCell(cell, dx, dy);
    if (!nb) continue;
    const [r, g, b] = hexToRgb(nb.ground);
    const band = TRANSITION_BAND;
    // 渐变色带：邻格地面色在格边最浓，向内渐隐
    let grad: CanvasGradient;
    if (side === "w") grad = ctx.createLinearGradient(cell.x, 0, cell.x + band, 0);
    else if (side === "e") grad = ctx.createLinearGradient(cell.x + PLATE_W, 0, cell.x + PLATE_W - band, 0);
    else if (side === "n") grad = ctx.createLinearGradient(0, cell.y, 0, cell.y + band);
    else grad = ctx.createLinearGradient(0, cell.y + PLATE_H, 0, cell.y + PLATE_H - band);
    grad.addColorStop(0, `rgba(${r},${g},${b},0.62)`);
    grad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = grad;
    if (side === "w") ctx.fillRect(cell.x, cell.y, band, PLATE_H);
    else if (side === "e") ctx.fillRect(cell.x + PLATE_W - band, cell.y, band, PLATE_H);
    else if (side === "n") ctx.fillRect(cell.x, cell.y, PLATE_W, band);
    else ctx.fillRect(cell.x, cell.y + PLATE_H - band, PLATE_W, band);
    // 过渡地貌密度渐变：越靠近格边越密、越实，向内渐疏、渐淡
    const key = [cell.key, nb.key].sort().join("|");
    const mats = TRANSITION_MATS[key] ?? ["hill", "pine"];
    const rng = mulberry32(ci * 99991 + dx * 131 + dy * 17 + 5);
    for (let i = 0; i < 34; i++) {
      const along = rng();
      const depth = Math.pow(rng(), 1.8) * band;
      const mat = MATERIAL_MAP.get(mats[i % mats.length]!);
      if (!mat) continue;
      let x = 0, y = 0;
      if (side === "w") { x = cell.x + depth; y = cell.y + along * PLATE_H; }
      else if (side === "e") { x = cell.x + PLATE_W - depth; y = cell.y + along * PLATE_H; }
      else if (side === "n") { x = cell.x + along * PLATE_W; y = cell.y + depth; }
      else { x = cell.x + along * PLATE_W; y = cell.y + PLATE_H - depth; }
      ctx.save();
      ctx.globalAlpha = 0.35 + 0.65 * (1 - depth / band);
      drawSvgSymbol(ctx, mat, x, y, 240 * (0.7 + rng() * 0.6), rng() > 0.5, "", state);
      ctx.restore();
    }
  }
  // 四格交汇角落：径向融合
  for (const [cx, cy] of [[cell.x, cell.y], [cell.x + PLATE_W, cell.y], [cell.x, cell.y + PLATE_H], [cell.x + PLATE_W, cell.y + PLATE_H]] as [number, number][]) {
    const others = CELLS.filter((c) => c !== cell &&
      Math.abs(c.x + PLATE_W / 2 - cx) <= PLATE_W / 2 + 1 && Math.abs(c.y + PLATE_H / 2 - cy) <= PLATE_H / 2 + 1);
    for (const o of others) {
      const [r, g, b] = hexToRgb(o.ground);
      const rg = ctx.createRadialGradient(cx, cy, 0, cx, cy, TRANSITION_BAND * 1.15);
      rg.addColorStop(0, `rgba(${r},${g},${b},0.4)`);
      rg.addColorStop(1, `rgba(${r},${g},${b},0)`);
      ctx.fillStyle = rg;
      ctx.fillRect(cx - TRANSITION_BAND * 1.15, cy - TRANSITION_BAND * 1.15, TRANSITION_BAND * 2.3, TRANSITION_BAND * 2.3);
    }
  }
}

const cellCache = new Map<string, HTMLCanvasElement>();
function cellSnapshot(cell: Cell, ci: number, state: EffState): HTMLCanvasElement {
  const key = cell.key + "/" + state;
  let canvas = cellCache.get(key);
  if (canvas) return canvas;
  canvas = document.createElement("canvas");
  canvas.width = 1600; canvas.height = 1200;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    ctx.scale(0.4, 0.4);
    ctx.translate(-cell.x, -cell.y);
    ctx.fillStyle = stateColor(cell.ground, state);
    ctx.fillRect(cell.x, cell.y, PLATE_W, PLATE_H);
    const rng = mulberry32(ci * 31337 + 7);
    ctx.fillStyle = stateColor(cell.blob, state);
    for (let i = 0; i < 16; i++) {
      const bx = cell.x + rng() * PLATE_W, by = cell.y + rng() * PLATE_H;
      const br = 420 + rng() * 780;
      ctx.globalAlpha = 0.16 + rng() * 0.14;
      ctx.beginPath();
      ctx.ellipse(bx, by, br, br * 0.55, rng() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (const ov of cell.overlays) {
      ctx.beginPath();
      ov.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(cell.x + px, cell.y + py) : ctx.lineTo(cell.x + px, cell.y + py)));
      ctx.closePath();
      ctx.globalAlpha = ov.alpha;
      ctx.fillStyle = stateColor(ov.color, state);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    for (const inst of SCATTER) {
      if (inst.cell !== ci) continue;
      drawSvgSymbol(ctx, inst.mat, inst.x, inst.y, inst.size, inst.flip, inst.color, state);
    }
    // 共享边界锚点：压在格边上，本格只画落在格内的一半，邻格画另一半
    for (const bp of BORDER_PATCHES) {
      if (bp.x < cell.x - 460 || bp.x > cell.x + PLATE_W + 460) continue;
      if (bp.y < cell.y - 560 || bp.y > cell.y + PLATE_H + 200) continue;
      const mat = MATERIAL_MAP.get(bp.mat);
      if (mat) drawSvgSymbol(ctx, mat, bp.x, bp.y, bp.size, false, bp.color ?? "", state);
    }
    drawTransitions(ctx, cell, ci, state);
  }
  if (cellCache.size > 18) cellCache.clear();
  cellCache.set(key, canvas);
  return canvas;
}

/** 把整个场景画进已变换到世界坐标的 ctx；clip 限定只画相交部分（瓦片渲染用）。 */
export function drawScene(
ctx: CanvasRenderingContext2D, features: MapFeature[], opts: SceneOpts,
clip: { x0: number; y0: number; x1: number; y1: number},
) {
  ctx.fillStyle = "#2b2f2c";
  ctx.fillRect(clip.x0, clip.y0, clip.x1 - clip.x0, clip.y1 - clip.y0);

    // 九宫格 SVG 构图：每格预渲染一张快照图缓存，瓦片只贴快照切片，首帧与拖动都不重算散布
  CELLS.forEach((cell, ci) => {
    const ix0 = Math.max(clip.x0, cell.x), iy0 = Math.max(clip.y0, cell.y);
    const ix1 = Math.min(clip.x1, cell.x + PLATE_W), iy1 = Math.min(clip.y1, cell.y + PLATE_H);
    if (ix1 <= ix0 || iy1 <= iy0) return;
    const img = cellSnapshot(cell, ci, cellState(cell, opts));
    const k = img.width / PLATE_W;
    ctx.drawImage(img,
      (ix0 - cell.x) * k, (iy0 - cell.y) * k, (ix1 - ix0) * k, (iy1 - iy0) * k,
      ix0, iy0, ix1 - ix0, iy1 - iy0);
    ctx.save();
    ctx.strokeStyle = "rgba(58,48,30,0.35)";
    ctx.lineWidth = Math.max(2, 2.4 / Math.max(opts.viewScale ?? 0.3, 0.04));
    ctx.strokeRect(cell.x, cell.y, PLATE_W, PLATE_H);
    ctx.restore();
  });

// 地点图逐个上图；区域名不叠图标。地形 SVG 一律不散布。
const points = [...features].sort((a, b) => a.y - b.y)
.filter((f) => f.id!== opts.excludeId);
for (const f of points) {
if (f.x < clip.x0 - 500 || f.x > clip.x1 + 500 || f.y < clip.y0 - 700 || f.y > clip.y1 + 400) continue;
const state = effState(f, opts);
if (state === "dark" &&!opts.authorView) {
const r = 240 * f.scale;
const fog = ctx.createRadialGradient(f.x, f.y, 10, f.x, f.y, r);
fog.addColorStop(0, "rgba(24,27,26,0.92)");
fog.addColorStop(0.7, "rgba(30,33,32,0.78)");
fog.addColorStop(1, "rgba(30,33,32,0)");
ctx.fillStyle = fog;
ctx.beginPath(); ctx.arc(f.x, f.y, r, 0, Math.PI * 2); ctx.fill();
continue;
}
if (!hasPlaceImage(f)) continue;
const mat = MATERIAL_MAP.get(f.material);
const size = (mat?.size?? 160) * f.scale * 1.05;
const img = spriteImage(f.material);
ctx.beginPath();
ctx.ellipse(f.x, f.y + 4, size * 0.34, size * 0.08, 0, 0, Math.PI * 2);
ctx.fillStyle = "rgba(0,0,0,0.28)"; ctx.fill();
if (img) {
ctx.save();
ctx.translate(f.x, f.y);
ctx.scale(f.flip? -1: 1, 1);
if (state === "rumor") ctx.filter = "grayscale(72%) brightness(0.82) contrast(0.96)";
ctx.imageSmoothingEnabled = true;
ctx.imageSmoothingQuality = "high";
ctx.drawImage(img, -size / 2, -size, size, size);
ctx.restore();
}
}
// 地名最后统一画
for (const lab of layoutLabels(ctx, points, opts)) {
const b = lab.box;
if (b.x1 < clip.x0 || b.x0 > clip.x1 || b.y1 < clip.y0 || b.y0 > clip.y1) continue;
if (lab.region) {
drawRegionName(ctx, lab.text, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, lab.font, lab.state);
} else {
drawLabelPill(ctx, lab.text, (b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2, lab.font, { state: lab.state});
}
}
}

export interface TileStats { tilesDrawn: number; tilesRendered: number; renderMs: number; instances: number; level: number}

export class TileRenderer {
private cache = new Map<string, HTMLCanvasElement>();

invalidateBbox(bb: { x0: number; y0: number; x1: number; y1: number}): number {
let n = 0;
for (const key of [...this.cache.keys()]) {
const parts = key.split("/");
const tx = Number(parts[1]), ty = Number(parts[2]);
const x0 = tx * TILE, y0 = ty * TILE;
if (x0 + TILE >= bb.x0 && x0 <= bb.x1 && y0 + TILE >= bb.y0 && y0 <= bb.y1) {
this.cache.delete(key); n++;
}
}
return n;
}

clear() { this.cache.clear();}

drawViewport(
ctx: CanvasRenderingContext2D, features: MapFeature[], opts: SceneOpts,
view: { scale: number; ox: number; oy: number; w: number; h: number; dpr: number},
): TileStats {
const t0 = performance.now();
const level = Math.max(-2, Math.min(2, Math.round(Math.log2(view.scale * view.dpr))));
const levelScale = Math.pow(2, level);
const scaleBucket = Math.pow(2, Math.round(Math.log2(Math.max(view.scale, 0.03)) * 2) / 2);
const labelTier: 0 | 1 | 2 = view.scale < 0.11? 0: view.scale < 0.26? 1: 2;
const sceneOpts: SceneOpts = {...opts, viewScale: scaleBucket, labelTier};
const wx0 = -view.ox / view.scale, wy0 = -view.oy / view.scale;
const wx1 = (view.w - view.ox) / view.scale, wy1 = (view.h - view.oy) / view.scale;
ctx.fillStyle = "#20261f";
ctx.fillRect(0, 0, view.w, view.h);
let drawn = 0, rendered = 0;
const tx0 = Math.floor(wx0 / TILE), tx1 = Math.floor(wx1 / TILE);
const ty0 = Math.floor(wy0 / TILE), ty1 = Math.floor(wy1 / TILE);
for (let tx = tx0; tx <= tx1; tx++) {
for (let ty = ty0; ty <= ty1; ty++) {
if (tx * TILE >= WORLD_X0 + WORLD_W || ty * TILE >= WORLD_Y0 + WORLD_H
|| (tx + 1) * TILE <= WORLD_X0 || (ty + 1) * TILE <= WORLD_Y0) continue;
const key = `${level}/${tx}/${ty}/${opts.chapter}/${opts.excludeId?? 0}/${scaleBucket.toFixed(3)}/${opts.authorView? 1: 0}`;
let tile = this.cache.get(key);
if (!tile) {
tile = document.createElement("canvas");
tile.width = TILE * levelScale; tile.height = TILE * levelScale;
const tctx = tile.getContext("2d");
if (tctx) {
tctx.scale(levelScale, levelScale);
tctx.translate(-tx * TILE, -ty * TILE);
drawScene(tctx, features, sceneOpts, {
x0: tx * TILE, y0: ty * TILE, x1: (tx + 1) * TILE, y1: (ty + 1) * TILE,
});
}
this.cache.set(key, tile);
rendered++;
}
ctx.drawImage(tile, tx * TILE * view.scale + view.ox, ty * TILE * view.scale + view.oy,
TILE * view.scale + 1, TILE * view.scale + 1);
drawn++;
}
}
if (this.cache.size > 260) {
let drop = this.cache.size - 200;
for (const key of this.cache.keys()) {
if (drop-- <= 0) break;
this.cache.delete(key);
}
}
return { tilesDrawn: drawn, tilesRendered: rendered, renderMs: performance.now() - t0, instances: CELLS.length, level};
}
}

/** 命中测试：取离点击最近的地点（地点图与区域名都可点）。 */
export function hitTest(features: MapFeature[], wx: number, wy: number, chapter: number, viewScale?: number): MapFeature | null {
let best: MapFeature | null = null;
let bestDist = Infinity;
for (const f of features) {
const dark = effectiveState(f, chapter) === "dark";
// 传了 viewScale 时命中半径按屏幕像素恒定（图标屏幕恒定尺寸，放大后不会误点邻居）
const rx = viewScale? 30 / viewScale: dark? 240 * f.scale: Math.max(240, (f.name.length + 4) * 90);
const ryUp = viewScale? 46 / viewScale: dark? 240 * f.scale: 440;
const ryDown = viewScale? 20 / viewScale: 140;
const cyOff = viewScale? 16 / viewScale: 110;
if (Math.abs(wx - f.x) < rx && wy > f.y - ryUp && wy < f.y + ryDown) {
const d = Math.hypot(wx - f.x, wy - (f.y - cyOff));
if (d < bestDist) { bestDist = d; best = f;}
}
}
return best;
}

/* ---------- 矩形框选：两点定矩形，按世界坐标筛选，只合成选中内容 ----------
   空间分桶索引：散布元素按 1000 世界单位分桶，框选只查与矩形相交的桶，
   不扫全图。选中内容单独合成一张图预览，其余不渲染——修衔接角落时
   只框住交汇处一小块，操作不卡。 */
export interface WorldRect { x0: number; y0: number; x1: number; y1: number }
const BUCKET = 1000;
const scatterBuckets = new Map<string, ScatterInstance[]>();
for (const inst of SCATTER) {
  const key = Math.floor(inst.x / BUCKET) + "," + Math.floor(inst.y / BUCKET);
  const arr = scatterBuckets.get(key);
  if (arr) arr.push(inst); else scatterBuckets.set(key, [inst]);
}
export function selectScatterInRect(rect: WorldRect): ScatterInstance[] {
  const out: ScatterInstance[] = [];
  const bx0 = Math.floor(rect.x0 / BUCKET), bx1 = Math.floor(rect.x1 / BUCKET);
  const by0 = Math.floor(rect.y0 / BUCKET), by1 = Math.floor(rect.y1 / BUCKET);
  for (let bx = bx0; bx <= bx1; bx++) {
    for (let by = by0; by <= by1; by++) {
      const arr = scatterBuckets.get(bx + "," + by);
      if (!arr) continue;
      for (const inst of arr) {
        if (inst.x >= rect.x0 && inst.x <= rect.x1 && inst.y >= rect.y0 && inst.y <= rect.y1) out.push(inst);
      }
    }
  }
  return out.sort((a, b) => a.y - b.y);
}

export interface RectSnapshot { dataUrl: string; scatterCount: number; featureCount: number; anchorCount: number }
export function renderRectSnapshot(rect: WorldRect, features: MapFeature[], opts: SceneOpts): RectSnapshot {
  const w = Math.max(200, rect.x1 - rect.x0), h = Math.max(200, rect.y1 - rect.y0);
  const scale = Math.min(1100 / w, 820 / h, 0.6);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext("2d");
  const selected = selectScatterInRect(rect);
  const anchors = BORDER_PATCHES.filter((bp) => bp.x >= rect.x0 && bp.x <= rect.x1 && bp.y >= rect.y0 && bp.y <= rect.y1);
  const feats = features.filter((f) => f.x >= rect.x0 && f.x <= rect.x1 && f.y >= rect.y0 && f.y <= rect.y1);
  if (ctx) {
    ctx.scale(scale, scale);
    ctx.translate(-rect.x0, -rect.y0);
    ctx.fillStyle = "#2b2f2c";
    ctx.fillRect(rect.x0, rect.y0, w, h);
    // 只铺选中范围内的地面与覆盖层（不带未选中散布）
    CELLS.forEach((cell) => {
      const ix0 = Math.max(rect.x0, cell.x), iy0 = Math.max(rect.y0, cell.y);
      const ix1 = Math.min(rect.x1, cell.x + PLATE_W), iy1 = Math.min(rect.y1, cell.y + PLATE_H);
      if (ix1 <= ix0 || iy1 <= iy0) return;
      const state = cellState(cell, opts);
      ctx.save();
      ctx.beginPath(); ctx.rect(cell.x, cell.y, PLATE_W, PLATE_H); ctx.clip();
      ctx.fillStyle = stateColor(cell.ground, state);
      ctx.fillRect(cell.x, cell.y, PLATE_W, PLATE_H);
      for (const ov of cell.overlays) {
        ctx.beginPath();
        ov.points.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(cell.x + px, cell.y + py) : ctx.lineTo(cell.x + px, cell.y + py)));
        ctx.closePath();
        ctx.globalAlpha = ov.alpha;
        ctx.fillStyle = stateColor(ov.color, state);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      ctx.strokeStyle = "rgba(201,164,92,0.85)";
      ctx.lineWidth = 3 / scale;
      ctx.strokeRect(cell.x, cell.y, PLATE_W, PLATE_H);
    });
    // 只画选中的 SVG 元素
    for (const inst of selected) {
      const cell = CELLS[inst.cell];
      const state = cell ? cellState(cell, opts) : "lit";
      drawSvgSymbol(ctx, inst.mat, inst.x, inst.y, inst.size, inst.flip, inst.color, state);
    }
    for (const bp of anchors) {
      const mat = MATERIAL_MAP.get(bp.mat);
      if (mat) drawSvgSymbol(ctx, mat, bp.x, bp.y, bp.size, false, bp.color ?? "", "lit");
    }
    // 选中地点：定位点 + 中文名
    ctx.font = `700 ${Math.max(44, 30 / scale)}px "Noto Serif SC", serif`;
    ctx.textAlign = "center";
    for (const f of feats) {
      const label = displayName(f, opts);
      ctx.beginPath();
      ctx.arc(f.x, f.y, 26, 0, Math.PI * 2);
      ctx.fillStyle = "#c8452c";
      ctx.fill();
      ctx.lineWidth = 7;
      ctx.strokeStyle = "rgba(244,239,224,0.95)";
      ctx.stroke();
      if (label) {
        const tw = ctx.measureText(label).width;
        const fs = Math.max(44, 30 / scale);
        ctx.fillStyle = "rgba(20,24,20,0.82)";
        ctx.fillRect(f.x - tw / 2 - 16, f.y - 34 - fs, tw + 32, fs + 22);
        ctx.fillStyle = "#f4efe0";
        ctx.fillText(label, f.x, f.y - 42);
      }
    }
  }
  return { dataUrl: canvas.toDataURL("image/png"), scatterCount: selected.length, featureCount: feats.length, anchorCount: anchors.length };
}

/* ---------- 元数据层 → 快照渲染（手动刷新）----------
   底层真相是元数据结构：每条记录 = 世界坐标 + 放哪个 SVG 素材 + 缩放/镜像 + 所属格；
   地点记录另含三态/章节。快照只在点「刷新快照」时按元数据渲染并缓存，
   平时打开页面只贴缓存好的几张图片，不自动渲染、不被动刷新。 */
export const METADATA_SCATTER_COUNT = SCATTER.length;
export const METADATA_ANCHOR_COUNT = BORDER_PATCHES.length;
export interface MetadataEntry { matName: string; x: number; y: number; size: number; cellName: string }
export function metadataInRect(rect: WorldRect): MetadataEntry[] {
  return selectScatterInRect(rect).map((inst) => ({
    matName: inst.mat.name, x: Math.round(inst.x), y: Math.round(inst.y),
    size: Math.round(inst.size), cellName: CELLS[inst.cell]?.name ?? "",
  }));
}
export function renderSnapshotImages(features: MapFeature[]): string[] {
  const opts: SceneOpts = { chapter: 999, excludeId: null, viewScale: 0.4, labelTier: 1, authorView: true };
  return CELLS.map((cell, ci) => {
    const base = cellSnapshot(cell, ci, "lit");
    const canvas = document.createElement("canvas");
    canvas.width = base.width; canvas.height = base.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.drawImage(base, 0, 0);
    ctx.scale(base.width / PLATE_W, base.height / PLATE_H);
    ctx.translate(-cell.x, -cell.y);
    for (const f of features) {
      if (f.x < cell.x || f.x > cell.x + PLATE_W || f.y < cell.y || f.y > cell.y + PLATE_H) continue;
      const sprite = SPRITES[f.material];
      const img = sprite ? spriteImage(f.material) : null;
      if (img) {
        const size = 200 * f.scale;
        ctx.drawImage(img, f.x - size / 2, f.y - size, size, size);
      }
      ctx.font = `700 ${120}px "Noto Serif SC", serif`;
      ctx.textAlign = "center";
      const tw = ctx.measureText(f.name).width;
      ctx.fillStyle = "rgba(20,24,20,0.8)";
      ctx.fillRect(f.x - tw / 2 - 22, f.y + 16, tw + 44, 156);
      ctx.fillStyle = "#f4efe0";
      ctx.fillText(f.name, f.x, f.y + 136);
    }
    void opts;
    return canvas.toDataURL("image/jpeg", 0.72);
  });
}

/** 生图用干净构图：只有地形，无地点名、无文字、无地点图标。地名永远生成完之后再叠。 */
export function renderCleanContactSheet(): string {
  const cellW = 800, cellH = 600;
  const canvas = document.createElement("canvas");
  canvas.width = cellW * 3; canvas.height = cellH * 3;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  CELLS.forEach((cell, ci) => {
    const img = cellSnapshot(cell, ci, "lit");
    ctx.drawImage(img, (ci % 3) * cellW, Math.floor(ci / 3) * cellH, cellW, cellH);
  });
  return canvas.toDataURL("image/jpeg", 0.85);
}

/** 非主世界地图（秘境/上层/自定义）的快照：单张，底色按类型，地点图标+地名（作者审阅用）。 */
export function renderSimpleSnapshot(features: MapFeature[], kind: string): string {
  const canvas = document.createElement("canvas");
  canvas.width = 1600; canvas.height = 1200;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  const grad = ctx.createLinearGradient(0, 0, 0, 1200);
  if (kind === "secret") { grad.addColorStop(0, "#2e3a34"); grad.addColorStop(1, "#1c2420"); }
  else if (kind === "upper") { grad.addColorStop(0, "#a8c4d4"); grad.addColorStop(1, "#d8e2d8"); }
  else { grad.addColorStop(0, "#b3c298"); grad.addColorStop(1, "#8fae7f"); }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1600, 1200);
  ctx.scale(1600 / PLATE_W, 1200 / PLATE_H);
  for (const f of features) {
    const img = SPRITES[f.material] ? spriteImage(f.material) : null;
    if (img) {
      const size = 260 * f.scale;
      ctx.drawImage(img, f.x - size / 2, f.y - size, size, size);
    }
    ctx.font = `700 ${110}px "Noto Serif SC", serif`;
    ctx.textAlign = "center";
    const tw = ctx.measureText(f.name).width;
    ctx.fillStyle = "rgba(20,24,20,0.8)";
    ctx.fillRect(f.x - tw / 2 - 22, f.y + 16, tw + 44, 146);
    ctx.fillStyle = "#f4efe0";
    ctx.fillText(f.name, f.x, f.y + 128);
  }
  return canvas.toDataURL("image/jpeg", 0.8);
}

/** 落霞福地 SVG 构图快照（2026-12-21 Wong 修正版）：正常地貌、无古战场遗迹；
 * 入口西、药坡西北、妖兽林西南、剑谱石壁中部、小塔碎片福地核心中东、
 * 凝丹果崖东北、地下河南；红虚线=沈临渊路线（入峡→药坡→妖兽林→剑谱石壁
 * →挪移符逃向地下河），小塔碎片处标青云宗弟子打斗点（声势最响）。 */
export function renderLuoxiaSnapshot(features: MapFeature[]): string {
  const canvas = document.createElement("canvas");
  canvas.width = 1600; canvas.height = 1200;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  ctx.fillStyle = "#f7ead2";
  ctx.fillRect(0, 0, 1600, 1200);
  ctx.scale(1600 / PLATE_W, 1200 / PLATE_H);
  const ellipse = (x: number, y: number, rx: number, ry: number, fill: string, stroke: string) => {
    ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = 10; ctx.strokeStyle = stroke; ctx.stroke();
  };
  const poly = (pts: [number, number][], fill: string, stroke: string) => {
    ctx.beginPath();
    pts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
    ctx.closePath(); ctx.fillStyle = fill; ctx.fill();
    ctx.lineWidth = 10; ctx.strokeStyle = stroke; ctx.stroke();
  };
  // 地貌分区
  ellipse(1250, 780, 980, 560, "#bfe3a8", "#6aa84f");            // 外围药坡（西北）
  ellipse(1250, 2280, 1020, 540, "#8fce7e", "#4e8a3d");          // 妖兽林（西南）
  poly([[1900, 520], [3050, 420], [3350, 1500], [2950, 2350], [2050, 2280], [1720, 1400]], "#f2c48d", "#c47b3a"); // 福地峡谷（中部）
  ellipse(3480, 700, 470, 430, "#f6d7a8", "#c47b3a");            // 凝丹果崖（东北）
  poly([[120, 1380], [980, 1280], [1080, 1620], [220, 1780]], "#e8b07d", "#b06a2e"); // 落霞峡入口（西）
  // 地下河（南）
  ctx.beginPath();
  ctx.moveTo(3050, 2380);
  ctx.bezierCurveTo(2700, 2620, 1900, 2700, 1250, 2580);
  ctx.bezierCurveTo(850, 2510, 560, 2640, 380, 2820);
  ctx.lineWidth = 52; ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(74,144,217,0.8)"; ctx.stroke();
  // 洞天之外：青云宗营地框（西北角）
  ctx.fillStyle = "#fff4e0"; ctx.strokeStyle = "#c47b3a"; ctx.lineWidth = 10;
  ctx.beginPath(); ctx.roundRect(90, 110, 860, 600, 48); ctx.fill(); ctx.stroke();
  ctx.fillStyle = "#7a2e1d"; ctx.textAlign = "center";
  ctx.font = `700 ${64}px "Noto Serif SC", serif`;
  
  ctx.font = `700 ${46}px "Noto Serif SC", serif`;
  ctx.fillStyle = "#8a6d4b";
  ctx.fillText("洞天之外 · 交门费 · 登记 · 上层货抽成", 520, 682);
  // 标题
  ctx.fillStyle = "#7a2e1d";
  ctx.font = `700 ${118}px "Noto Serif SC", serif`;
  ctx.fillText("落霞秘境（福地 · 这一代才显现）", 2350, 190);
  ctx.font = `700 ${58}px "Noto Serif SC", serif`;
  ctx.fillStyle = "#8a6d4b";
  ctx.fillText("青云宗接管 · 金丹以下可入 · 红虚线＝沈临渊路线", 2350, 285);
  // 分区名
  ctx.font = `700 ${84}px "Noto Serif SC", serif`;
  ctx.fillStyle = "#33551f";
  ctx.fillText("外围药坡", 1520, 400);
  ctx.fillStyle = "#8a4d16";
  ctx.fillText("福地峡谷", 2520, 640);
  ctx.fillStyle = "#2c5f8a";
  ctx.font = `700 ${64}px "Noto Serif SC", serif`;
  ctx.fillText("地下河（逃生方向）", 1080, 2930);
  const byMat = new Map(features.map((f) => [f.material, f]));
  // 主角路线
  const routeKeys = ["luoxia-gorge", "luoxia-herb", "luoxia-beastforest", "luoxia-swordwall", "luoxia-river"];
  const route = routeKeys.map((k) => byMat.get(k)).filter((f): f is MapFeature => !!f);
  if (route.length > 1) {
    ctx.beginPath();
    route.forEach((f, i) => (i === 0 ? ctx.moveTo(f.x, f.y) : ctx.lineTo(f.x, f.y)));
    ctx.strokeStyle = "rgba(200,69,44,0.92)"; ctx.lineWidth = 11;
    ctx.setLineDash([34, 24]); ctx.stroke(); ctx.setLineDash([]);
    route.forEach((f, i) => {
      const bx = f.x + 205, by = f.y - 130;
      ctx.beginPath(); ctx.arc(bx, by, 40, 0, Math.PI * 2);
      ctx.fillStyle = "#8a2e1e"; ctx.fill();
      ctx.lineWidth = 7; ctx.strokeStyle = "#fff6dd"; ctx.stroke();
      ctx.fillStyle = "#fff6dd"; ctx.font = `700 ${50}px "Noto Serif SC", serif`;
      ctx.fillText(String(i + 1), bx, by + 18);
    });
  }
  // 地点相片 + 名字
  for (const f of features) {
    const img = SPRITES[f.material] ? spriteImage(f.material) : null;
    if (img) {
      const size = 330 * f.scale;
      ctx.drawImage(img, f.x - size / 2, f.y - size, size, size);
    }
    ctx.font = `700 ${76}px "Noto Serif SC", serif`;
    const tw = ctx.measureText(f.name).width;
    ctx.fillStyle = "rgba(20,24,20,0.82)";
    ctx.fillRect(f.x - tw / 2 - 20, f.y + 18, tw + 40, 104);
    ctx.fillStyle = "#f4efe0";
    ctx.fillText(f.name, f.x, f.y + 94);
  }
  // 关键标注：剑谱石壁撞上处 / 小塔碎片打斗点
  const tag = (f: MapFeature | undefined, text: string, dy: number) => {
    if (!f) return;
    ctx.font = `700 ${58}px "Noto Serif SC", serif`;
    const tw = ctx.measureText(text).width;
    ctx.fillStyle = "rgba(122,46,29,0.92)";
    ctx.fillRect(f.x - tw / 2 - 18, f.y + dy, tw + 36, 86);
    ctx.fillStyle = "#fff6dd";
    ctx.fillText(text, f.x, f.y + dy + 62);
  };
  tag(byMat.get("luoxia-swordwall"), "主角与大小姐撞上处", 140);
  tag(byMat.get("luoxia-tower"), "青云宗弟子打斗 · 声势最响", 140);
  tag(byMat.get("luoxia-beastforest"), "原生妖兽 · 同阶肉身强悍", 140);
  return canvas.toDataURL("image/jpeg", 0.82);
}
