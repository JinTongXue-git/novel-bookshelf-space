// 地图渲染核心：九宫格 SVG 构图（沙盒底图构图层）+ 沙盒干净构图导出。
// 旧瓦片场景/框选/快照页渲染已随沙盒快照并入沙盒地图一并移除；
// 已保存快照图本体仍在 blobs，备份/整书包照常带。
// 九宫格只是世界九牛一毛的局部舆图（方位压缩示意，真实距离见 distance.ts 公里制设定）；
// 主角不在世界中心（青崖在中央格东南一小片），
// 修仙圣地玄天圣境在左下极远内陆。每格 SVG 素材填充构图并渲染进瓦片快照，
// 观看拖动只贴快照；审阅通过后再逐格生成相片地图替换。地点图逐个上图，不画道路。
// 三态：去过亮色、听闻半灰+听闻后缀、未知全灰不露真名；作者全图全亮。
import { MATERIAL_MAP, paletteFor, desaturate, type Material } from "./materials";
import { SPRITES, spriteImage } from "./sprites";
// 九宫格构图数据单源在服务端模块（沙盒 composition 存的同一份），这里只负责画。
import {
  PLATE_W, PLATE_H, WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H,
  CELLS, SCATTER_INSTANCES, BORDER_PATCHES,
  TRANSITION_BAND, TRANSITION_MATS, neighborCell,
  METADATA_SCATTER_COUNT, METADATA_ANCHOR_COUNT,
  type Cell, type ScatterInstance,
} from "@space/server/worldComposition";
export {
  PLATE_W, PLATE_H, WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H,
  CELLS, TRANSITION_BAND, METADATA_SCATTER_COUNT, METADATA_ANCHOR_COUNT,
};
export type { Cell };

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stateColor(hex: string, state: EffState): string {
  if (state === "lit") return hex;
  return desaturate(hex, state === "rumor" ? 0.55 : 0.85);
}

const path2dCache = new Map<string, Path2D>();
function path2d(d: string): Path2D {
  let p = path2dCache.get(d);
  if (!p) { p = new Path2D(d); path2dCache.set(d, p); }
  return p;
}

/** 把一个 SVG 构图素材母版画进世界坐标 ctx（锚点=底部中心，viewBox 0-100）。 */
function drawSvgSymbol(
  ctx: CanvasRenderingContext2D, mat: Material,
  x: number, y: number, size: number, flip: boolean, color: string, state: EffState,
) {
  const pal = paletteFor(mat, color);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale((flip ? -1 : 1) * size / 100, size / 100);
  ctx.translate(-50, -100);
  for (const part of mat.paths) {
    ctx.globalAlpha = part.opacity ?? 1;
    if (part.stroke) {
      ctx.strokeStyle = stateColor(pal[part.role], state);
      ctx.lineWidth = part.sw ?? 3;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.stroke(path2d(part.d));
    } else {
      ctx.fillStyle = stateColor(pal[part.role], state);
      ctx.fill(path2d(part.d));
    }
  }
  ctx.restore();
}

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
fromName: string; toName: string; label: string; color?: string;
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

/* 确定性散布实例（数据在 worldComposition，含 material key）→ 画图用的母版引用。 */
interface ScatterItem {
  mat: Material; x: number; y: number; size: number; flip: boolean; color: string; cell: number;
}
const SCATTER: ScatterItem[] = SCATTER_INSTANCES.flatMap((inst: ScatterInstance) => {
  const mat = MATERIAL_MAP.get(inst.material);
  return mat ? [{ mat, x: inst.x, y: inst.y, size: inst.size, flip: inst.flip, color: inst.color, cell: inst.cell }] : [];
});

/* ---------- 边界过渡带：每格边缘 720 世界单位向邻格地貌渐变 + 混入过渡地貌 ---------- */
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

/* ---------- 沙盒构图渲染（原沙盒快照并入沙盒地图） ----------
 * 干净构图 = 底图构图层（world9 九宫格散布锚点 / 空白沙盒素底）
 * + 可编辑元素层（SVG 构图素材与地点图素材都画进去），无地名、无标记、
 * 无人物——拿这份合成构图辅助 AI 生成相片地图，布局相关且稳定。 */
