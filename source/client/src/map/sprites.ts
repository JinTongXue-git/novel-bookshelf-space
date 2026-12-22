// 地点图标精灵：AI 生成图集（纯品红底）→ 抠透明底 → WebP 有损+Alpha 压缩。
// 两档：256px 给地图画布（放大看也清晰），128px 给素材墙/详情小图。
// 18 个地点类素材走图片精灵；河流/山脉线条、区域散布（树/浪/草）仍用 SVG 路径，
// 因为它们要换色、沿线排布、成百上千个实例散布，矢量更合适。
import town256 from "./assets/sprites/town-256.webp";
import town128 from "./assets/sprites/town-128.webp";
import city256 from "./assets/sprites/city-256.webp";
import city128 from "./assets/sprites/city-128.webp";
import sect256 from "./assets/sprites/sect-256.webp";
import sect128 from "./assets/sprites/sect-128.webp";
import village256 from "./assets/sprites/village-256.webp";
import village128 from "./assets/sprites/village-128.webp";
import port256 from "./assets/sprites/port-256.webp";
import port128 from "./assets/sprites/port-128.webp";
import camp256 from "./assets/sprites/camp-256.webp";
import camp128 from "./assets/sprites/camp-128.webp";
import pass256 from "./assets/sprites/pass-256.webp";
import pass128 from "./assets/sprites/pass-128.webp";
import ruin256 from "./assets/sprites/ruin-256.webp";
import ruin128 from "./assets/sprites/ruin-128.webp";
import secret256 from "./assets/sprites/secret-256.webp";
import secret128 from "./assets/sprites/secret-128.webp";
import cave256 from "./assets/sprites/cave-256.webp";
import cave128 from "./assets/sprites/cave-128.webp";
import cliff256 from "./assets/sprites/cliff-256.webp";
import cliff128 from "./assets/sprites/cliff-128.webp";
import waterfall256 from "./assets/sprites/waterfall-256.webp";
import waterfall128 from "./assets/sprites/waterfall-128.webp";
import rift256 from "./assets/sprites/rift-256.webp";
import rift128 from "./assets/sprites/rift-128.webp";
import tower256 from "./assets/sprites/tower-256.webp";
import tower128 from "./assets/sprites/tower-128.webp";
import forbidden256 from "./assets/sprites/forbidden-256.webp";
import forbidden128 from "./assets/sprites/forbidden-128.webp";
import teleport256 from "./assets/sprites/teleport-256.webp";
import teleport128 from "./assets/sprites/teleport-128.webp";
import vein256 from "./assets/sprites/vein-256.webp";
import vein128 from "./assets/sprites/vein-128.webp";
import array256 from "./assets/sprites/array-256.webp";
import array128 from "./assets/sprites/array-128.webp";


// 落霞福地地点图（2026-12-21 生成：两张四格图集抠透明底切分，鲜亮具体）
import luoxiaGorge256 from "./assets/sprites/luoxia-gorge-256.webp";
import luoxiaGorge128 from "./assets/sprites/luoxia-gorge-128.webp";
import luoxiaCamp256 from "./assets/sprites/luoxia-camp-256.webp";
import luoxiaCamp128 from "./assets/sprites/luoxia-camp-128.webp";
import luoxiaHerb256 from "./assets/sprites/luoxia-herb-256.webp";
import luoxiaHerb128 from "./assets/sprites/luoxia-herb-128.webp";
import luoxiaBeast256 from "./assets/sprites/luoxia-beastforest-256.webp";
import luoxiaBeast128 from "./assets/sprites/luoxia-beastforest-128.webp";
import luoxiaSword256 from "./assets/sprites/luoxia-swordwall-256.webp";
import luoxiaSword128 from "./assets/sprites/luoxia-swordwall-128.webp";
import luoxiaTower256 from "./assets/sprites/luoxia-tower-256.webp";
import luoxiaTower128 from "./assets/sprites/luoxia-tower-128.webp";
import luoxiaFruit256 from "./assets/sprites/luoxia-fruitcliff-256.webp";
import luoxiaFruit128 from "./assets/sprites/luoxia-fruitcliff-128.webp";
import luoxiaRiver256 from "./assets/sprites/luoxia-river-256.webp";
import luoxiaRiver128 from "./assets/sprites/luoxia-river-128.webp";

