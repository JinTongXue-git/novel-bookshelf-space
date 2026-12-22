// 主世界九宫格 SVG 构图数据（单源，服务端与客户端共用）：
// 原「沙盒快照」底层元数据——九格地面/覆盖层/散布规格、确定性散布实例、
// 共享边界锚点、格边过渡带。2026-12-22 起沙盒快照并入沙盒地图：这份构图
// 由迁移 action 写进「主世界沙盒」的 composition（底图构图层），沙盒里在其上
// 摆可编辑元素（SVG 构图素材 + 地点图素材），导出干净构图供 AI 生成相片地图。
// 客户端 mapRender 只负责把这份数据画成图，不再自带一份构图定义。
export const PLATE_W = 4000;
export const PLATE_H = 3000;
export const WORLD_X0 = -PLATE_W;
export const WORLD_Y0 = -PLATE_H;
export const WORLD_W = PLATE_W * 3;
export const WORLD_H = PLATE_H * 3;

/* ---------- 九宫格登记表：局部舆图，不按真实比例 ---------- */
type ScatterSpec = [mat: string, count: number, size: number, rect?: [number, number, number, number] | null, color?: string];
interface CellOverlay { color: string; alpha: number; points: [number, number][] }
export interface Cell {
  key: string; x: number; y: number; state: "lit" | "rumor" | "dark"; chapter: number; name: string;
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


/* 确定性散布：固定种子，每次生成长得一模一样（与原快照逐条一致）。 */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export interface ScatterInstance {
  material: string; x: number; y: number; size: number;
  flip: boolean; color: string; cell: number;
}
export const SCATTER_INSTANCES: ScatterInstance[] = (() => {
  const out: ScatterInstance[] = [];
  CELLS.forEach((cell, ci) => {
    cell.scatter.forEach(([key, count, size, rect, color], si) => {
      const rng = mulberry32(ci * 100003 + si * 7919 + 17);
      const [rx0, ry0, rx1, ry1] = rect ?? [80, 80, PLATE_W - 80, PLATE_H - 40];
      for (let i = 0; i < count; i++) {
        out.push({
          material: key,
          x: cell.x + rx0 + rng() * (rx1 - rx0),
          y: cell.y + ry0 + rng() * (ry1 - ry0),
          size: size * (0.72 + rng() * 0.62),
          flip: rng() > 0.5, color: color ?? "", cell: ci,
        });
      }
    });
  });
  return out.sort((a, b) => a.y - b.y);
})();

export interface BorderPatch { x: number; y: number; mat: string; size: number; color?: string }
export const BORDER_PATCHES: BorderPatch[] = [];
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


export const TRANSITION_BAND = 720;
export const TRANSITION_MATS: Record<string, string[]> = {
  "n|nw": ["ice", "pine"], "n|ne": ["fogsea", "snowpeak"],
  "c|w": ["stoneforest", "hill", "grass"], "c|e": ["marsh", "reef", "pine"],
  "s|sw": ["spiritpeak", "pine", "bamboo"], "s|se": ["dune", "wave", "marsh"],
  "nw|w": ["snowpeak", "canyon", "pine"], "c|n": ["pine", "mountain", "hill"],
  "e|ne": ["fogsea", "wave", "reef"], "sw|w": ["oasis", "dune", "spiritpeak"],
  "c|s": ["mountain", "pine", "bamboo"], "e|se": ["wave", "reef", "stormsea"],
};
export function neighborCell(cell: Cell, dx: number, dy: number): Cell | undefined {
  return CELLS.find((c) => c.x === cell.x + dx * PLATE_W && c.y === cell.y + dy * PLATE_H);
}

export const METADATA_SCATTER_COUNT = SCATTER_INSTANCES.length;
export const METADATA_ANCHOR_COUNT = BORDER_PATCHES.length;

/** 写进沙盒 composition 的九宫格构图（底图构图层，数据随沙盒走）。 */
export interface WorldComposition {
  version: 3;
  kind: "world9";
  sourceMapId: number;
  sourceMapName: string;
  bounds: { x0: number; y0: number; x1: number; y1: number };
  cells: Cell[];
  scatter: ScatterInstance[];
  anchors: BorderPatch[];
  transitionBand: number;
  counts: { cells: number; scatter: number; anchors: number; snapshotImages: number };
  snapshot: { savedAt: string; images: { index: number; blobKey: string }[] };
  migratedAt: string;
  note: string;
}

export function buildWorldComposition(args: {
  sourceMapId: number;
  sourceMapName: string;
  snapshotSavedAt: string;
  snapshotImages: { index: number; blobKey: string }[];
  migratedAt: string;
}): WorldComposition {
  return {
    version: 3,
    kind: "world9",
    sourceMapId: args.sourceMapId,
    sourceMapName: args.sourceMapName,
    bounds: { x0: WORLD_X0, y0: WORLD_Y0, x1: WORLD_X0 + WORLD_W, y1: WORLD_Y0 + WORLD_H },
    cells: CELLS,
    scatter: SCATTER_INSTANCES,
    anchors: BORDER_PATCHES,
    transitionBand: TRANSITION_BAND,
    counts: {
      cells: CELLS.length,
      scatter: SCATTER_INSTANCES.length,
      anchors: BORDER_PATCHES.length,
      snapshotImages: args.snapshotImages.length,
    },
    snapshot: { savedAt: args.snapshotSavedAt, images: args.snapshotImages },
    migratedAt: args.migratedAt,
    note: "原沙盒快照九宫格 SVG 构图迁入沙盒地图底图构图层；可编辑元素在其上增删，导出干净构图（无地名无标记）供 AI 生成相片地图。",
  };
}
