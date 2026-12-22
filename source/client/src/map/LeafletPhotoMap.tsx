// 相片地图 Leaflet 版（2026-12-22 由「世界地图功能 Leaflet 原型」合并，只换显示/交互层）：
// 五层页面（背景→网格画布→地图物件自由缩放拖动→半透明操作浮层→第5层弹窗）、
// 左侧圆球组（三态/地点图/人物图）、素材弹窗长按拖放、左键选中右键编辑、
// ZOOM_MAP 缩放分级（远圆点/中淡入/近大图、最大档约1.8倍）、顶栏一行、
// 保存定基准/还原全部（保存走现有数据库接口真落库）、小说地图时间线底部渐变+编辑按钮、
// 连线两端绑定直线跟随+17px半透明顺序数字牌缩远隐藏。无青崖一带、无地图内切换钮（只走边栏）。
// 数据不变：地点/三态/章节位置/连线仍是原表原接口；拖动与编辑先进入待保存工作副本，
// 点「保存」才逐项写库，「还原全部」回到上一次保存（即数据库现状）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./mapCanvas.css";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../../server/src/actions";
import { MATERIAL_MAP, placeMarkerMaterials } from "./materials";
import {
  WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H, effStateAt,
  type ChapterLink, type ChapterPoint, type MapFeature, type StateChange,
} from "./mapRender";
import { SPRITES, spriteUrl, plateUrl, figureUrl } from "./sprites";
import {
  ll, boundsLL, esc, clampNum, svgString, zoomTier, routeTagOpacity,
  makeCanvasMap, tagHTML, type Rect, type ZoomTier,
} from "./leafletKit";

const FIELDS = actionFields<typeof Actions>();

export interface MapInfo {
  id: number; bookId: number; name: string;
  kind: "world" | "secret" | "upper" | "custom";
  description: string; featureCount: number;
}
export type MapMode = "watch" | "edit" | "chapter";
export const CHARACTER_LABEL: Record<string, string> = { hero: "沈临渊", chenzao: "陈枣", jiaojiao: "娇娇" };
export const FIGURE_KEYS = ["hero", "chenzao", "jiaojiao"] as const;
export type FigureKey = (typeof FIGURE_KEYS)[number];

export interface UsageRow { kind: "place" | "figure"; materialKey: string; useCount: number; lastUsedAt: string }
export function usageScore(usage: UsageRow[], kind: "place" | "figure", key: string): number {
  const row = usage.find((u) => u.kind === kind && u.materialKey === key);
  if (!row) return 0;
  const ageDays = Math.max(0, (Date.now() - new Date(row.lastUsedAt).getTime()) / 86_400_000);
  return row.useCount * 10 + Math.max(0, 30 - ageDays);
}

interface PendingPoint {
  character: FigureKey; chapter: number;
  featureId: number | null; x: number; y: number; deleted?: boolean;
}
interface Working {
  features: MapFeature[];
  links: ChapterLink[]; // 仅本图连线
  points: PendingPoint[];
}
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

function isMajor(f: MapFeature): boolean {
  return f.scale >= 1.1 || ["沈家坞", "青崖镇", "青石坊市", "落霞福地入口", "青云宗山门",
    "听潮城", "万族王庭", "小塔碎片·福地核心"].includes(f.name);
}