export const SPRITES: Record<string, { big: string; small: string }> = {
  town: { big: town256, small: town128 },
  city: { big: city256, small: city128 },
  sect: { big: sect256, small: sect128 },
  village: { big: village256, small: village128 },
  port: { big: port256, small: port128 },
  camp: { big: camp256, small: camp128 },
  pass: { big: pass256, small: pass128 },
  ruin: { big: ruin256, small: ruin128 },
  secret: { big: secret256, small: secret128 },
  cave: { big: cave256, small: cave128 },
  cliff: { big: cliff256, small: cliff128 },
  waterfall: { big: waterfall256, small: waterfall128 },
  rift: { big: rift256, small: rift128 },
  tower: { big: tower256, small: tower128 },
  forbidden: { big: forbidden256, small: forbidden128 },
  teleport: { big: teleport256, small: teleport128 },
  vein: { big: vein256, small: vein128 },
  array: { big: array256, small: array128 },
  "luoxia-gorge": { big: luoxiaGorge256, small: luoxiaGorge128 },
  "luoxia-camp": { big: luoxiaCamp256, small: luoxiaCamp128 },
  "luoxia-herb": { big: luoxiaHerb256, small: luoxiaHerb128 },
  "luoxia-beastforest": { big: luoxiaBeast256, small: luoxiaBeast128 },
  "luoxia-swordwall": { big: luoxiaSword256, small: luoxiaSword128 },
  "luoxia-tower": { big: luoxiaTower256, small: luoxiaTower128 },
  "luoxia-fruitcliff": { big: luoxiaFruit256, small: luoxiaFruit128 },
  "luoxia-river": { big: luoxiaRiver256, small: luoxiaRiver128 },
};

const imageCache = new Map<string, HTMLImageElement>();
const listeners = new Set<() => void>();
let loadedCount = 0;

/** 精灵图片全部加载完的进度（瓦片缓存需要知道何时重画）。 */
export function spritesLoaded(): number {
  return loadedCount;
}

