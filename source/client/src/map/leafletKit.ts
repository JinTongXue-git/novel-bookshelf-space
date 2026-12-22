// 二维画布技术（2026-12-22 由「世界地图功能 Leaflet 原型」合并）：
// Leaflet 本地打包（npm leaflet 1.9.4，不走 CDN），CRS.Simple 平面坐标系。
// 五层模型：第1层页面背景 → 第2层网格二维画布（本文件 GridCanvas）→
// 第3层地图物件（自由缩放拖动，可小于画布）→ 第4层半透明操作浮层 → 第5层弹窗。
// 坐标：数据 x/y 与 Leaflet latlng 互换 y 取负（ll），地点坐标原样不动。
import L from "leaflet";
import { MATERIAL_MAP, paletteFor } from "./materials";

export function ll(x: number, y: number): L.LatLng {
  return L.latLng(-y, x);
}
export interface Rect { x0: number; y0: number; x1: number; y1: number }
export function boundsLL(b: Rect): L.LatLngBounds {
  return L.latLngBounds(ll(b.x0, b.y1), ll(b.x1, b.y0));
}
export function esc(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] ?? c));
}
export function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** 素材母版 SVG 字符串（沙盒元素 / 无精灵地点标记共用同一份路径数据）。 */
export function svgString(matKey: string, size: number, flip = false): string {
  const m = MATERIAL_MAP.get(matKey);
  if (!m) return "";
  const pal = paletteFor(m, "");
  const paths = m.paths.map((part) => part.stroke
    ? `<path d="${part.d}" fill="none" stroke="${pal[part.role]}" stroke-width="${part.sw ?? 3}" stroke-linecap="round" stroke-linejoin="round" opacity="${part.opacity ?? 1}"/>`
    : `<path d="${part.d}" fill="${pal[part.role]}" opacity="${part.opacity ?? 1}"/>`).join("");
  const style = flip ? ` style="transform:scaleX(-1)"` : "";
  return `<svg viewBox="0 0 100 100" width="${size}" height="${size}" aria-hidden="true"${style}>${paths}</svg>`;
}

/* ===== 缩放分级表 ZOOM_MAP（原型定版，相片地图与沙盒地图共用）=====
   一张表管全程放大缩小：每个锚点定死该缩放级别下 sprite 地点图基准边长(px)、
   dot 圆点直径、label 地名显到哪一层(0 不显 / 1 大地点 / 2 全名)、tag 标签字号，
   锚点之间平滑插值。形态由 sprite 决定：<22 圆点（地点收成三态圆点，只留大区域名），
   22~52 小图，>=52 大图。最大缩放 sprite=158，约为旧版封顶 88 的 1.8 倍。 */
export interface ZoomTier { z: number; sprite: number; dot: number; label: number; tag: number; form: "dot" | "mini" | "full" }
const ZOOM_MAP = [
  { z: -8, sprite: 0, dot: 7, label: 0, tag: 11 },
  { z: -4.6, sprite: 0, dot: 9, label: 0, tag: 11.5 },
  { z: -4.0, sprite: 0, dot: 11, label: 0.9, tag: 12 },
  { z: -3.25, sprite: 28, dot: 11, label: 1, tag: 12 },
  { z: -2.8, sprite: 44, dot: 12, label: 1.15, tag: 12.5 },
  { z: -2.2, sprite: 60, dot: 13, label: 1.9, tag: 13 },
  { z: -1.6, sprite: 78, dot: 13, label: 2, tag: 13 },
  { z: -1.0, sprite: 96, dot: 14, label: 2, tag: 13.5 },
  { z: -0.4, sprite: 116, dot: 14, label: 2, tag: 14 },
  { z: 0.2, sprite: 136, dot: 15, label: 2, tag: 14.5 },
  { z: 1, sprite: 158, dot: 15, label: 2, tag: 15 },
];
export function zoomTier(z: number | undefined): ZoomTier {
  let zz = typeof z === "number" && !Number.isNaN(z) ? z : -3.7;
  const lo = ZOOM_MAP[0] as (typeof ZOOM_MAP)[number];
  const hi = ZOOM_MAP[ZOOM_MAP.length - 1] as (typeof ZOOM_MAP)[number];
  let a = lo, b = hi, t = 0;
  if (zz <= lo.z) { a = b = lo; }
  else if (zz >= hi.z) { a = b = hi; }
  else {
    for (let i = 0; i < ZOOM_MAP.length - 1; i++) {
      const cur = ZOOM_MAP[i] as (typeof ZOOM_MAP)[number];
      const nxt = ZOOM_MAP[i + 1] as (typeof ZOOM_MAP)[number];
      if (zz >= cur.z && zz <= nxt.z) { a = cur; b = nxt; break; }
    }
    t = (zz - a.z) / (b.z - a.z);
  }
  const sprite = a.sprite + (b.sprite - a.sprite) * t;
  return {
    z: zz, sprite,
    dot: a.dot + (b.dot - a.dot) * t,
    label: a.label + (b.label - a.label) * t,
    tag: a.tag + (b.tag - a.tag) * t,
    form: sprite < 22 ? "dot" : sprite < 52 ? "mini" : "full",
  };
}