export function LeafletPhotoMap({ bookId, map, features: propFeatures, stateChanges,
  timelinePoints, timelineLinks, chapter, maxChapter,
  onChapterChange, mode, onModeChange, onChanged, usage }: {
  bookId: number;
  map: MapInfo;
  features: MapFeature[];
  stateChanges: StateChange[];
  timelinePoints: ChapterPoint[];
  timelineLinks: ChapterLink[];
  chapter: number | null;
  maxChapter: number;
  onChapterChange: (n: number) => void;
  mode: MapMode;
  onModeChange: (m: MapMode) => void;
  onChanged: () => void;
  usage: UsageRow[];
}) {
  const isWorld = map.kind === "world";
  const editMode = mode === "edit";
  const chapterEdit = mode === "chapter";
  const stateChapter = chapter ?? 1;
  const bounds: Rect = isWorld
    ? { x0: WORLD_X0, y0: WORLD_Y0, x1: WORLD_X0 + WORLD_W, y1: WORLD_Y0 + WORLD_H }
    : { x0: 0, y0: 0, x1: 4000, y1: 3000 };
  const isLuoxia = !isWorld && (map.name.includes("落霞") || propFeatures.some((f) => f.material.startsWith("luoxia-")));

  const propLinks = useMemo(
    () => timelineLinks.filter((l) => l.mapId === map.id), [timelineLinks, map.id]);
  const [baseline, setBaseline] = useState<Working>(() => ({
    features: clone(propFeatures), links: clone(propLinks), points: [],
  }));
  const [working, setWorking] = useState<Working>(baseline);
  const dirty = useMemo(
    () => JSON.stringify(working) !== JSON.stringify(baseline), [working, baseline]);
  // 数据库数据变化（保存后刷新/外部写入）：没有未保存改动时同步为新基准
  const propKey = useMemo(
    () => JSON.stringify({ f: propFeatures, l: propLinks }), [propFeatures, propLinks]);
  const lastPropKey = useRef(propKey);
  useEffect(() => {
    if (propKey === lastPropKey.current) return;
    lastPropKey.current = propKey;
    if (!dirty) {
      const next: Working = { features: clone(propFeatures), links: clone(propLinks), points: [] };
      setBaseline(next);
      setWorking(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propKey]);

  const [authorView, setAuthorView] = useState(false);
  const [layers, setLayers] = useState({ places: true, labels: true, routes: true, figures: true });
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [selectedLinkId, setSelectedLinkId] = useState<number | null>(null);
  const [legendOpen, setLegendOpen] = useState(false);
  const [matKind, setMatKind] = useState<"places" | "figures" | null>(null);
  const [editFeatureId, setEditFeatureId] = useState<number | null>(null);
  const [editLinkId, setEditLinkId] = useState<number | null>(null);
  const [tlEditOpen, setTlEditOpen] = useState(false);
  const [linkFromId, setLinkFromId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [coord, setCoord] = useState("");
  const [saving, setSaving] = useState(false);
  const [playing, setPlaying] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 4200);
  }, []);

  const features = working.features;
  const featureById = useCallback(
    (id: number | null | undefined) => features.find((f) => f.id === id) ?? null, [features]);

  // 截至当前章人物位置（待保存覆盖优先），只显示在本图上的
  const effectivePoints = useMemo<ChapterPoint[]>(() => {
    if (chapter === null) return [];
    const byChar = new Map<string, ChapterPoint>();
    for (const pt of [...timelinePoints].sort((a, b) => a.chapter - b.chapter || a.id - b.id)) {
      if (pt.chapter <= chapter) byChar.set(pt.character, pt);
    }
    for (const pp of [...working.points].sort((a, b) => a.chapter - b.chapter)) {
      if (pp.chapter <= chapter) {
        byChar.set(pp.character, {
          id: -1, mapId: map.id, chapter: pp.chapter, character: pp.character,
          featureId: pp.featureId,
          featureName: pp.deleted ? "__deleted__" : (featureById(pp.featureId)?.name ?? "手动位置"),
          x: pp.x, y: pp.y, note: "",
        });
      }
    }
    return [...byChar.values()].filter((pt) => pt.mapId === map.id && pt.featureName !== "__deleted__");
  }, [timelinePoints, working.points, chapter, map.id, featureById]);
  const heroPoint = effectivePoints.find((pt) => pt.character === "hero") ?? null;

  // 连线顺序号：全部地图按章节、创建先后排（与旧版一致）；本图待保存连线参与排序
  const visibleLinks = useMemo(() => {
    if (chapter === null) return [];
    const others = timelineLinks.filter((l) => l.mapId !== map.id);
    return [...others, ...working.links]
      .sort((a, b) => a.chapter - b.chapter || a.id - b.id)
      .map((link, i) => ({ link, seq: i + 1 }))
      .filter(({ link }) => link.chapter <= chapter && link.mapId === map.id);
  }, [timelineLinks, working.links, chapter, map.id]);

  const effOf = useCallback((f: MapFeature) =>
    authorView ? "lit" as const : effStateAt(f, stateChanges, stateChapter),
  [authorView, stateChanges, stateChapter]);

  /* ---------- Leaflet 实例与图层 ---------- */
  const boxRef = useRef<HTMLDivElement>(null);
  const mapElRef = useRef<HTMLDivElement>(null);
  const leafRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.LayerGroup | null>(null);
  const routeLayerRef = useRef<L.LayerGroup | null>(null);
  const placeLayerRef = useRef<L.LayerGroup | null>(null);
  const figureLayerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef(new Map<number, L.Marker>());
  const figureMarkersRef = useRef(new Map<string, L.Marker>());
  const routeObjsRef = useRef(new Map<number, {
    line: L.Polyline; hit: L.Polyline; halo: L.Polyline | null;
    dot: L.CircleMarker; label: L.Marker | null; fromId: number; toId: number;
  }>());
  const draggingIdRef = useRef<number | null>(null);
  const draggingFigureRef = useRef<string | null>(null);
  // 拖动中的实时坐标（不进 React state，松手才提交工作副本）
  const dragPosRef = useRef(new Map<number, { x: number; y: number }>());
  const fittedRef = useRef(false);

  // 最新状态镜像，供 Leaflet 事件处理读取
  const stRef = useRef({ mode, authorView, layers, selectedId, selectedLinkId, chapter, linkFromId, working });
  stRef.current = { mode, authorView, layers, selectedId, selectedLinkId, chapter, linkFromId, working };

  const posOfFeature = useCallback((f: MapFeature) => dragPosRef.current.get(f.id) ?? f, []);
  const pointXY = useCallback((pt: ChapterPoint) => {
    const f = featureById(pt.featureId);
    if (f) { const p = posOfFeature(f); return { x: p.x, y: p.y, name: f.name }; }
    return { x: pt.x, y: pt.y, name: pt.featureName };
  }, [featureById, posOfFeature]);

  /* ---------- 图标（ZOOM_MAP 分级，原型定版） ---------- */
  const labelOpacity = useCallback((f: MapFeature, tier: ZoomTier) => {
    if (!stRef.current.layers.labels) return 0;
    if (stRef.current.selectedId === f.id) return 1;
    const major = isMajor(f);
    const lo = major ? 0.15 : 1.25, hi = major ? 0.75 : 1.9;
    return clampNum((tier.label - lo) / (hi - lo), 0, 1);
  }, []);

  const markerIcon = useCallback((f: MapFeature): L.DivIcon => {
    const mapObj = leafRef.current;
    const tier = zoomTier(mapObj?.getZoom());
    const st = effOf(f);
    const has = !!SPRITES[f.material];
    const selected = stRef.current.selectedId === f.id;
    let cls = "mc-mk" + (selected ? " selected" : "");
    const name = st === "rumor" ? `${f.name}【听闻】` : f.name;
    if (st === "dark" && !stRef.current.authorView) {
      const ball = tier.form === "dot" ? Math.round(tier.dot + 2) : 15;
      const qOp = selected ? 1
        : clampNum((tier.label - 1.5) / 0.4, 0, 1) * (stRef.current.layers.labels ? 1 : 0);
      const qTag = tagHTML("？？？", tier, qOp, 0);
      cls += " darkdot";
      const html = `<div class="${cls}"><div class="darkball" style="width:${ball}px;height:${ball}px"></div>${qTag}</div>`;
      const dw = qTag ? 90 : ball + 16;
      return L.divIcon({ className: "", html, iconSize: [dw, ball + (qTag ? 28 : 4)], iconAnchor: [dw / 2, ball / 2 + 1] });
    }
    if (tier.form === "dot") {
      if (!has && isMajor(f) && labelOpacity(f, tier) > 0.03) {
        cls += " region" + (st === "rumor" ? " rumor" : "");
        const html = `<div class="${cls}">${tagHTML(name, tier, labelOpacity(f, tier), 2.5)}</div>`;
        return L.divIcon({ className: "", html, iconSize: [200, 38], iconAnchor: [100, 19] });
      }
      const d = Math.round(tier.dot * (isMajor(f) ? 1.3 : 1) * (selected ? 1.35 : 1));
      const dTag = selected ? tagHTML(name, tier, 1, 0) : "";
      const html = `<div class="${cls}"><div class="pdot ${st}${isMajor(f) ? " major" : ""}" style="width:${d}px;height:${d}px"></div>${dTag}</div>`;
      const w = dTag ? 130 : d + 18;
      return L.divIcon({ className: "", html, iconSize: [w, d + (dTag ? 28 : 2)], iconAnchor: [w / 2, d / 2 + 1] });
    }
    const size = Math.round(clampNum(tier.sprite * (f.scale || 1), 20, 235));
    const op = labelOpacity(f, tier);
    if (has) {
      cls += st === "rumor" ? " rumor" : "";
      const imgOp = size < 44 ? (0.55 + 0.45 * (size - 20) / 24).toFixed(2) : "1";
      const flipStyle = f.flip ? "transform:scaleX(-1);" : "";
      const html = `<div class="${cls}"><img src="${spriteUrl(f.material) ?? ""}" alt="" style="width:${size}px;height:${size}px;object-fit:contain;opacity:${imgOp};${flipStyle}">${tagHTML(name, tier, op, 0)}</div>`;
      return L.divIcon({ className: "", html, iconSize: [Math.max(size, 120), size + 32], iconAnchor: [Math.max(size, 120) / 2, size - 4] });
    }
    // 无精灵的存量地点是区域名（沧澜海/青崖松林等），只显示中文名。
    // SVG 沙盒构图素材绝不进相片地图：新地点只能拖地点图精灵（服务端同校验）。
    cls += " region" + (st === "rumor" ? " rumor" : "");
    const html = `<div class="${cls}">${tagHTML(name, tier, op, 2)}</div>`;
    return L.divIcon({ className: "", html, iconSize: [200, 38], iconAnchor: [100, 19] });
  }, [effOf, labelOpacity]);

  const figureIcon = useCallback((pt: ChapterPoint): L.DivIcon => {
    const tier = zoomTier(leafRef.current?.getZoom());
    const isHero = pt.character === "hero";
    const size = Math.round(clampNum(tier.sprite * (isHero ? 1.08 : 0.92), isHero ? 48 : 40, isHero ? 170 : 140));
    const label = CHARACTER_LABEL[pt.character] ?? pt.character;
    const html = `<div class="mc-mk hero"><img src="${figureUrl(pt.character) ?? ""}" alt="${esc(label)}" style="width:${Math.round(size * 0.72)}px;height:${size}px;object-fit:contain">${tagHTML(label, tier, stRef.current.layers.labels ? 1 : 0, 0.5)}</div>`;
    return L.divIcon({ className: "", html, iconSize: [Math.max(120, size), size + 32], iconAnchor: [Math.max(120, size) / 2, size - 2] });
  }, []);

  /* ---------- 图层构建 ---------- */
  const buildBase = useCallback(() => {
    const layer = baseLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    if (isWorld) {
      const cells: [string, number, number][] = [
        ["nw", -4000, -3000], ["north", 0, -3000], ["ne", 4000, -3000],
        ["west", -4000, 0], ["center", 0, 0], ["east", 4000, 0],
        ["sw", -4000, 3000], ["south", 0, 3000], ["se", 4000, 3000],
      ];
      for (const [key, x, y] of cells) {
        const url = plateUrl(key);
        if (url) L.imageOverlay(url, boundsLL({ x0: x, y0: y, x1: x + 4000, y1: y + 3000 })).addTo(layer);
      }
    } else if (isLuoxia) {
      const url = plateUrl("luoxia");
      if (url) L.imageOverlay(url, boundsLL(bounds)).addTo(layer);
    } else {
      L.rectangle(boundsLL(bounds), {
        color: "rgba(217,179,106,.55)", weight: 1, fillColor: "#2c3d33", fillOpacity: 0.92,
      }).addTo(layer);
      const html = map.kind === "upper"
        ? `<div class="mc-empty-plate"><div><div class="big">${esc(map.name)}</div><p>上层世界 · 骨架待建<br>飞升剧情写到这里，再在沙盒地图推演布局、生成相片底图</p></div></div>`
        : `<div class="mc-empty-plate"><div><div class="big">${esc(map.name)}</div><p>新建地图 · 暂无相片底图<br>切到编辑模式，点左侧地点图圆球，<br>长按素材拖进来摆位置</p></div></div>`;
      L.marker(ll((bounds.x0 + bounds.x1) / 2, (bounds.y0 + bounds.y1) / 2), {
        icon: L.divIcon({ className: "", html, iconSize: [560, 360], iconAnchor: [280, 180] }),
        interactive: false,
      }).addTo(layer);
    }
    // 地图物件边缘描线，和网格画布分清界限
    L.rectangle(boundsLL(bounds), {
      color: "rgba(217,179,106,.45)", weight: 1, fill: false, interactive: false,
    }).addTo(layer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWorld, isLuoxia, map.kind, map.name]);

  const updateRouteGeometry = useCallback(() => {
    for (const o of routeObjsRef.current.values()) {
      const a = stRef.current.working.features.find((f) => f.id === o.fromId);
      const b = stRef.current.working.features.find((f) => f.id === o.toId);
      if (!a || !b) continue;
      const pa = posOfFeature(a), pb = posOfFeature(b);
      const latlngs = [ll(pa.x, pa.y), ll(pb.x, pb.y)];
      o.line.setLatLngs(latlngs);
      o.hit.setLatLngs(latlngs);
      if (o.halo) o.halo.setLatLngs(latlngs);
      o.dot.setLatLng(ll(pb.x, pb.y));
      if (o.label) o.label.setLatLng(ll((pa.x + pb.x) / 2, (pa.y + pb.y) / 2));
    }
  }, [posOfFeature]);

  const buildRoutes = useCallback(() => {
    const layer = routeLayerRef.current;
    const mapObj = leafRef.current;
    if (!layer || !mapObj) return;
    layer.clearLayers();
    routeObjsRef.current.clear();
    if (!stRef.current.layers.routes) return;
    const tier = zoomTier(mapObj.getZoom());
    const lw = 1.6 + (tier.sprite / 158) * 1.7;
    const lr = 3 + (tier.sprite / 158) * 2.5;
    for (const { link, seq } of visibleLinks) {
      const a = featureById(link.fromFeatureId);
      const b = featureById(link.toFeatureId);
      if (!a || !b) continue;
      const pa = posOfFeature(a), pb = posOfFeature(b);
      const latlngs = [ll(pa.x, pa.y), ll(pb.x, pb.y)];
      const sel = stRef.current.selectedLinkId === link.id;
      const color = link.color || "#c8452c";
      const halo = sel ? L.polyline(latlngs, {
        color: "#d9b36a", weight: lw + 6, opacity: 0.5, smoothFactor: 0, interactive: false,
      }).addTo(layer) : null;
      const line = L.polyline(latlngs, {
        color, weight: sel ? lw + 1.8 : lw, dashArray: sel ? undefined : "8 8",
        opacity: 0.92, smoothFactor: 0, bubblingMouseEvents: false,
      }).addTo(layer);
      const hit = L.polyline(latlngs, {
        color: "#000000", weight: 20, opacity: 0, smoothFactor: 0, bubblingMouseEvents: false,
      }).addTo(layer);
      const dot = L.circleMarker(ll(pb.x, pb.y), {
        radius: lr, color: "#fff6dd", weight: 1.5, fillColor: color, fillOpacity: 1, interactive: false,
      }).addTo(layer);
      const tagOp = routeTagOpacity(mapObj.getZoom(), sel);
      let label: L.Marker | null = null;
      if (tagOp > 0.02) {
        const text = link.label.trim() || String(seq);
        const w = Math.max(17, 11 + text.length * 7);
        label = L.marker(ll((pa.x + pb.x) / 2, (pa.y + pb.y) / 2), {
          icon: L.divIcon({
            className: "",
            html: `<div class="mc-route-tag${sel ? " selected" : ""}" style="border-color:${esc(color)};opacity:${tagOp.toFixed(2)}">${esc(text)}</div>`,
            iconSize: [w, 17], iconAnchor: [w / 2, 8.5],
          }),
          keyboard: false, zIndexOffset: 600, bubblingMouseEvents: false,
        }).addTo(layer);
      }
      const onClick = () => selectLink(link.id, seq);
      const onCtx = (e: L.LeafletMouseEvent) => {
        e.originalEvent.preventDefault();
        if (stRef.current.mode === "watch") { toast("观看模式不能编辑连线，切到编辑模式再右键"); return; }
        if (stRef.current.selectedLinkId !== link.id) { selectLink(link.id, seq); return; }
        setEditLinkId(link.id);
      };
      for (const obj of [line, hit, label]) {
        if (!obj) continue;
        obj.on("click", onClick);
        obj.on("contextmenu", onCtx);
      }
      routeObjsRef.current.set(link.id, { line, hit, halo, dot, label, fromId: a.id, toId: b.id });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visibleLinks, featureById, posOfFeature]);

  const paintSelection = useCallback(() => {
    for (const [id, marker] of markersRef.current) {
      const el = marker.getElement();
      const mk = el?.querySelector(".mc-mk");
      if (mk) mk.classList.toggle("selected", stRef.current.selectedId === id);
    }
  }, []);

  const selectFeature = useCallback((id: number | null) => {
    setSelectedId(id);
    if (id !== null) setSelectedLinkId(null);
  }, []);
  const selectLink = useCallback((id: number, seq?: number) => {
    if (stRef.current.mode === "watch") {
      setSelectedLinkId(id);
      setSelectedId(null);
      return;
    }
    setSelectedLinkId(id);
    setSelectedId(null);
    const link = stRef.current.working.links.find((l) => l.id === id);
    if (link) toast(`已选中连线「${link.label.trim() || seq || ""}」${link.fromName} → ${link.toName}，再右键打开编辑窗`);
  }, [toast]);

  const tryLinkClick = useCallback((featureId: number) => {
    const from = stRef.current.linkFromId;
    const ch = stRef.current.chapter;
    if (ch === null) return;
    if (from === null) {
      setLinkFromId(featureId);
      const f = stRef.current.working.features.find((x) => x.id === featureId);
      toast(`连线起点已选「${f?.name ?? ""}」，再点第二个地点成线`);
      return;
    }
    if (from === featureId) { toast("连线两端不能是同一个地点，请点另一个地点"); return; }
    const a = stRef.current.working.features.find((x) => x.id === from);
    const b = stRef.current.working.features.find((x) => x.id === featureId);
    if (!a || !b) return;
    const dup = stRef.current.working.links.find((l) => l.chapter === ch &&
      ((l.fromFeatureId === from && l.toFeatureId === featureId) ||
        (l.fromFeatureId === featureId && l.toFeatureId === from)));
    setLinkFromId(null);
    if (dup) { setSelectedLinkId(dup.id); toast(`这条线已经有了：${dup.fromName} — ${dup.toName}`); return; }
    const tempId = -Date.now();
    setWorking((w) => ({
      ...w,
      links: [...w.links, {
        id: tempId, mapId: map.id, chapter: ch, fromFeatureId: from, toFeatureId: featureId,
        fromName: a.name, toName: b.name, label: "", color: "#c8452c",
      }],
    }));
    setSelectedLinkId(tempId);
    toast(`第 ${ch} 章已连线：${a.name} — ${b.name}，点「保存」定下来`);
  }, [map.id, toast]);

  const buildPlaces = useCallback(() => {
    const layer = placeLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    markersRef.current.clear();
    if (!stRef.current.layers.places) return;
    const sorted = [...stRef.current.working.features].sort((a, b) => a.y - b.y);
    for (const f of sorted) {
      const p = posOfFeature(f);
      const marker = L.marker(ll(p.x, p.y), {
        icon: markerIcon(f),
        draggable: stRef.current.mode === "edit",
        keyboard: false, bubblingMouseEvents: false,
      });
      marker.on("click", (e) => {
        const alt = (e.originalEvent as MouseEvent).altKey;
        if (alt && stRef.current.mode === "edit") {
          selectFeature(f.id);
          setEditFeatureId(f.id);
          toast(`准备删除「${f.name || "未命名地点"}」：在编辑窗里点删除，再点「保存」生效`);
          return;
        }
        if (stRef.current.mode === "chapter" && stRef.current.linkFromId !== null) {
          selectFeature(f.id);
          tryLinkClick(f.id);
          return;
        }
        if (stRef.current.mode === "chapter" && (e.originalEvent as MouseEvent).shiftKey) {
          selectFeature(f.id);
          tryLinkClick(f.id);
          return;
        }
        selectFeature(f.id);
      });
      marker.on("contextmenu", (e) => {
        e.originalEvent.preventDefault();
        if (stRef.current.mode === "watch") { toast("观看模式不能编辑，切到编辑模式再右键"); return; }
        if (stRef.current.selectedId !== f.id) {
          selectFeature(f.id);
          toast(`已选中「${f.name}」，再右键打开编辑窗`);
          return;
        }
        setEditFeatureId(f.id);
      });
      marker.on("dragstart", () => {
        // 拖动修复：dragstart 里绝不重建图标——setIcon 会换掉正在拖的 DOM 节点，
        // Leaflet 拖拽绑在旧节点上，拖十几像素就断。拖动中只切选中样式类。
        draggingIdRef.current = f.id;
        setSelectedId(f.id);
        setSelectedLinkId(null);
        stRef.current.selectedId = f.id;
        paintSelection();
      });
      marker.on("drag", () => {
        const latlng = marker.getLatLng();
        dragPosRef.current.set(f.id, { x: Math.round(latlng.lng), y: Math.round(-latlng.lat) });
        updateRouteGeometry();
        // 绑定该地点的人物跟着走
        for (const pt of effectivePointsRef.current) {
          if (pt.featureId === f.id) {
            const fm = figureMarkersRef.current.get(pt.character);
            if (fm) fm.setLatLng(ll(latlng.lng + 150, -latlng.lat - 60));
          }
        }
      });
      marker.on("dragend", () => {
        draggingIdRef.current = null;
        const latlng = marker.getLatLng();
        const nx = Math.round(latlng.lng), ny = Math.round(-latlng.lat);
        dragPosRef.current.delete(f.id);
        setWorking((w) => ({
          ...w,
          features: w.features.map((x) => (x.id === f.id ? { ...x, x: nx, y: ny } : x)),
          links: w.links.map((l) => l),
        }));
        toast(`「${f.name || "未命名地点"}」已移到 (${nx}, ${ny})，点「保存」定下来`);
      });
      marker.addTo(layer);
      markersRef.current.set(f.id, marker);
    }
  }, [markerIcon, posOfFeature, paintSelection, selectFeature, toast, tryLinkClick, updateRouteGeometry]);

  const effectivePointsRef = useRef(effectivePoints);
  effectivePointsRef.current = effectivePoints;

  const buildFigures = useCallback(() => {
    const layer = figureLayerRef.current;
    if (!layer) return;
    layer.clearLayers();
    figureMarkersRef.current.clear();
    if (!stRef.current.layers.figures) return;
    for (const pt of effectivePointsRef.current) {
      const xy = pointXY(pt);
      const marker = L.marker(ll(xy.x + 150, xy.y - 60), {
        icon: figureIcon(pt),
        draggable: stRef.current.mode === "chapter",
        keyboard: false, bubblingMouseEvents: false, zIndexOffset: 1000,
      });
      marker.on("click", (e) => {
        if ((e.originalEvent as MouseEvent).altKey && stRef.current.mode === "chapter") {
          const ch = stRef.current.chapter;
          if (ch === null) return;
          setWorking((w) => ({
            ...w,
            points: [...w.points.filter((p) => !(p.character === pt.character && p.chapter === ch)),
              { character: pt.character as FigureKey, chapter: ch, featureId: null, x: 0, y: 0, deleted: true }],
          }));
          toast(`已删除小人「${CHARACTER_LABEL[pt.character] ?? pt.character}」（第 ${ch} 章起不再显示），点「保存」生效，「还原全部」可撤销`);
        }
      });
      marker.on("dragstart", () => { draggingFigureRef.current = pt.character; });
      marker.on("dragend", () => {
        draggingFigureRef.current = null;
        const ch = stRef.current.chapter;
        if (ch === null) return;
        const latlng = marker.getLatLng();
        const wx = latlng.lng - 150, wy = -latlng.lat + 60;
        // 落到最近地点旁则绑定该地点（拖地点人物跟走），空地按坐标放
        let near: MapFeature | null = null;
        let best = Infinity;
        for (const f of stRef.current.working.features) {
          if (!SPRITES[f.material] && f.scale < 1.3) continue;
          const d = Math.hypot(f.x - wx, f.y - wy);
          if (d < best) { best = d; near = f; }
        }
        const zoom = leafRef.current?.getZoom() ?? -2;
        const tol = 260 / Math.pow(2, zoom + 2);
        const bound = near && best <= Math.max(180, tol) ? near : null;
        setWorking((w) => ({
          ...w,
          points: [...w.points.filter((p) => !(p.character === pt.character && p.chapter === ch)),
            {
              character: pt.character as FigureKey, chapter: ch,
              featureId: bound ? bound.id : null,
              x: bound ? bound.x : Math.round(wx), y: bound ? bound.y : Math.round(wy),
            }],
        }));
        toast(`第 ${ch} 章：${CHARACTER_LABEL[pt.character] ?? pt.character}已放到${bound ? bound.name : "手动位置"}，点「保存」定下来`);
      });
      marker.addTo(layer);
      figureMarkersRef.current.set(pt.character, marker);
    }
  }, [figureIcon, pointXY, toast]);

  const refreshIcons = useCallback(() => {
    buildRoutes();
    for (const f of stRef.current.working.features) {
      const marker = markersRef.current.get(f.id);
      // 拖动中的标记不重建图标，免得拖拽被换节点打断
      if (marker && f.id !== draggingIdRef.current) marker.setIcon(markerIcon(f));
    }
    for (const pt of effectivePointsRef.current) {
      const marker = figureMarkersRef.current.get(pt.character);
      if (marker && pt.character !== draggingFigureRef.current) marker.setIcon(figureIcon(pt));
    }
  }, [buildRoutes, figureIcon, markerIcon]);

  const fitAll = useCallback(() => {
    const mapObj = leafRef.current;
    if (!mapObj) return;
    mapObj.invalidateSize();
    mapObj.fitBounds(boundsLL(bounds), { padding: [36, 36], animate: false });
    refreshIcons();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshIcons]);

  /* ---------- 初始化 / 同步 ---------- */
  useEffect(() => {
    const el = mapElRef.current;
    if (!el || leafRef.current) return;
    const mapObj = makeCanvasMap(el);
    leafRef.current = mapObj;
    baseLayerRef.current = L.layerGroup().addTo(mapObj);
    routeLayerRef.current = L.layerGroup().addTo(mapObj);
    placeLayerRef.current = L.layerGroup().addTo(mapObj);
    figureLayerRef.current = L.layerGroup().addTo(mapObj);
    mapObj.on("zoomend", () => refreshIconsRef.current());
    mapObj.on("mousemove", (e) => {
      setCoord(`坐标 x=${Math.round(e.latlng.lng)}，y=${Math.round(-e.latlng.lat)}`);
    });
    mapObj.on("click", () => {
      if (stRef.current.mode !== "watch") {
        setSelectedId(null);
        setSelectedLinkId(null);
      }
    });
    mapObj.on("contextmenu", (e) => {
      if (stRef.current.mode !== "watch") e.originalEvent.preventDefault();
    });
    const ro = new ResizeObserver(() => mapObj.invalidateSize());
    ro.observe(el);
    buildBaseRef.current();
    buildRoutesRef.current();
    buildPlacesRef.current();
    buildFiguresRef.current();
    if (!fittedRef.current) {
      fittedRef.current = true;
      requestAnimationFrame(() => fitAllRef.current());
    }
    return () => {
      ro.disconnect();
      mapObj.remove();
      leafRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshIconsRef = useRef(refreshIcons); refreshIconsRef.current = refreshIcons;
  const buildBaseRef = useRef(buildBase); buildBaseRef.current = buildBase;
  const buildRoutesRef = useRef(buildRoutes); buildRoutesRef.current = buildRoutes;
  const buildPlacesRef = useRef(buildPlaces); buildPlacesRef.current = buildPlaces;
  const buildFiguresRef = useRef(buildFigures); buildFiguresRef.current = buildFigures;
  const fitAllRef = useRef(fitAll); fitAllRef.current = fitAll;

  useEffect(() => { buildBase(); }, [buildBase]);
  useEffect(() => { buildPlaces(); }, [buildPlaces, working.features, mode, authorView, layers.places, layers.labels, stateChapter]);
  useEffect(() => { buildRoutes(); }, [buildRoutes, layers.routes, selectedLinkId]);
  useEffect(() => { buildFigures(); }, [buildFigures, effectivePoints, mode, layers.figures, layers.labels, working.features]);
  useEffect(() => { paintSelection(); }, [selectedId, paintSelection]);

  /* ---------- 保存 / 还原（真落库） ---------- */
  const saveAll = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const base = baseline;
      const work = working;
      const idMap = new Map<number, number>();
      // 1) 删除的地点（连带删连线，服务端处理）
      for (const bf of base.features) {
        if (!work.features.some((f) => f.id === bf.id)) {
          await api.deleteFeature({ id: bf.id });
        }
      }
      // 2) 新增地点
      for (const f of work.features) {
        if (f.id < 0) {
          const res = await api.createFeature({
            mapId: map.id, material: f.material, name: f.name, x: Math.round(f.x), y: Math.round(f.y),
            scale: f.scale, flip: f.flip, state: f.state, chapter: f.chapter,
            faction: f.faction, note: f.note, zOrder: f.zOrder,
          });
          idMap.set(f.id, res.feature.id);
        }
      }
      // 3) 修改的地点（只传变化字段，防抹名/抹坐标）
      for (const f of work.features) {
        if (f.id < 0) continue;
        const bf = base.features.find((x) => x.id === f.id);
        if (!bf) continue;
        const patch: Record<string, unknown> = {};
        const keys = ["material", "name", "x", "y", "scale", "flip", "state", "chapter", "faction", "note", "zOrder"] as const;
        for (const k of keys) if (f[k] !== bf[k]) patch[k] = f[k];
        if (Object.keys(patch).length > 0) {
          await api.updateFeature({ id: f.id, patch } as Parameters<typeof api.updateFeature>[0]);
        }
      }
      // 4) 删除的连线（端点地点已删的服务端已连带删，跳过）
      const deletedFeatureIds = new Set(base.features
        .filter((bf) => !work.features.some((f) => f.id === bf.id)).map((f) => f.id));
      for (const bl of base.links) {
        if (!work.links.some((l) => l.id === bl.id)
          && !deletedFeatureIds.has(bl.fromFeatureId) && !deletedFeatureIds.has(bl.toFeatureId)) {
          await api.deleteChapterLink({ id: bl.id });
        }
      }
      // 5) 新增连线
      const resolvedLinks: ChapterLink[] = [];
      for (const l of work.links) {
        if (l.id < 0) {
          const fromId = idMap.get(l.fromFeatureId) ?? l.fromFeatureId;
          const toId = idMap.get(l.toFeatureId) ?? l.toFeatureId;
          const res = await api.createChapterLink({
            mapId: map.id, chapter: l.chapter, fromFeatureId: fromId, toFeatureId: toId,
            label: l.label, color: l.color || "#c8452c",
          });
          if (!res.created && (res.link.label !== l.label || (res.link.color || "") !== (l.color || ""))) {
            const upd = await api.updateChapterLink({ id: res.link.id, label: l.label, color: l.color || "#c8452c" });
            resolvedLinks.push(upd.link);
          } else {
            resolvedLinks.push(res.link);
          }
        } else {
          resolvedLinks.push(l);
        }
      }
      // 6) 修改的连线
      for (const l of work.links) {
        if (l.id < 0) continue;
        const bl = base.links.find((x) => x.id === l.id);
        if (!bl) continue;
        if (l.chapter !== bl.chapter || l.label !== bl.label || (l.color || "") !== (bl.color || "")) {
          await api.updateChapterLink({
            id: l.id, chapter: l.chapter, label: l.label, color: l.color || "#c8452c",
          });
        }
      }
      // 7) 人物位置
      for (const pp of work.points) {
        if (pp.deleted) {
          await api.deleteChapterCharacterPosition({ mapId: map.id, chapter: pp.chapter, character: pp.character });
        } else {
          const featureId = pp.featureId !== null ? (idMap.get(pp.featureId) ?? pp.featureId) : null;
          await api.setChapterCharacterPosition({
            mapId: map.id, chapter: pp.chapter, character: pp.character,
            featureId, ...(featureId ? {} : { x: Math.round(pp.x), y: Math.round(pp.y) }),
          });
        }
      }
      const resolved: Working = {
        features: work.features.map((f) => ({ ...f, id: idMap.get(f.id) ?? f.id })),
        links: resolvedLinks.map((l) => ({
          ...l,
          fromFeatureId: idMap.get(l.fromFeatureId) ?? l.fromFeatureId,
          toFeatureId: idMap.get(l.toFeatureId) ?? l.toFeatureId,
        })),
        points: [],
      };
      setBaseline(clone(resolved));
      setWorking(clone(resolved));
      setSelectedId((id) => (id !== null ? (idMap.get(id) ?? id) : id));
      onChanged();
      toast("已保存到数据库，这就是新的基准；之后「还原全部」回到这里");
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : "请重试"}（未保存的改动还在，可再点保存）`);
    } finally {
      setSaving(false);
    }
  };
  const resetAll = () => {
    setWorking(clone(baseline));
    setSelectedId(null);
    setSelectedLinkId(null);
    setEditFeatureId(null);
    setEditLinkId(null);
    setTlEditOpen(false);
    setLinkFromId(null);
    dragPosRef.current.clear();
    toast("已还原到上一次保存的状态");
  };

  /* ---------- 素材弹窗长按拖放 ---------- */
  const dropAt = useCallback((kind: "places" | "figures", key: string, name: string,
    clientX: number, clientY: number): boolean => {
    const mapObj = leafRef.current;
    if (!mapObj) return false;
    const rect = mapObj.getContainer().getBoundingClientRect();
    if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
      toast("拖到地图范围内松手，才会放置");
      return false;
    }
    const latlng = mapObj.containerPointToLatLng(L.point(clientX - rect.left, clientY - rect.top));
    const wx = Math.round(latlng.lng), wy = Math.round(-latlng.lat);
    if (kind === "places") {
      if (stRef.current.mode !== "edit") { toast("观看模式不能拖出，切到编辑模式再长按拖放"); return false; }
      const mat = MATERIAL_MAP.get(key);
      if (!mat) return false;
      let finalName = `新${mat.name}`;
      let n = 2;
      while (stRef.current.working.features.some((f) => f.name === finalName)) finalName = `新${mat.name}${n++}`;
      const tempId = -Date.now();
      setWorking((w) => ({
        ...w,
        features: [...w.features, {
          id: tempId, mapId: map.id, material: key, name: finalName, x: wx, y: wy,
          scale: 1, flip: false, state: "lit" as const, chapter: stateChapter,
          faction: "", note: "", zOrder: 10,
        }],
      }));
      setSelectedId(tempId);
      void api.recordMaterialUse({ bookId, kind: "place", materialKey: key }).then(onChanged).catch(() => {});
      toast(`已放置「${finalName}」到 (${wx}, ${wy})，点「保存」定下来，右键可改名`);
      return true;
    }
    if (stRef.current.mode !== "chapter" || stRef.current.chapter === null) {
      toast("放人物小人要先进入「编辑章节」（时间线右侧编辑按钮），再长按拖放");
      return false;
    }
    if (!FIGURE_KEYS.includes(key as FigureKey)) return false;
    const ch = stRef.current.chapter;
    let near: MapFeature | null = null;
    let best = Infinity;
    for (const f of stRef.current.working.features) {
      if (!SPRITES[f.material] && f.scale < 1.3) continue;
      const d = Math.hypot(f.x - wx, f.y - wy);
      if (d < best) { best = d; near = f; }
    }
    const bound = near && best <= 320 ? near : null;
    setWorking((w) => ({
      ...w,
      points: [...w.points.filter((p) => !(p.character === key && p.chapter === ch)),
        {
          character: key as FigureKey, chapter: ch,
          featureId: bound ? bound.id : null, x: bound ? bound.x : wx, y: bound ? bound.y : wy,
        }],
    }));
    void api.recordMaterialUse({ bookId, kind: "figure", materialKey: key }).then(onChanged).catch(() => {});
    toast(`第 ${ch} 章：${name}已放到${bound ? bound.name : "手动位置"}，点「保存」定下来`);
    return true;
  }, [bookId, map.id, onChanged, stateChapter, toast]);

  const switchMode = (m: MapMode) => {
    onModeChange(m);
    setLinkFromId(null);
    toast(m === "watch"
      ? "已回到观看模式，地点与人物已锁定，只可缩放平移、拉时间线"
      : m === "edit"
        ? "编辑模式：拖动地点标记（连线随两端移动），左键选中、右键编辑；左侧圆球长按拖素材上图；改完点「保存」落库"
        : `编辑章节（第 ${chapter ?? "—"} 章）：拖人物小人、Shift+点两地点连线、Alt+点击删小人/连线；改完点「保存」落库`);
  };

  /* ---------- 时间线播放 ---------- */
  useEffect(() => {
    if (!playing || chapter === null) return;
    if (chapter >= maxChapter) { setPlaying(false); return; }
    const t = setTimeout(() => onChapterChange(chapter + 1), 1000);
    return () => clearTimeout(t);
  }, [playing, chapter, maxChapter, onChapterChange]);

  const heroWhere = heroPoint ? pointXY(heroPoint).name : "";
  const tlNote = heroPoint
    ? `${heroWhere}${heroPoint.note ? ` · ${heroPoint.note}` : ""}`
    : chapter === null ? "小说还没写章节" : "本章人物未定位（点时间线「编辑」放小人）";
  const editFeature = editFeatureId !== null ? featureById(editFeatureId) : null;
  const editLink = editLinkId !== null ? working.links.find((l) => l.id === editLinkId) ?? null : null;
  const editLinkSeq = editLink
    ? visibleLinks.find(({ link }) => link.id === editLink.id)?.seq : undefined;

  return (
    <div ref={boxRef} className="mc-box h-[calc(100dvh-12.5rem)] min-h-[420px] md:h-[100dvh]">
      <div ref={mapElRef} className="mc-map" aria-label={`${map.name}相片地图画布`} />

      {/* 第4层顶部操作浮层：一行排完（窄屏自然换行），无地图切换钮、无青崖一带 */}
      <div className="mc-tools" aria-label="地图功能按钮">
        <div className="mc-row">
          <span className="mc-seg" role="group" aria-label="知识视角">
            <button type="button" className="mc-btn" aria-pressed={!authorView}
              onClick={() => setAuthorView(false)}>主角视角</button>
            <button type="button" className="mc-btn" aria-pressed={authorView}
              onClick={() => setAuthorView(true)}>作者全图</button>
          </span>
          <span className="mc-seg" role="group" aria-label="观看、编辑地点或编辑章节">
            <button type="button" className="mc-btn" aria-pressed={mode === "watch"}
              onClick={() => switchMode("watch")}>观看模式</button>
            <button type="button" className="mc-btn" aria-pressed={editMode}
              onClick={() => switchMode("edit")}>编辑模式</button>
            <button type="button" className="mc-btn" aria-pressed={chapterEdit}
              onClick={() => switchMode("chapter")}>编辑章节</button>
          </span>
          <button type="button" className="mc-chip" onClick={fitAll}>全图</button>
          {([
            ["places", "地点标记层"], ["labels", "地名"], ["routes", "路线层"], ["figures", "人物标记层"],
          ] as const).map(([key, label]) => (
            <button key={key} type="button" className="mc-toggle" aria-pressed={layers[key]}
              aria-label={`${label}开关`}
              onClick={() => setLayers((s) => ({ ...s, [key]: !s[key] }))}>
              <span className="box" aria-hidden />{label}
            </button>
          ))}
          <span className="mc-coord" aria-live="off">{coord || "坐标 —"}</span>
        </div>
        {mode !== "watch" && (
          <div className="mc-row">
            <button type="button" className={`mc-chip save${dirty ? " dirty" : ""}`}
              disabled={!dirty || saving} onClick={() => void saveAll()}>
              {saving ? "保存中…" : dirty ? "保存 ●" : "保存"}
            </button>
            <button type="button" className="mc-chip" disabled={!dirty || saving} onClick={resetAll}>
              还原全部
            </button>
            <span className="mc-hint">
              {editMode
                ? "拖动标记（连线随两端地点移动）后点「保存」定下来，「还原全部」回到上一次保存；左键选中标记或连线，再右键打开编辑窗"
                : "拖人物小人、Shift+点两地点连线后点「保存」定下来，「还原全部」回到上一次保存；左键选中连线，再右键打开编辑窗"}
            </span>
          </div>
        )}
      </div>

      {/* 缩放 +/- */}
      <div className="mc-zoom" aria-label="地图缩放">
        <button type="button" aria-label="放大地图" onClick={() => leafRef.current?.zoomIn()}>＋</button>
        <button type="button" aria-label="缩小地图" onClick={() => leafRef.current?.zoomOut()}>－</button>
      </div>

      {/* 第4层左侧圆球组 */}
      <div className="mc-balls" aria-label="左侧圆球组">
        <button type="button" className="mc-ball" aria-expanded={legendOpen} aria-label="三态图例"
          onClick={() => { setLegendOpen((o) => !o); setMatKind(null); }}>
          <span className="dots" aria-hidden><i style={{ background: "#d95f43" }} /><i style={{ background: "#b9bfae" }} /><i style={{ background: "#6b7263" }} /></span>
          三态
        </button>
        <button type="button" className="mc-ball" aria-expanded={matKind === "places"} aria-label="地点图素材"
          onClick={() => { setLegendOpen(false); setMatKind(matKind === "places" ? null : "places"); }}>
          <span className="b-ic" aria-hidden>山</span>地点图
        </button>
        <button type="button" className="mc-ball" aria-expanded={matKind === "figures"} aria-label="人物图素材"
          onClick={() => { setLegendOpen(false); setMatKind(matKind === "figures" ? null : "figures"); }}>
          <span className="b-ic" aria-hidden>人</span>人物图
        </button>
      </div>
      {legendOpen && (
        <div className="mc-legend" aria-label="三态说明">
          <p><span className="dot lit" /><b>已抵达</b>（去过）：亮色真图真名</p>
          <p><span className="dot rumor" /><b>仅听闻</b>（听闻）：灰蒙点 +【听闻】名</p>
          <p><span className="dot dark" /><b>未听闻</b>（未知）：灰蒙点 + ？？？</p>
          <p className="lg-meta">
            {map.name} · {features.length} 个地点
            {authorView ? " · 作者全图全部真名真图" : ` · 按第 ${stateChapter} 章主角认知显示`}
          </p>
        </div>
      )}

      {/* 第5层素材弹窗 */}
      {matKind && (
        <MaterialPop
          kind={matKind}
          mode={mode}
          usage={usage}
          onClose={() => setMatKind(null)}
          onSwitchMode={switchMode}
          onDrop={(key, name, x, y) => dropAt(matKind, key, name, x, y)}
          onHide={() => setMatKind(null)}
          onShow={() => setMatKind(matKind)}
          toast={toast}
        />
      )}

      {/* 第5层地点编辑窗 */}
      {editFeature && (
        <FeatureEditPop
          key={editFeature.id}
          feature={editFeature}
          chapter={stateChapter}
          authorView={authorView}
          stateChanges={stateChanges}
          onClose={() => setEditFeatureId(null)}
          onApply={(patch) => {
            setWorking((w) => ({
              ...w,
              features: w.features.map((f) => (f.id === editFeature.id ? { ...f, ...patch } : f)),
              links: w.links.map((l) => ({
                ...l,
                fromName: l.fromFeatureId === editFeature.id && patch.name ? patch.name : l.fromName,
                toName: l.toFeatureId === editFeature.id && patch.name ? patch.name : l.toName,
              })),
            }));
            setEditFeatureId(null);
            toast("编辑已应用，点顶部「保存」落库定基准");
          }}
          onDelete={() => {
            setWorking((w) => ({
              ...w,
              features: w.features.filter((f) => f.id !== editFeature.id),
              links: w.links.filter((l) => l.fromFeatureId !== editFeature.id && l.toFeatureId !== editFeature.id),
            }));
            setEditFeatureId(null);
            setSelectedId(null);
            toast(`已删除「${editFeature.name || "未命名地点"}」，点「保存」生效，「还原全部」可撤销`);
          }}
        />
      )}

      {/* 第5层连线编辑窗 */}
      {editLink && (
        <LinkEditPop
          key={editLink.id}
          link={editLink}
          seq={editLinkSeq}
          maxChapter={maxChapter}
          onClose={() => setEditLinkId(null)}
          onApply={(patch) => {
            setWorking((w) => ({
              ...w,
              links: w.links.map((l) => (l.id === editLink.id ? { ...l, ...patch } : l)),
            }));
            setEditLinkId(null);
            toast("连线编辑已应用，点顶部「保存」落库定基准");
          }}
          onDelete={() => {
            setWorking((w) => ({ ...w, links: w.links.filter((l) => l.id !== editLink.id) }));
            setEditLinkId(null);
            setSelectedLinkId(null);
            toast("已删除这条线，点「保存」生效，「还原全部」可撤销");
          }}
        />
      )}

      {/* 第5层时间线编辑窗 */}
      {tlEditOpen && chapter !== null && (
        <TimelineEditPop
          chapter={chapter}
          maxChapter={maxChapter}
          features={features}
          heroPoint={heroPoint}
          links={working.links}
          visibleLinks={visibleLinks}
          onClose={() => setTlEditOpen(false)}
          onSetHero={(featureId) => {
            const f = featureById(featureId);
            if (!f) return;
            setWorking((w) => ({
              ...w,
              points: [...w.points.filter((p) => !(p.character === "hero" && p.chapter === chapter)),
                { character: "hero" as FigureKey, chapter, featureId: f.id, x: f.x, y: f.y }],
            }));
            toast(`第 ${chapter} 章主角位置改为「${f.name}」，点「保存」落库`);
          }}
          onAddLink={(toFeatureId) => {
            const fromId = heroPoint?.featureId ?? null;
            if (!fromId) { toast("先给本章主角定一个所在地点，再连线"); return; }
            setLinkFromId(fromId);
            tryLinkClick(toFeatureId);
          }}
          onDeleteLink={(id) => {
            setWorking((w) => ({ ...w, links: w.links.filter((l) => l.id !== id) }));
            toast("已删除连线，点「保存」生效");
          }}
        />
      )}

      {notice && (
        <div aria-live="polite" className="pointer-events-none absolute bottom-28 left-1/2 z-[1200] max-w-[92%] -translate-x-1/2 rounded-full border border-[rgba(217,179,106,.55)] bg-[rgba(16,20,16,.88)] px-4 py-2 text-center text-sm text-[#f4efdd] shadow-xl">
          {notice}
        </div>
      )}

      {/* 小说地图时间线：底部渐变 + 编辑按钮（不可去掉） */}
      <TimelineBar
        chapter={chapter}
        maxChapter={maxChapter}
        note={tlNote}
        playing={playing}
        editOpen={tlEditOpen}
        onTogglePlay={() => {
          if (chapter === null) return;
          if (!playing && chapter >= maxChapter) onChapterChange(1);
          setPlaying((p) => !p);
        }}
        onChapter={(n) => { setPlaying(false); onChapterChange(n); }}
        onEdit={() => {
          if (mode !== "chapter") switchMode("chapter");
          setTlEditOpen((o) => !o);
        }}
      />
    </div>
  );
}

/* ================= 第5层素材弹窗：长按拖出，弹窗消失、素材跟手、松手定点 ================= */
export interface MatItem { key: string; name: string; meta?: string; img?: string; svgKey?: string }

export function LongPressGrid({ items, allowed, watchHint, onDrop, onHide, onShow, toast }: {
  items: MatItem[];
  allowed: boolean;
  watchHint: string;
  onDrop: (key: string, name: string, clientX: number, clientY: number) => boolean;
  onHide: () => void;
  onShow: () => void;
  toast: (msg: string) => void;
}) {
  const pressRef = useRef<{
    item: MatItem; x: number; y: number; dragging: boolean;
    timer: ReturnType<typeof setTimeout> | null; ghost: HTMLDivElement | null;
  } | null>(null);

  const startDrag = () => {
    const press = pressRef.current;
    if (!press) return;
    if (!allowed) { pressRef.current = null; toast(watchHint); return; }
    press.dragging = true;
    onHide();
    const ghost = document.createElement("div");
    ghost.className = "mc-drag-ghost";
    ghost.innerHTML = (press.item.img
      ? `<img src="${press.item.img}" alt="">`
      : svgString(press.item.svgKey ?? press.item.key, 76))
      + `<span class="ghost-name">${esc(press.item.name)}</span>`;
    document.body.appendChild(ghost);
    press.ghost = ghost;
    ghost.style.left = `${press.x}px`;
    ghost.style.top = `${press.y}px`;
    const blockTouch = (e: TouchEvent) => e.preventDefault();
    const onMove = (e: PointerEvent) => {
      ghost.style.left = `${e.clientX}px`;
      ghost.style.top = `${e.clientY}px`;
    };
    const onUp = (e: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("touchmove", blockTouch);
      ghost.remove();
      const placed = onDrop(press.item.key, press.item.name, e.clientX, e.clientY);
      pressRef.current = null;
      if (!placed) onShow();
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("touchmove", blockTouch, { passive: false });
    window.addEventListener("pointerup", onUp, { once: true });
    window.addEventListener("pointercancel", onUp, { once: true });
  };

  return (
    <div className="mc-mat-grid">
      {items.map((item) => (
        <button key={item.key} type="button" className="mc-mat-item"
          aria-label={`${allowed ? "长按拖动" : "查看"}素材 ${item.name}`}
          onPointerDown={(e) => {
            pressRef.current = {
              item, x: e.clientX, y: e.clientY, dragging: false,
              timer: setTimeout(startDrag, 380), ghost: null,
            };
          }}
          onPointerMove={(e) => {
            const press = pressRef.current;
            if (press && !press.dragging
              && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 12) {
              if (press.timer) clearTimeout(press.timer);
              pressRef.current = null;
            }
          }}
          onPointerUp={() => {
            const press = pressRef.current;
            if (press && !press.dragging) {
              if (press.timer) clearTimeout(press.timer);
              pressRef.current = null;
              toast(allowed ? "长按素材，拖到地图上松手放置" : watchHint);
            }
          }}
          onPointerCancel={() => {
            const press = pressRef.current;
            if (press?.timer) clearTimeout(press.timer);
            if (press && !press.dragging) pressRef.current = null;
          }}>
          {item.img
            ? <img src={item.img} alt={item.name} draggable={false} loading="lazy" />
            : <span dangerouslySetInnerHTML={{ __html: svgString(item.svgKey ?? item.key, 52) }} />}
          <span className="mat-name">{item.name}</span>
          {item.meta ? <span className="mat-meta">{item.meta}</span> : null}
        </button>
      ))}
      {items.length === 0 && (
        <p className="col-span-full py-6 text-center text-sm" style={{ color: "rgba(244,239,221,.65)" }}>
          没有符合的素材，换个关键词试试。
        </p>
      )}
    </div>
  );
}

function MaterialPop({ kind, mode, usage, onClose, onSwitchMode, onDrop, onHide, onShow, toast }: {
  kind: "places" | "figures";
  mode: MapMode;
  usage: UsageRow[];
  onClose: () => void;
  onSwitchMode: (m: MapMode) => void;
  onDrop: (key: string, name: string, x: number, y: number) => boolean;
  onHide: () => void;
  onShow: () => void;
  toast: (msg: string) => void;
}) {
  const [cat, setCat] = useState("全部");
  const [q, setQ] = useState("");
  const isPlaces = kind === "places";
  const allowed = isPlaces ? mode === "edit" : mode === "chapter";
  const items = useMemo<MatItem[]>(() => {
    if (!isPlaces) {
      return [...FIGURE_KEYS]
        .sort((a, b) => usageScore(usage, "figure", b) - usageScore(usage, "figure", a))
        .map((key) => ({
          key, name: CHARACTER_LABEL[key] ?? key,
          meta: key === "hero" ? "主角" : "同伴",
          img: figureUrl(key),
        }));
    }
    // 地点图弹窗只给地点标记素材（透明相片精灵，含落霞专用）；
    // SVG 构图素材（小山丘/高山等）只进沙盒地图，绝不出现在这里。
    const pool = placeMarkerMaterials().sort((a, b) =>
      usageScore(usage, "place", b.key) - usageScore(usage, "place", a.key));
    return pool
      .filter((m) => (cat === "全部" || m.cat === cat)
        && (q.trim() === "" || m.name.includes(q) || m.region.includes(q) || m.desc.includes(q)))
      .map((m) => ({
        key: m.key, name: m.name, meta: `地点图 · ${m.region}`,
        img: spriteUrl(m.key, "small"),
      }));
  }, [isPlaces, usage, cat, q]);
  return (
    <div className="mc-pop" role="dialog" aria-label={isPlaces ? "地点图素材弹窗" : "人物图素材弹窗"}>
      <div className="mc-pop-head">
        <h3>{isPlaces ? "地点图" : "人物图"}</h3>
        <span className={`hint${allowed ? "" : " warn"}`}>
          {allowed
            ? isPlaces ? "长按素材，拖到地图上松手放置（常用与最近用的排前面）"
              : "长按小人，拖到地点旁松手放置（常用与最近用的排前面）"
            : isPlaces ? "观看模式不能拖出，切到编辑模式再长按拖放"
              : "放人物小人要先进入编辑章节，再长按拖放"}
        </span>
        {!allowed && (
          <button type="button" className="mc-chip" onClick={() => onSwitchMode(isPlaces ? "edit" : "chapter")}>
            切到{isPlaces ? "编辑模式" : "编辑章节"}
          </button>
        )}
        <button type="button" className="mc-pop-close" aria-label="关闭素材弹窗" onClick={onClose}>✕</button>
      </div>
      {isPlaces && (
        <div className="mc-mat-tools">
          {["全部", ...Array.from(new Set(placeMarkerMaterials().map((m) => m.cat)))].map((c) => (
            <button key={c} type="button" className="mc-chip" aria-pressed={cat === c}
              onClick={() => setCat(c)}>{c}</button>
          ))}
          <input className="mc-mat-search" aria-label="搜索地点图素材" placeholder="搜素材 / 地域…"
            value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      <LongPressGrid
        items={items}
        allowed={allowed}
        watchHint={isPlaces ? "观看模式不能拖出，切到编辑模式再长按拖放" : "放人物小人要先进入编辑章节，再长按拖放"}
        onDrop={onDrop}
        onHide={onHide}
        onShow={onShow}
        toast={toast}
      />
    </div>
  );
}

/* ================= 第5层地点编辑窗（左键选中 + 右键唤出） ================= */
function FeatureEditPop({ feature: f, chapter, authorView, stateChanges, onClose, onApply, onDelete }: {
  feature: MapFeature;
  chapter: number;
  authorView: boolean;
  stateChanges: StateChange[];
  onClose: () => void;
  onApply: (patch: Partial<MapFeature>) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(f.name);
  const [faction, setFaction] = useState(f.faction);
  const [note, setNote] = useState(f.note);
  const [state, setState] = useState(f.state);
  const [stateChapter, setStateChapter] = useState(f.chapter >= 999 ? "" : String(f.chapter));
  const [scale, setScale] = useState(String(f.scale));
  const [flip, setFlip] = useState(f.flip);
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState("");
  const mat = MATERIAL_MAP.get(f.material);
  const eff = authorView ? "lit" : effStateAt(f, stateChanges, chapter);
  const effLabel = authorView ? "作者视角 · 真名"
    : eff === "lit" ? "已抵达 · 亮色" : eff === "rumor" ? "仅听闻 · 灰蒙点" : "未听闻 · 灰蒙点+问号";
  return (
    <div className="mc-pop edit" role="dialog" aria-label={`编辑地点 ${f.name || "未命名"}`}>
      <div className="mc-pop-head">
        <h3>编辑「{f.name || "未命名地点"}」</h3>
        <button type="button" className="mc-pop-close" aria-label="关闭地点编辑窗" onClick={onClose}>✕</button>
      </div>
      <div className="mc-fields">
        <p className="mc-coord-line">
          {effLabel} · {SPRITES[f.material] ? "地点图" : "区域名"}「{mat?.name ?? f.material}」
          · 坐标 x={Math.round(f.x)}，y={Math.round(f.y)}
        </p>
        <div className="mc-field">
          <label htmlFor="ep-name">名字</label>
          <input id="ep-name" {...FIELDS.updateFeature.patch.name} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="mc-field-row">
          <div className="mc-field">
            <label htmlFor="ep-faction">势力</label>
            <input id="ep-faction" {...FIELDS.updateFeature.patch.faction} value={faction} onChange={(e) => setFaction(e.target.value)} />
          </div>
          <div className="mc-field">
            <label htmlFor="ep-state">三态（达到此状态）</label>
            <select id="ep-state" value={state} onChange={(e) => setState(e.target.value as MapFeature["state"])}>
              <option value="lit">已抵达（去过）</option>
              <option value="rumor">仅听闻（听闻）</option>
              <option value="dark">未听闻（未知）</option>
            </select>
          </div>
        </div>
        <div className="mc-field-row">
          <div className="mc-field">
            <label htmlFor="ep-chapter">达到该状态的章号</label>
            <input id="ep-chapter" {...FIELDS.updateFeature.patch.chapter} value={stateChapter}
              placeholder="999=暂不解锁" onChange={(e) => setStateChapter(e.target.value)} />
          </div>
          <div className="mc-field">
            <label htmlFor="ep-scale">大小（0.2–4）</label>
            <input id="ep-scale" {...FIELDS.updateFeature.patch.scale} value={scale}
              onChange={(e) => setScale(e.target.value)} />
          </div>
        </div>
        <div className="mc-field">
          <label htmlFor="ep-note">备注</label>
          <textarea id="ep-note" {...FIELDS.updateFeature.patch.note} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        <label className="mc-coord-line" style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <input type="checkbox" checked={flip} onChange={(e) => setFlip(e.target.checked)}
            style={{ width: 18, height: 18, minHeight: 18 }} />
          镜像翻转图标
        </label>
        {error && <p role="alert" style={{ color: "#f0b48a", fontSize: 13, margin: 0 }}>{error}</p>}
        <div className="mc-actions">
          <button type="button" className="mc-primary" onClick={() => {
            const ch = stateChapter.trim() === "" ? 999 : Number(stateChapter);
            const sc = Number(scale);
            if (!Number.isInteger(ch) || ch < 1 || ch > 999) { setError("章号请填 1–999 的整数，留空表示暂不解锁"); return; }
            if (!Number.isFinite(sc) || sc < 0.2 || sc > 4) { setError("大小请填 0.2–4"); return; }
            setError("");
            onApply({ name: name.trim(), faction: faction.trim(), note, state, chapter: ch, scale: sc, flip });
          }}>应用编辑</button>
          <button type="button" className="mc-ghost-btn" onClick={onClose}>取消</button>
          {confirmDel ? (
            <>
              <button type="button" className="mc-danger" onClick={onDelete}>确认删除</button>
              <button type="button" className="mc-ghost-btn" onClick={() => setConfirmDel(false)}>不删了</button>
            </>
          ) : (
            <button type="button" className="mc-danger" onClick={() => setConfirmDel(true)}>删除地点</button>
          )}
        </div>
        <p className="mc-coord-line">应用后点顶部「保存」才落库；「还原全部」可撤销未保存的编辑。</p>
      </div>
    </div>
  );
}

/* ================= 第5层连线编辑窗（左键选中 + 右键唤出，可改颜色与数字文字） ================= */
const LINK_COLORS = ["#c8452c", "#d9b36a", "#7fae6d", "#7d9fc4", "#9a8fd4", "#d47fa6", "#5fb3a1", "#e8e8dc"];
function LinkEditPop({ link, seq, maxChapter, onClose, onApply, onDelete }: {
  link: ChapterLink;
  seq?: number;
  maxChapter: number;
  onClose: () => void;
  onApply: (patch: Partial<ChapterLink>) => void;
  onDelete: () => void;
}) {
  const [label, setLabel] = useState(link.label);
  const [color, setColor] = useState(link.color || "#c8452c");
  const [chapterNo, setChapterNo] = useState(String(link.chapter));
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="mc-pop edit" role="dialog" aria-label={`编辑连线 ${link.fromName} 到 ${link.toName}`}>
      <div className="mc-pop-head">
        <h3>连线{seq ? ` ${seq}` : ""}：{link.fromName} → {link.toName}</h3>
        <button type="button" className="mc-pop-close" aria-label="关闭连线编辑窗" onClick={onClose}>✕</button>
      </div>
      <div className="mc-fields">
        <p className="mc-coord-line">线两端绑定地图点，拖动地点线跟着走；线本身不能拖。</p>
        <div className="mc-field-row">
          <div className="mc-field">
            <label htmlFor="re-label">线上的数字 / 文字（留空显示顺序号）</label>
            <input id="re-label" {...FIELDS.updateChapterLink.label} value={label}
              placeholder={seq ? String(seq) : "顺序号"} onChange={(e) => setLabel(e.target.value)} />
          </div>
          <div className="mc-field">
            <label htmlFor="re-chapter">出现章节（1–{maxChapter}）</label>
            <input id="re-chapter" {...FIELDS.updateChapterLink.chapter} value={chapterNo}
              onChange={(e) => setChapterNo(e.target.value)} />
          </div>
        </div>
        <div className="mc-field">
          <label>线颜色</label>
          <div className="mc-swatches">
            {LINK_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`连线颜色 ${c}`} aria-pressed={color === c}
                style={{ background: c, outline: color === c ? "2px solid #fff6dd" : undefined }}
                onClick={() => setColor(c)} />
            ))}
            <input type="color" aria-label="自定义连线颜色" value={color}
              onChange={(e) => setColor(e.target.value)}
              style={{ width: 44, height: 30, padding: 2, borderRadius: 999 }} />
          </div>
        </div>
        {error && <p role="alert" style={{ color: "#f0b48a", fontSize: 13, margin: 0 }}>{error}</p>}
        <div className="mc-actions">
          <button type="button" className="mc-primary" onClick={() => {
            const n = Number(chapterNo);
            if (!Number.isInteger(n) || n < 1 || n > maxChapter) {
              setError(`章节请填 1–${maxChapter} 的整数（与小说章数绑定）`);
              return;
            }
            setError("");
            onApply({ label: label.trim(), color, chapter: n });
          }}>应用编辑</button>
          <button type="button" className="mc-ghost-btn" onClick={onClose}>取消</button>
          {confirmDel ? (
            <>
              <button type="button" className="mc-danger" onClick={onDelete}>确认删除</button>
              <button type="button" className="mc-ghost-btn" onClick={() => setConfirmDel(false)}>不删了</button>
            </>
          ) : (
            <button type="button" className="mc-danger" onClick={() => setConfirmDel(true)}>删除这条线</button>
          )}
        </div>
        <p className="mc-coord-line">应用后点顶部「保存」才落库。</p>
      </div>
    </div>
  );
}

/* ================= 第5层时间线编辑窗 ================= */
function TimelineEditPop({ chapter, maxChapter, features, heroPoint, links, visibleLinks,
  onClose, onSetHero, onAddLink, onDeleteLink }: {
  chapter: number;
  maxChapter: number;
  features: MapFeature[];
  heroPoint: ChapterPoint | null;
  links: ChapterLink[];
  visibleLinks: { link: ChapterLink; seq: number }[];
  onClose: () => void;
  onSetHero: (featureId: number) => void;
  onAddLink: (toFeatureId: number) => void;
  onDeleteLink: (id: number) => void;
}) {
  const named = features.filter((f) => f.name);
  const [heroSel, setHeroSel] = useState(heroPoint?.featureId ?? named[0]?.id ?? 0);
  const [toSel, setToSel] = useState(named[0]?.id ?? 0);
  const chapterLinks = links.filter((l) => l.chapter === chapter);
  return (
    <div className="mc-pop edit" role="dialog" aria-label="小说地图时间线编辑窗"
      style={{ width: "min(460px,calc(100% - 24px))" }}>
      <div className="mc-pop-head">
        <h3>时间线编辑 · 第 {chapter} 章</h3>
        <button type="button" className="mc-pop-close" aria-label="关闭时间线编辑窗" onClick={onClose}>✕</button>
      </div>
      <div className="mc-fields">
        <p className="mc-coord-line">
          共 {maxChapter} 章（与小说章数绑定）。本章主角在
          「{heroPoint ? (features.find((f) => f.id === heroPoint.featureId)?.name ?? heroPoint.featureName) : "未定位"}」。
          改动点顶部「保存」落库。
        </p>
        <div className="mc-field">
          <label htmlFor="tle-place">本章主角所在地点</label>
          <div style={{ display: "flex", gap: 8 }}>
            <select id="tle-place" value={heroSel} onChange={(e) => setHeroSel(Number(e.target.value))}>
              {named.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            <button type="button" className="mc-primary" style={{ flex: "0 0 auto" }}
              onClick={() => onSetHero(heroSel)}>放到这里</button>
          </div>
        </div>
        <div className="mc-field">
          <label htmlFor="tle-to">从主角所在地点连一条线到</label>
          <div style={{ display: "flex", gap: 8 }}>
            <select id="tle-to" value={toSel} onChange={(e) => setToSel(Number(e.target.value))}>
              {named.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
            </select>
            <button type="button" className="mc-ghost-btn" style={{ flex: "0 0 auto" }}
              onClick={() => onAddLink(toSel)}>新增连线</button>
          </div>
        </div>
        <div className="mc-field">
          <label>本章连线（{chapterLinks.length}）</label>
          {chapterLinks.length === 0 ? (
            <p className="mc-coord-line">本章还没有连线。也可以在地图上 Shift+点两个地点连线。</p>
          ) : (
            <div className="mc-tle-list">
              {chapterLinks.map((l) => {
                const seq = visibleLinks.find(({ link }) => link.id === l.id)?.seq;
                return (
                  <div key={l.id} className="mc-tle-row">
                    <span className="tle-tag" style={{ borderColor: l.color || "#c8452c" }}>
                      {l.label.trim() || seq || "·"}
                    </span>
                    <span className="tle-names">{l.fromName} → {l.toName}</span>
                    <span className="tle-ch">第 {l.chapter} 章</span>
                    <button type="button" aria-label={`删除连线 ${l.fromName} 到 ${l.toName}`}
                      onClick={() => onDeleteLink(l.id)}>删除</button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ================= 小说地图时间线条 ================= */
function TimelineBar({ chapter, maxChapter, note, playing, editOpen, onTogglePlay, onChapter, onEdit }: {
  chapter: number | null;
  maxChapter: number;
  note: string;
  playing: boolean;
  editOpen: boolean;
  onTogglePlay: () => void;
  onChapter: (n: number) => void;
  onEdit: () => void;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [tipRatio, setTipRatio] = useState<number | null>(null);
  const ratio = chapter === null || maxChapter <= 1 ? 1 : (chapter - 1) / (maxChapter - 1);
  const shown = dragRatio ?? ratio;
  const at = (clientX: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { ratio: 0, chapter: 1 };
    const r = clampNum((clientX - rect.left) / rect.width, 0, 1);
    return { ratio: r, chapter: Math.round(r * Math.max(0, maxChapter - 1)) + 1 };
  };
  return (
    <div className="mc-timeline" aria-label="小说地图时间线">
      <div className="mc-tl-row">
        <button type="button" className="mc-tl-play" aria-label={playing ? "暂停时间线" : "播放时间线"}
          disabled={chapter === null} onClick={onTogglePlay}>
          {playing
            ? <svg viewBox="0 0 16 16" aria-hidden><rect x="3" y="2" width="3.5" height="12" rx="1" /><rect x="9.5" y="2" width="3.5" height="12" rx="1" /></svg>
            : <svg viewBox="0 0 16 16" aria-hidden><path d="M4 2.5v11l9-5.5z" /></svg>}
        </button>
        <div className="mc-tl-label">
          <span className="mc-tl-chapter">{chapter === null ? "暂无章节" : `第 ${chapter} 章`}</span>
          <span className="mc-tl-note">{note}</span>
        </div>
        <button type="button" className="mc-tl-edit" aria-label="编辑小说地图时间线"
          aria-pressed={editOpen} disabled={chapter === null} onClick={onEdit}>编辑</button>
        <span className="mc-tl-count">{chapter ?? 0} / {maxChapter}</span>
      </div>
      <div ref={trackRef}
        className={`mc-tl-track${dragRatio !== null ? " dragging" : ""}`}
        role="slider" tabIndex={0}
        aria-label={`小说地图时间线，共 ${maxChapter} 章`}
        aria-valuemin={1} aria-valuemax={Math.max(1, maxChapter)}
        aria-valuenow={chapter ?? 1}
        aria-valuetext={chapter === null ? "暂无章节" : `第 ${chapter} 章`}
        style={{
          "--p": `${shown * 100}%`,
          ...(tipRatio !== null ? { "--tip": `${tipRatio * 100}%` } : {}),
        } as React.CSSProperties}
        onPointerDown={(e) => {
          if (chapter === null) return;
          e.preventDefault();
          e.stopPropagation();
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          const a = at(e.clientX);
          setDragRatio(a.ratio);
          onChapter(a.chapter);
        }}
        onPointerMove={(e) => {
          if (chapter === null) return;
          const a = at(e.clientX);
          if (dragRatio !== null) {
            setDragRatio(a.ratio);
            onChapter(a.chapter);
          } else if (e.pointerType === "mouse") {
            setTipRatio(a.ratio);
          }
        }}
        onPointerUp={() => setDragRatio(null)}
        onPointerCancel={() => setDragRatio(null)}
        onPointerLeave={() => setTipRatio(null)}
        onKeyDown={(e) => {
          if (chapter === null) return;
          if (e.key === "ArrowRight" || e.key === "ArrowUp") { e.preventDefault(); onChapter(Math.min(maxChapter, chapter + 1)); }
          else if (e.key === "ArrowLeft" || e.key === "ArrowDown") { e.preventDefault(); onChapter(Math.max(1, chapter - 1)); }
          else if (e.key === "Home") { e.preventDefault(); onChapter(1); }
          else if (e.key === "End") { e.preventDefault(); onChapter(maxChapter); }
        }}>
        <div className="mc-tl-rail" />
        <div className="mc-tl-fill" />
        {maxChapter > 1 && maxChapter <= 120 && Array.from({ length: maxChapter }, (_, i) => (
          <span key={i} className={`mc-tl-node${chapter !== null && i + 1 <= chapter ? " done" : ""}`}
            style={{ left: `${(i / (maxChapter - 1)) * 100}%` }} />
        ))}
        <div className="mc-tl-head" />
        <div className="mc-tl-tip">
          {tipRatio !== null && maxChapter > 1
            ? `第 ${Math.round(tipRatio * (maxChapter - 1)) + 1} 章`
            : chapter === null ? "" : `第 ${chapter} 章`}
        </div>
      </div>
    </div>
  );
}