export function onSpritesLoaded(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** 取已加载好的精灵图；没加载完返回 null（渲染层先用 SVG 母版顶着，加载完自动换图）。 */
export function spriteImage(key: string): HTMLImageElement | null {
  const entry = SPRITES[key];
  if (!entry) return null;
  let img = imageCache.get(key);
  if (!img) {
    img = new Image();
    img.onload = () => {
      loadedCount++;
      listeners.forEach((fn) => fn());
    };
    img.src = entry.big;
    imageCache.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}

/** 预加载全部精灵（地图页打开时调用）。 */
export function preloadSprites(): void {
  for (const key of Object.keys(SPRITES)) spriteImage(key);
}

/* ---------- 九宫格地形相片（世界地图相片版底图）----------
   按 SVG 九宫格干净构图（无地点名、无文字、无地点图标）生成，
   相邻格海接海、雪接雪、漠接漠。地点图标与中文地名生成后按原坐标叠加。
   2026-12-21 重生中间/右中/右下三格（world-*-1600.webp，2048 生成后压至
   1600，淡彩调色匹配邻格：降饱和、提亮、轻雾罩；边缘清晰锐利硬接，
   靠色调统一衔接，不做宽幅模糊过渡带——与下排南疆/左下角的清晰衔接一致）：中间格玄苍内陆丘陵河网、东南青崖桃林竹林、
   东侧湿地过渡（不再海面切入）；右中格沧澜海西侧窄海岸+平坦海湾+少量岛屿；
   右下格无尽海域仅西北角海岸尖、海面分层。第一版九格保留为 world-v1-*.webp
   留底（备份 createPhotoRegenBackup），旧五张地形相片亦保留，均不再引用。 */
import worldNwUrl from "./assets/world-nw-1408.webp";
import worldNorthUrl from "./assets/world-north-1408.webp";
import worldNeUrl from "./assets/world-ne-1408.webp";
import worldWestUrl from "./assets/world-west-1408.webp";
import worldCenterUrl from "./assets/world-center-1600.webp";
import worldEastUrl from "./assets/world-east-1600.webp";
import worldSwUrl from "./assets/world-sw-1408.webp";
import worldSouthUrl from "./assets/world-south-1408.webp";
import worldSeUrl from "./assets/world-se-1600.webp";
// 落霞福地相片底图：干净地貌（无文字无图标无地名），地点相片与名字后叠。
import luoxiaPlateUrl from "./assets/luoxia-plate-1600.webp";

export const PLATE_URLS: Record<string, string> = {
  nw: worldNwUrl, north: worldNorthUrl, ne: worldNeUrl,
  west: worldWestUrl, center: worldCenterUrl, east: worldEastUrl,
  sw: worldSwUrl, south: worldSouthUrl, se: worldSeUrl,
  luoxia: luoxiaPlateUrl,
};
const plateCache = new Map<string, HTMLImageElement>();
export function plateImage(key: string): HTMLImageElement | null {
  let img = plateCache.get(key);
  if (!img) {
    const url = PLATE_URLS[key];
    if (!url) return null;
    img = new Image();
    img.src = url;
    img.onload = () => { for (const cb of listeners) cb(); };
    plateCache.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}
export function preloadPlates(): void {
  for (const key of Object.keys(PLATE_URLS)) plateImage(key);
}

/* ---------- 人物小人（AI 生成透底相片，非 SVG）：主角为主，陈枣/娇娇次要 ---------- */
import heroUrl from "./assets/hero-shenlinyuan.webp";
import chenzaoUrl from "./assets/chenzao.webp";
import jiaojiaoUrl from "./assets/jiaojiao.webp";

export const FIGURES: Record<string, { name: string; url: string }> = {
  hero: { name: "沈临渊", url: heroUrl },
  chenzao: { name: "陈枣", url: chenzaoUrl },
  jiaojiao: { name: "娇娇", url: jiaojiaoUrl },
};
export function figureImage(character: string): HTMLImageElement | null {
  const entry = FIGURES[character];
  if (!entry) return null;
  const key = "figure:" + character;
  let img = imageCache.get(key);
  if (!img) {
    img = new Image();
    img.onload = () => { loadedCount++; listeners.forEach((fn) => fn()); };
    img.src = entry.url;
    imageCache.set(key, img);
  }
  return img.complete && img.naturalWidth > 0 ? img : null;
}
export function preloadFigures(): void {
  for (const key of Object.keys(FIGURES)) figureImage(key);
}

/* ---------- 地图相片资产（绑书登记，2026-12-22）----------
   软件自带素材只作新建书默认库：首次打开地图/导出书包时，页面把这些
   本体存入书专属位置并登记（map-plate/map-marker/map-figure），之后
   地图显示优先用书自己的图（setBookMapAssetUrls 注入），书包带走本体。 */
export interface MapAssetDef {
  assetKey: string;
  purpose: "map-plate" | "map-marker" | "map-figure";
  mapName: string;
  url: string;
}
export const MAP_ASSET_DEFS: MapAssetDef[] = [
  ...Object.entries(PLATE_URLS).map(([k, url]) => ({
    assetKey: `plate-${k}`, purpose: "map-plate" as const,
    mapName: k === "luoxia" ? "落霞秘境" : "主世界", url,
  })),
  ...Object.entries(SPRITES).flatMap(([k, v]) => [
    { assetKey: `marker-${k}-256`, purpose: "map-marker" as const, mapName: k.startsWith("luoxia-") ? "落霞秘境" : "主世界", url: v.big },
    { assetKey: `marker-${k}-128`, purpose: "map-marker" as const, mapName: k.startsWith("luoxia-") ? "落霞秘境" : "主世界", url: v.small },
  ]),
  ...Object.entries(FIGURES).map(([k, v]) => ({
    assetKey: `figure-${k}`, purpose: "map-figure" as const, mapName: "主世界", url: v.url,
  })),
];

const bookAssetUrls = new Map<string, string>();
let bookAssetsVersion = 0;
export function setBookMapAssetUrls(assets: { assetKey: string; url: string | null }[]): number {
  let changed = false;
  for (const a of assets) {
    if (a.url && bookAssetUrls.get(a.assetKey) !== a.url) {
      bookAssetUrls.set(a.assetKey, a.url);
      changed = true;
    }
  }
  if (changed) {
    imageCache.clear();
    plateCache.clear();
    bookAssetsVersion += 1;
    listeners.forEach((fn) => fn());
  }
  return bookAssetsVersion;
}
export function spriteUrl(key: string, size: "big" | "small" = "big"): string {
  return bookAssetUrls.get(`marker-${key}-${size === "big" ? 256 : 128}`) ?? SPRITES[key]?.[size] ?? "";
}
export function plateUrl(key: string): string {
  return bookAssetUrls.get(`plate-${key}`) ?? PLATE_URLS[key] ?? "";
}
export function figureUrl(key: string): string {
  return bookAssetUrls.get(`figure-${key}`) ?? FIGURES[key]?.url ?? "";
}