/** 连线顺序数字牌随缩放显隐：缩远整牌不创建，-1.15→-0.55 淡入，选中例外。 */
export const ROUTE_TAG_HIDE_Z = -1.15;
export const ROUTE_TAG_FULL_Z = -0.55;
export function routeTagOpacity(z: number | undefined, selected: boolean): number {
  if (selected) return 1;
  const zz = typeof z === "number" && !Number.isNaN(z) ? z : -3.7;
  return clampNum((zz - ROUTE_TAG_HIDE_Z) / (ROUTE_TAG_FULL_Z - ROUTE_TAG_HIDE_Z), 0, 1) * 0.92;
}

/** 第2层网格二维画布：网格画在画布坐标里，拖动缩放跟着走、无限延伸。
 *  不设 maxBounds、不锁 minZoom：地图能缩到很小、拖到任意位置，四周露网格。 */
export function makeGridLayer(): L.GridLayer {
  const GridCanvas = L.GridLayer.extend({
    createTile(coords: L.Coords): HTMLElement {
      const size = this.getTileSize();
      const tile = document.createElement("canvas");
      tile.width = size.x; tile.height = size.y;
      const ctx = tile.getContext("2d");
      if (!ctx) return tile;
      const scale = Math.pow(2, coords.z);
      const x0 = (coords.x * size.x) / scale;
      const y0 = (coords.y * size.y) / scale;
      let major = 125;
      while (major * scale < 48) major *= 2;
      while (major * scale >= 96) major /= 2;
      const minor = major / 4;
      const lines = (from: number, span: number, origin: number) => {
        const out: { pos: number; major: boolean; axis: boolean }[] = [];
        const n0 = Math.floor(from / minor), n1 = Math.ceil((from + span) / minor);
        for (let n = n0; n <= n1; n++) {
          out.push({ pos: (n * minor - origin) * scale, major: n % 4 === 0, axis: n === 0 });
        }
        return out;
      };
      const draw = (list: { pos: number; major: boolean; axis: boolean }[], vertical: boolean) => {
        for (const l of list) {
          ctx.strokeStyle = l.axis ? "rgba(217,179,106,.55)"
            : l.major ? "rgba(214,226,196,.34)" : "rgba(214,226,196,.16)";
          ctx.lineWidth = 1;
          ctx.beginPath();
          const p = Math.round(l.pos) + 0.5;
          if (vertical) { ctx.moveTo(p, 0); ctx.lineTo(p, size.y); }
          else { ctx.moveTo(0, p); ctx.lineTo(size.x, p); }
          ctx.stroke();
        }
      };
      draw(lines(x0, size.x / scale, x0), true);
      draw(lines(y0, size.y / scale, y0), false);
      return tile;
    },
  });
  // GridLayer 默认 minZoom 为 0，画布全程在负缩放级别，必须同步放开
  return new (GridCanvas as unknown as new (opts: Record<string, unknown>) => L.GridLayer)({ interactive: false, minZoom: -8, maxZoom: 1 });
}

export function makeCanvasMap(el: HTMLElement): L.Map {
  const map = L.map(el, {
    crs: L.CRS.Simple, minZoom: -8, maxZoom: 1, zoomSnap: 0, zoomDelta: 0.5,
    wheelPxPerZoomLevel: 90, attributionControl: false, zoomControl: false,
  });
  makeGridLayer().addTo(map);
  return map;
}

/** 地名标签 HTML：随缩放淡入淡出，字号近恒定不挡镇。 */
export function tagHTML(text: string, tier: ZoomTier, opacity: number, sizeBoost = 0): string {
  if (opacity <= 0.03) return "";
  const fs = (tier.tag + sizeBoost).toFixed(1);
  return `<span class="mc-tag" style="font-size:${fs}px;opacity:${opacity.toFixed(2)}">${esc(text)}</span>`;
}