export interface SandboxCompositionElement {
  material: string;
  materialKind: "svg" | "place";
  x: number; y: number; scale: number;
}

function drawSandboxElements(
  ctx: CanvasRenderingContext2D, elements: SandboxCompositionElement[],
  clip: { x0: number; y0: number; x1: number; y1: number },
) {
  const sorted = [...elements].sort((a, b) => a.y - b.y);
  for (const el of sorted) {
    const mat = MATERIAL_MAP.get(el.material);
    const size = (mat?.size ?? 240) * (el.scale || 1);
    if (el.x < clip.x0 - size || el.x > clip.x1 + size
      || el.y < clip.y0 - size || el.y > clip.y1 + size) continue;
    if (el.materialKind === "place") {
      const img = SPRITES[el.material] ? spriteImage(el.material) : null;
      if (img) {
        ctx.drawImage(img, el.x - size / 2, el.y - size, size, size);
        continue;
      }
    }
    if (mat) drawSvgSymbol(ctx, mat, el.x, el.y, size, false, "", "lit");
  }
}

/** 沙盒底图构图层九格干净图（无元素）：沙盒里当底图显示，与原快照地貌一致。 */
export function renderCleanCells(): string[] {
  return CELLS.map((cell, ci) =>
    cellSnapshot(cell, ci, "lit").toDataURL("image/jpeg", 0.8));
}

/** 刷新/导出用干净构图分格图：world9 九格、空白沙盒单张，元素两类都画。 */
export function renderSandboxCompositionCells(
  baseKind: "blank" | "world9", elements: SandboxCompositionElement[],
): string[] {
  if (baseKind === "world9") {
    return CELLS.map((cell, ci) => {
      const base = cellSnapshot(cell, ci, "lit");
      const canvas = document.createElement("canvas");
      canvas.width = base.width; canvas.height = base.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return "";
      ctx.drawImage(base, 0, 0);
      ctx.scale(base.width / PLATE_W, base.height / PLATE_H);
      ctx.translate(-cell.x, -cell.y);
      drawSandboxElements(ctx, elements,
        { x0: cell.x, y0: cell.y, x1: cell.x + PLATE_W, y1: cell.y + PLATE_H });
      return canvas.toDataURL("image/jpeg", 0.82);
    });
  }
  const canvas = document.createElement("canvas");
  canvas.width = 1600; canvas.height = 1200;
  const ctx = canvas.getContext("2d");
  if (!ctx) return [""];
  ctx.fillStyle = "#46523a";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.scale(canvas.width / PLATE_W, canvas.height / PLATE_H);
  drawSandboxElements(ctx, elements, { x0: 0, y0: 0, x1: PLATE_W, y1: PLATE_H });
  return [canvas.toDataURL("image/jpeg", 0.82)];
}

/** 导出整张干净构图（world9 九格拼图 / 空白单张），下载给 AI 生成相片地图用。 */
export async function renderSandboxCompositionSheet(
  baseKind: "blank" | "world9", elements: SandboxCompositionElement[],
): Promise<string> {
  const cells = renderSandboxCompositionCells(baseKind, elements);
  if (baseKind !== "world9") return cells[0] ?? "";
  const cellW = 800, cellH = 600;
  const canvas = document.createElement("canvas");
  canvas.width = cellW * 3; canvas.height = cellH * 3;
  const ctx = canvas.getContext("2d");
  if (!ctx) return "";
  return new Promise<string>((resolve) => {
    let done = 0;
    cells.forEach((url, ci) => {
      const img = new Image();
      img.onload = () => {
        ctx.drawImage(img, (ci % 3) * cellW, Math.floor(ci / 3) * cellH, cellW, cellH);
        done += 1;
        if (done === cells.length) resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.onerror = () => {
        done += 1;
        if (done === cells.length) resolve(canvas.toDataURL("image/jpeg", 0.85));
      };
      img.src = url;
    });
  });
}
