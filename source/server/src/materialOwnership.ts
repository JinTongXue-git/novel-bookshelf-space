// 素材归属注册表（2026-12-22 Wong 纠正口径，服务端与客户端共用同一份）：
// - 地点图素材（place）：透明底地点标记相片精灵，只进相片地图的地点层；
//   沙盒地图里也能摆（先生成地点图、摆到 SVG 构图上，再拿合成构图辅助
//   AI 生成相片地图，布局更精确），但必须标明归属类型，不能与 SVG 混库。
// - 沙盒构图素材（svg）：SVG 矢量母版，画地图底/地貌，只进沙盒地图，
//   绝不进相片地图（截图 bug：相片地图地点图弹窗混入小山丘/高山等 SVG）。
// - 人物图素材（figure）：人物小人标记，只进相片地图的人物层。
// 同一个 key（如 town）可以同时有地点图精灵与 SVG 母版两种资产，靠归属
// 类型区分；落点校验在服务端按归属执行，不靠前端过滤掩盖混库。
// 新增素材时必须先在这里登记归属，未登记的素材任何地图都落不了。

/** 地点图素材 key（透明相片精灵，含落霞福地专用 8 张）。 */
export const PLACE_MARKER_KEYS = [
  "town", "city", "sect", "village", "port", "camp", "pass", "ruin",
  "secret", "cave", "cliff", "waterfall", "rift", "tower", "forbidden",
  "teleport", "vein", "array",
  "luoxia-gorge", "luoxia-camp", "luoxia-herb", "luoxia-beastforest",
  "luoxia-swordwall", "luoxia-tower", "luoxia-fruitcliff", "luoxia-river",
] as const;

/** 沙盒构图 SVG 素材 key（矢量母版；落霞专用地点图的 SVG 顶替版不算构图素材）。 */
export const SANDBOX_SVG_KEYS = [
  "hill", "mountain", "snowpeak", "cliff", "canyon", "volcano", "dune",
  "ice", "stoneforest",
  "wave", "lake", "riverbend", "waterfall", "spring", "marsh", "reef",
  "pine", "bamboo", "peach", "maple", "spirittree", "deadtree", "grass",
  "reed", "willow",
  "village", "town", "city", "sect", "ruin", "secret", "cave", "port",
  "pass", "camp",
  "vein", "array", "forbidden", "rift", "teleport", "tower",
  "glacier", "icelake", "fogsea", "cloudsea", "spiritpeak", "oasis",
  "sinkhole", "volcanos", "lavagorge", "blackdune", "quicksand",
  "saltflat", "boneplain", "swordgrave", "swordcanyon", "meteorcrater",
  "petrifiedforest", "boneforest", "corpsevalley", "invertedpeak",
  "beastskeleton", "icevolcano", "magnetmountain", "miasmaforest",
  "poisonmarsh", "stormsea", "hailsea", "bloodsea", "lavasea",
  "whirlpool", "seaeye", "weakwater", "styx", "stormeye",
  "riftband", "voidturbulence", "yinvein", "chaosqi", "deadzone",
  "eternalnight", "thunderpool", "dragonlair", "skyislands",
  "skytreevine", "auroraice",
] as const;

/** 人物图素材 key（人物小人标记）。 */
export const FIGURE_KEYS = ["hero", "chenzao", "jiaojiao"] as const;

export type MaterialKind = "place" | "svg" | "figure";

const PLACE_SET = new Set<string>(PLACE_MARKER_KEYS);
const SVG_SET = new Set<string>(SANDBOX_SVG_KEYS);
const FIGURE_SET = new Set<string>(FIGURE_KEYS);

export function isPlaceMarkerKey(key: string): boolean {
  return PLACE_SET.has(key);
}
export function isSandboxSvgKey(key: string): boolean {
  return SVG_SET.has(key);
}
export function isFigureKey(key: string): boolean {
  return FIGURE_SET.has(key);
}

/** 沙盒元素归属校验：svg 只能是构图 SVG，place 只能是地点图精灵。 */
export function isSandboxMaterial(kind: string, key: string): boolean {
  if (kind === "svg") return isSandboxSvgKey(key);
  if (kind === "place") return isPlaceMarkerKey(key);
  return false;
}

/** 备份/导出用的素材归属清单（计数与 key 列表随备份走）。 */
export function materialOwnershipManifest() {
  return {
    placeMarkers: [...PLACE_MARKER_KEYS],
    sandboxSvg: [...SANDBOX_SVG_KEYS],
    figures: [...FIGURE_KEYS],
    counts: {
      placeMarkers: PLACE_MARKER_KEYS.length,
      sandboxSvg: SANDBOX_SVG_KEYS.length,
      figures: FIGURE_KEYS.length,
    },
    rules: [
      "相片地图只用地点图素材（透明地点标记）+人物图，SVG 沙盒构图素材绝不进相片地图",
      "沙盒地图两种都能放：SVG 构图素材画地图底/地貌，地点图素材摆位置辅助 AI 生成相片地图；元素数据标明归属类型",
      "人物图只进相片地图人物层",
    ],
  };
}
