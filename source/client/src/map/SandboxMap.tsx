// 沙盒地图（2026-12-22 Leaflet 合并；同日沙盒快照并入）：制图工作台——
// 用 SVG 画地图底 + 摆 SVG 构图素材与地点图素材，导出干净构图辅助 AI
// 生成相片地图。主世界沙盒带底图构图层（原快照九宫格散布 2833 + 锚点 103），
// 可编辑元素在其上增删；素材弹窗分两组（SVG 构图素材 / 地点图素材），
// 元素标归属类型，服务端按注册表校验。五层页面与相片地图同一套；
// 保存定基准、还原全部回上次保存；每张沙盒可改名/删除，删空可新建。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "./mapCanvas.css";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import { MATERIAL_MAP, placeMarkerMaterials, sandboxSvgMaterials } from "./materials";
import { SPRITES, preloadSprites, spriteUrl } from "./sprites";
import {
  CELLS, PLATE_W, PLATE_H,
  renderCleanCells, renderSandboxCompositionCells, renderSandboxCompositionSheet,
} from "./mapRender";
import {
  ll, boundsLL, clampNum, svgString, zoomTier, makeCanvasMap, tagHTML, type ZoomTier,
} from "./leafletKit";
import { LongPressGrid, type MatItem } from "./LeafletPhotoMap";

interface SbElement {
  id: number; sandboxId: number; material: string;
  materialKind: "svg" | "place"; name: string;
  x: number; y: number; scale: number;
}
const BLANK_BOUNDS = { x0: 0, y0: 0, x1: 4000, y1: 3000 };
const WORLD_BOUNDS = { x0: -4000, y0: -3000, x1: 8000, y1: 6000 };
const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function SandboxMap({ bookId }: { bookId: number }) {
  const queryClient = useQueryClient();
  const listQuery = useQuery({
    queryKey: ["sandbox-maps", bookId],
    queryFn: () => api.getSandboxMaps({ bookId }),
  });
  const sandboxes = listQuery.data?.sandboxes ?? [];
  const [sandboxId, setSandboxId] = useState<number | null>(null);
  const currentId = sandboxId ?? sandboxes[0]?.id ?? null;
  const detailQuery = useQuery({
    queryKey: ["sandbox-map", currentId],
    queryFn: () => api.getSandboxMap({ sandboxId: currentId ?? 0 }),
    enabled: currentId !== null,
  });

  const currentSandbox = detailQuery.data?.sandbox
    ?? sandboxes.find((sb) => sb.id === currentId) ?? null;
  const baseKind = currentSandbox?.baseKind ?? "blank";
  const bounds = currentSandbox?.composition.bounds
    ?? (baseKind === "world9" ? WORLD_BOUNDS : BLANK_BOUNDS);
  const compositionCounts = currentSandbox?.composition.counts;

  const [mode, setMode] = useState<"watch" | "edit">("watch");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [matOpen, setMatOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [matTab, setMatTab] = useState<"svg" | "place">("svg");
  const [composing, setComposing] = useState(false);
  const [editId, setEditId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [coord, setCoord] = useState("");
  const [saving, setSaving] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toast = useCallback((msg: string) => {
    setNotice(msg);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 4200);
  }, []);

  const propElements = useMemo<SbElement[]>(
    () => detailQuery.data?.elements ?? [], [detailQuery.data]);
  const [baseline, setBaseline] = useState<SbElement[]>([]);
  const [working, setWorking] = useState<SbElement[]>([]);
  const dirty = JSON.stringify(working) !== JSON.stringify(baseline);
  const propKey = JSON.stringify({ id: currentId, els: propElements });
  const lastPropKey = useRef("");
  useEffect(() => {
    if (propKey === lastPropKey.current) return;
    lastPropKey.current = propKey;
    if (!dirty) {
      setBaseline(clone(propElements));
      setWorking(clone(propElements));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [propKey]);
  // 切换沙盒：丢弃未保存改动（先保存再切的提示在切换钮上）
  const switchSandbox = (id: number) => {
    if (dirty) toast("当前沙盒有未保存改动，已丢弃；下次先点「保存」再切换");
    setSandboxId(id);
    setSelectedId(null);
    setEditId(null);
    lastPropKey.current = "";
    setBaseline([]);
    setWorking([]);
  };

  const createMut = useMutation({
    mutationFn: () => api.createSandboxMap({ bookId, name: newName.trim() }),
    onSuccess: (data) => {
      setNewOpen(false);
      setNewName("");
      queryClient.invalidateQueries({ queryKey: ["sandbox-maps", bookId] });
      switchSandbox(data.sandbox.id);
      toast(`已新建沙盒地图「${data.sandbox.name}」，切到编辑模式从构图素材圆球拖素材进来`);
    },
    onError: (e) => toast(`新建沙盒失败：${e instanceof Error ? e.message : "请重试"}`),
  });

  const renameMut = useMutation({
    mutationFn: () => api.renameSandboxMap({ sandboxId: currentId ?? 0, name: renameName.trim() }),
    onSuccess: (data) => {
      setRenameOpen(false);
      queryClient.invalidateQueries({ queryKey: ["sandbox-maps", bookId] });
      queryClient.invalidateQueries({ queryKey: ["sandbox-map", currentId] });
      toast(`沙盒已改名为「${data.sandbox.name}」`);
    },
    onError: (e) => toast(`改名失败：${e instanceof Error ? e.message : "请重试"}`),
  });

  const deleteMut = useMutation({
    mutationFn: () => api.deleteSandboxMap({ sandboxId: currentId ?? 0 }),
    onSuccess: (data) => {
      setDeleteOpen(false);
      setSandboxId(null);
      setSelectedId(null);
      setEditId(null);
      lastPropKey.current = "";
      setBaseline([]);
      setWorking([]);
      fittedForRef.current = null;
      queryClient.invalidateQueries({ queryKey: ["sandbox-maps", bookId] });
      toast(data.remaining > 0
        ? `已删除沙盒「${data.name}」及其 ${data.deletedElements} 个元素，相片地图不受影响`
        : `已删除沙盒「${data.name}」，现在没有沙盒了，可新建一张空白沙盒`);
    },
    onError: (e) => toast(`删除沙盒失败：${e instanceof Error ? e.message : "请重试"}`),
  });

  /** 刷新构图：底图构图层 + 当前元素渲染成干净构图分格图，逐格存回沙盒。 */
  const refreshComposition = async () => {
    if (currentId === null || composing) return;
    setComposing(true);
    try {
      preloadSprites();
      await new Promise((r) => setTimeout(r, 350));
      const cells = renderSandboxCompositionCells(baseKind, working);
      for (let i = 0; i < cells.length; i++) {
        const image = cells[i];
        if (!image) continue;
        await api.saveSandboxCompositionCell({
          sandboxId: currentId, index: i, total: cells.length, image,
        });
      }
      queryClient.invalidateQueries({ queryKey: ["sandbox-map", currentId] });
      toast(`构图已刷新保存（${cells.length} 张干净构图图，无地名无标记），备份与整书包会带上`);
    } catch (e) {
      toast(`刷新构图失败：${e instanceof Error ? e.message : "请重试"}`);
    } finally {
      setComposing(false);
    }
  };

  /** 导出干净构图整图下载：SVG 底 + 两类元素，无地名无标记，供 AI 生成相片地图。 */
  const exportComposition = async () => {
    if (composing) return;
    setComposing(true);
    try {
      preloadSprites();
      await new Promise((r) => setTimeout(r, 350));
      const url = await renderSandboxCompositionSheet(baseKind, working);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${currentSandbox?.name ?? "沙盒"}-干净构图.jpg`;
      a.click();
      toast("干净构图已导出：拿它辅助 AI 生成相片地图，布局更相关、更稳定");
    } catch (e) {
      toast(`导出构图失败：${e instanceof Error ? e.message : "请重试"}`);
    } finally {
      setComposing(false);
    }
  };

  const saveAll = async () => {
    if (!dirty || saving || currentId === null) return;
    setSaving(true);
    try {
      const res = await api.saveSandboxMap({
        sandboxId: currentId,
        elements: working.map((e) => ({
          material: e.material, materialKind: e.materialKind, name: e.name,
          x: Math.round(e.x), y: Math.round(e.y), scale: e.scale,
        })),
      });
      setBaseline(clone(res.elements));
      setWorking(clone(res.elements));
      setSelectedId(null);
      queryClient.invalidateQueries({ queryKey: ["sandbox-maps", bookId] });
      queryClient.invalidateQueries({ queryKey: ["sandbox-map", currentId] });
      toast("沙盒已保存到数据库，这就是新的基准");
    } catch (e) {
      toast(`保存失败：${e instanceof Error ? e.message : "请重试"}`);
    } finally {
      setSaving(false);
    }
  };
  const resetAll = () => {
    setWorking(clone(baseline));
    setSelectedId(null);
    setEditId(null);
    toast("已还原到上一次保存的状态");
  };

  /* ---------- Leaflet ---------- */
  const mapElRef = useRef<HTMLDivElement>(null);
  const leafRef = useRef<L.Map | null>(null);
  const layerRef = useRef<L.LayerGroup | null>(null);
  const markersRef = useRef(new Map<number, L.Marker>());
  const draggingIdRef = useRef<number | null>(null);
  const fittedForRef = useRef<number | null>(null);
  const stRef = useRef({ mode, selectedId, working, baseKind, bounds });
  stRef.current = { mode, selectedId, working, baseKind, bounds };

  const iconFor = useCallback((el: SbElement): L.DivIcon => {
    const tier: ZoomTier = zoomTier(leafRef.current?.getZoom());
    const selected = stRef.current.selectedId === el.id;
    const cls = "mc-mk" + (selected ? " selected" : "");
    if (tier.form === "dot") {
      const d = Math.round(tier.dot * ((el.scale || 1) >= 1.4 ? 1.3 : 1) * (selected ? 1.35 : 1));
      const dTag = selected || (el.scale || 1) >= 1.4
        ? tagHTML(el.name, tier, selected ? 1 : clampNum((tier.label - 0.15) / 0.6, 0, 1), 0) : "";
      const html = `<div class="${cls}"><div class="pdot lit" style="width:${d}px;height:${d}px"></div>${dTag}</div>`;
      const w = dTag ? 130 : d + 18;
      return L.divIcon({ className: "", html, iconSize: [w, d + (dTag ? 28 : 2)], iconAnchor: [w / 2, d / 2 + 1] });
    }
    const size = Math.round(clampNum(tier.sprite * (el.scale || 1), 20, 250));
    const op = selected ? 1
      : (el.scale || 1) >= 1.4
        ? clampNum((tier.label - 0.15) / 0.6, 0, 1)
        : clampNum((tier.label - 1.25) / 0.65, 0, 1);
    // 按归属显示：place=地点图精灵，svg=构图母版（同 key 靠归属区分）
    const sprite = el.materialKind === "place" ? SPRITES[el.material] : undefined;
    const visual = sprite
      ? `<img src="${spriteUrl(el.material)}" alt="" style="width:${size}px;height:${size}px;object-fit:contain">`
      : svgString(el.material, size);
    const html = `<div class="${cls}">${visual}${tagHTML(el.name, tier, op, 0)}</div>`;
    return L.divIcon({
      className: "", html,
      iconSize: [Math.max(size, 120), size + 32],
      iconAnchor: [Math.max(size, 120) / 2, size - 4],
    });
  }, []);

  const paintSelection = useCallback(() => {
    for (const [id, marker] of markersRef.current) {
      const mk = marker.getElement()?.querySelector(".mc-mk");
      if (mk) mk.classList.toggle("selected", stRef.current.selectedId === id);
    }
  }, []);

  const buildElements = useCallback(() => {
    const layer = layerRef.current;
    if (!layer) return;
    layer.clearLayers();
    markersRef.current.clear();
    if (stRef.current.baseKind === "world9") {
      // 底图构图层：原快照九宫格干净构图（散布/锚点/过渡带），元素在其上编辑
      const cleanCells = renderCleanCells();
      CELLS.forEach((cell, ci) => {
        const url = cleanCells[ci];
        if (!url) return;
        L.imageOverlay(url, boundsLL({
          x0: cell.x, y0: cell.y, x1: cell.x + PLATE_W, y1: cell.y + PLATE_H,
        }), { interactive: false }).addTo(layer);
      });
      L.rectangle(boundsLL(stRef.current.bounds), {
        color: "rgba(217,179,106,.5)", weight: 1, fill: false, interactive: false,
      }).addTo(layer);
    } else {
      L.rectangle(boundsLL(stRef.current.bounds), {
        color: "rgba(217,179,106,.5)", weight: 1, fillColor: "#33402f", fillOpacity: 0.55,
      }).addTo(layer);
    }
    const sorted = [...stRef.current.working].sort((a, b) => a.y - b.y);
    for (const el of sorted) {
      const marker = L.marker(ll(el.x, el.y), {
        icon: iconFor(el),
        draggable: stRef.current.mode === "edit",
        keyboard: false, bubblingMouseEvents: false,
      });
      marker.on("click", () => {
        if (stRef.current.mode === "edit") setSelectedId(el.id);
      });
      marker.on("contextmenu", (e) => {
        e.originalEvent.preventDefault();
        if (stRef.current.mode !== "edit") { toast("观看模式不能编辑，切到编辑模式再右键"); return; }
        if (stRef.current.selectedId !== el.id) {
          setSelectedId(el.id);
          toast(`已选中「${el.name}」，再右键打开编辑窗`);
          return;
        }
        setEditId(el.id);
      });
      marker.on("dragstart", () => {
        // 同相片地图拖动修复：拖动中不重建图标，只切选中样式
        draggingIdRef.current = el.id;
        setSelectedId(el.id);
        stRef.current.selectedId = el.id;
        paintSelection();
      });
      marker.on("dragend", () => {
        draggingIdRef.current = null;
        const latlng = marker.getLatLng();
        const nx = Math.round(latlng.lng), ny = Math.round(-latlng.lat);
        setWorking((w) => w.map((x) => (x.id === el.id ? { ...x, x: nx, y: ny } : x)));
        toast(`「${el.name}」已移到 (${nx}, ${ny})，点「保存」定下来`);
      });
      marker.addTo(layer);
      markersRef.current.set(el.id, marker);
    }
  }, [iconFor, paintSelection, toast]);

  const refreshIcons = useCallback(() => {
    for (const el of stRef.current.working) {
      const marker = markersRef.current.get(el.id);
      if (marker && el.id !== draggingIdRef.current) marker.setIcon(iconFor(el));
    }
  }, [iconFor]);
  const buildRef = useRef(buildElements); buildRef.current = buildElements;
  const refreshRef = useRef(refreshIcons); refreshRef.current = refreshIcons;

  const sandboxReady = !!listQuery.data;
  useEffect(() => {
    const el = mapElRef.current;
    if (!sandboxReady || !el || leafRef.current) return;
    const mapObj = makeCanvasMap(el);
    leafRef.current = mapObj;
    layerRef.current = L.layerGroup().addTo(mapObj);
    mapObj.on("zoomend", () => refreshRef.current());
    mapObj.on("mousemove", (e) => {
      setCoord(`坐标 x=${Math.round(e.latlng.lng)}，y=${Math.round(-e.latlng.lat)}`);
    });
    mapObj.on("click", () => {
      if (stRef.current.mode === "edit") setSelectedId(null);
    });
    mapObj.on("contextmenu", (e) => {
      if (stRef.current.mode === "edit") e.originalEvent.preventDefault();
    });
    const ro = new ResizeObserver(() => mapObj.invalidateSize());
    ro.observe(el);
    buildRef.current();
    requestAnimationFrame(() => {
      mapObj.invalidateSize();
      mapObj.fitBounds(boundsLL(stRef.current.bounds), { padding: [36, 36], animate: false });
      fittedForRef.current = currentId;
      refreshRef.current();
    });
    return () => {
      ro.disconnect();
      mapObj.remove();
      leafRef.current = null;
    };
  }, [sandboxReady, currentId]);

  // 切换沙盒后按新沙盒边界重新取景（主世界九宫格比空白沙盒大得多）
  useEffect(() => {
    const mapObj = leafRef.current;
    if (!mapObj || currentId === null || fittedForRef.current === currentId) return;
    fittedForRef.current = currentId;
    mapObj.fitBounds(boundsLL(bounds), { padding: [36, 36], animate: false });
    refreshRef.current();
  }, [currentId, bounds]);

  useEffect(() => { buildElements(); }, [buildElements, working, mode, baseKind]);
  useEffect(() => { paintSelection(); }, [selectedId, paintSelection]);

  // 沙盒两种素材都能放，但分清类别：SVG 构图素材画地图底，地点图素材摆位置
  // 辅助 AI 生成相片地图；元素落库时标 materialKind 归属。
  const matItems = useMemo<MatItem[]>(() => matTab === "svg"
    ? sandboxSvgMaterials().map((m) => ({
      key: m.key, name: m.name, meta: `SVG构图 · ${m.cat}`,
      svgKey: m.key,
    }))
    : placeMarkerMaterials().map((m) => ({
      key: m.key, name: m.name, meta: `地点图 · ${m.region}`,
      img: spriteUrl(m.key, "small"),
    })), [matTab]);
  const editEl = editId !== null ? working.find((e) => e.id === editId) ?? null : null;
  const currentName = detailQuery.data?.sandbox.name
    ?? sandboxes.find((s) => s.id === currentId)?.name ?? "沙盒地图";

  if (listQuery.isPending) return <p className="p-6 text-[var(--dim)]">正在摊开沙盒…</p>;
  if (listQuery.error) {
    return (
      <div className="p-6">
        <p className="text-[#e07856]">沙盒数据没读出来。</p>
        <button type="button" onClick={() => listQuery.refetch()}
          className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]">重试</button>
      </div>
    );
  }

  if (sandboxes.length === 0) {
    return (
      <div className="p-6">
        <p className="text-[var(--text)]">现在没有沙盒地图。</p>
        <p className="mt-1 text-sm text-[var(--dim)]">
          沙盒是制图工作台：用 SVG 画地图底、摆 SVG 构图素材与地点图素材，
          导出干净构图辅助 AI 生成相片地图。新建一张空白沙盒就能开始。
        </p>
        <div className="mt-4 flex max-w-md gap-2">
          <input aria-label="新沙盒地图名称" {...FIELDS.createSandboxMap.name}
            value={newName} placeholder="沙盒地图名称，比如：落霞秘境沙盒"
            className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && newName.trim()) createMut.mutate(); }} />
          <button type="button" disabled={!newName.trim() || createMut.isPending}
            onClick={() => createMut.mutate()}
            className="rounded-lg bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]">
            {createMut.isPending ? "创建中…" : "新建沙盒地图"}
          </button>
        </div>
        {notice && <p aria-live="polite" className="mt-3 text-sm text-[var(--dim)]">{notice}</p>}
      </div>
    );
  }

  return (
    <div className="mc-box h-[calc(100dvh-12.5rem)] min-h-[420px] md:h-[100dvh]">
      <div ref={mapElRef} className="mc-map" aria-label="沙盒地图画布" />
      <div className="mc-tools" aria-label="沙盒地图功能按钮">
        <div className="mc-row">
          <span className="mc-seg" role="group" aria-label="切换沙盒地图">
            {sandboxes.map((s) => (
              <button key={s.id} type="button" className="mc-btn" aria-pressed={currentId === s.id}
                onClick={() => switchSandbox(s.id)}>{s.name}</button>
            ))}
          </span>
          <span className="mc-seg" role="group" aria-label="沙盒模式">
            <button type="button" className="mc-btn" aria-pressed={mode === "watch"}
              onClick={() => { setMode("watch"); setSelectedId(null); setEditId(null); toast("沙盒观看模式：元素已锁定，防误拖"); }}>
              观看模式
            </button>
            <button type="button" className="mc-btn" aria-pressed={mode === "edit"}
              onClick={() => { setMode("edit"); toast("沙盒编辑模式：SVG 构图素材与地点图素材都能长按拖出放置，左键选中、右键编辑"); }}>
              编辑模式
            </button>
          </span>
          <button type="button" className="mc-chip" onClick={() => setNewOpen(true)}>新建沙盒地图</button>
          <button type="button" className="mc-chip" aria-label="给当前沙盒改名"
            onClick={() => { setRenameName(currentName); setRenameOpen(true); }}>改名</button>
          <button type="button" className="mc-chip" aria-label="删除当前沙盒"
            onClick={() => setDeleteOpen(true)}>删除沙盒</button>
          <button type="button" className="mc-chip" disabled={composing}
            onClick={() => void refreshComposition()}>
            {composing ? "构图中…" : "刷新构图"}
          </button>
          <button type="button" className="mc-chip" disabled={composing}
            onClick={() => void exportComposition()}>导出干净构图</button>
          <span className="mc-coord">{coord || "坐标 —"}</span>
        </div>
        {mode === "edit" && (
          <div className="mc-row">
            <button type="button" className={`mc-chip save${dirty ? " dirty" : ""}`}
              disabled={!dirty || saving} onClick={() => void saveAll()}>
              {saving ? "保存中…" : dirty ? "保存 ●" : "保存"}
            </button>
            <button type="button" className="mc-chip" disabled={!dirty || saving} onClick={resetAll}>
              还原全部
            </button>
            <span className="mc-hint">左侧圆球打开素材窗：SVG 构图素材画地图底、地点图素材摆位置，长按拖到画布放置；左键选中、右键编辑；点「保存」落库</span>
          </div>
        )}
      </div>

      <div className="mc-zoom" aria-label="沙盒缩放">
        <button type="button" aria-label="放大沙盒" onClick={() => leafRef.current?.zoomIn()}>＋</button>
        <button type="button" aria-label="缩小沙盒" onClick={() => leafRef.current?.zoomOut()}>－</button>
      </div>

      <div className="mc-balls" aria-label="沙盒左侧圆球组">
        <button type="button" className="mc-ball" aria-expanded={matOpen} aria-label="沙盒构图素材"
          onClick={() => { setInfoOpen(false); setMatOpen((o) => !o); }}>
          <span className="b-ic" aria-hidden>构</span>构图素材
        </button>
        <button type="button" className="mc-ball" aria-expanded={infoOpen} aria-label="沙盒说明"
          onClick={() => { setMatOpen(false); setInfoOpen((o) => !o); }}>
          <span className="b-ic" aria-hidden>?</span>说明
        </button>
      </div>
      {infoOpen && (
        <div className="mc-legend" aria-label="沙盒说明">
          <p><b>沙盒地图</b>是制图工作台：用 SVG 画地图底、放 SVG 构图素材，
            再把地点图素材摆到构图上面，导出这份合成构图辅助 AI 生成相片地图，
            生成得更符合布局、更精确。</p>
          <p>「刷新构图」把底图+元素存成干净构图图（无地名无标记）；
            「导出干净构图」下载整图拿去生成相片。原沙盒快照已并入这里，
            主世界沙盒的九宫格底图构图层就是它。</p>
          <p className="lg-meta">素材分两组：SVG 构图素材只进沙盒；地点图素材相片地图与沙盒都能用，元素数据标明归属。</p>
        </div>
      )}

      {matOpen && (
        <div className="mc-pop" role="dialog" aria-label="沙盒构图素材弹窗">
          <div className="mc-pop-head">
            <h3>沙盒素材</h3>
            <span className="mc-seg" role="group" aria-label="沙盒素材类别">
              <button type="button" className="mc-btn" aria-pressed={matTab === "svg"}
                onClick={() => setMatTab("svg")}>SVG 构图素材</button>
              <button type="button" className="mc-btn" aria-pressed={matTab === "place"}
                onClick={() => setMatTab("place")}>地点图素材</button>
            </span>
            <span className={`hint${mode === "edit" ? "" : " warn"}`}>
              {mode === "edit"
                ? matTab === "svg" ? "SVG 构图素材画地图底/地貌，长按拖到画布上松手放置"
                  : "地点图素材摆位置辅助生成相片地图，长按拖到构图上松手放置"
                : "观看模式不能拖出，切到编辑模式再长按拖放"}
            </span>
            <button type="button" className="mc-pop-close" aria-label="关闭构图素材弹窗"
              onClick={() => setMatOpen(false)}>✕</button>
          </div>
          <LongPressGrid
            items={matItems}
            allowed={mode === "edit"}
            watchHint="观看模式不能拖出，切到编辑模式再长按拖放"
            onHide={() => setMatOpen(false)}
            onShow={() => setMatOpen(true)}
            toast={toast}
            onDrop={(key, name, clientX, clientY) => {
              const mapObj = leafRef.current;
              if (!mapObj || currentId === null) return false;
              const rect = mapObj.getContainer().getBoundingClientRect();
              if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
                toast("拖到画布范围内松手，才会放置");
                return false;
              }
              const latlng = mapObj.containerPointToLatLng(
                L.point(clientX - rect.left, clientY - rect.top));
              const mat = MATERIAL_MAP.get(key);
              let finalName = mat?.name ?? name;
              let n = 2;
              while (stRef.current.working.some((e) => e.name === finalName)) {
                finalName = `${mat?.name ?? name}${n++}`;
              }
              const tempId = -Date.now();
              setWorking((w) => [...w, {
                id: tempId, sandboxId: currentId, material: key, materialKind: matTab,
                name: finalName,
                x: Math.round(latlng.lng), y: Math.round(-latlng.lat), scale: 1.2,
              }]);
              setSelectedId(tempId);
              toast(`已放置${matTab === "svg" ? " SVG 构图素材" : "地点图素材"}「${finalName}」，点「保存」定下来，右键可打开编辑窗`);
              return true;
            }}
          />
        </div>
      )}

      {newOpen && (
        <div className="mc-pop edit" role="dialog" aria-label="新建沙盒地图"
          style={{ width: "min(420px,calc(100% - 24px))" }}>
          <div className="mc-pop-head">
            <h3>新建沙盒地图</h3>
            <button type="button" className="mc-pop-close" aria-label="关闭新建沙盒"
              onClick={() => setNewOpen(false)}>✕</button>
          </div>
          <div className="mc-fields">
            <div className="mc-field">
              <label htmlFor="sb-new-name">沙盒地图名称</label>
              <input id="sb-new-name" {...FIELDS.createSandboxMap.name} value={newName}
                placeholder="比如：落霞秘境沙盒"
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && newName.trim()) createMut.mutate(); }} />
            </div>
            <div className="mc-actions">
              <button type="button" className="mc-primary"
                disabled={!newName.trim() || createMut.isPending}
                onClick={() => createMut.mutate()}>
                {createMut.isPending ? "创建中…" : "创建"}
              </button>
              <button type="button" className="mc-ghost-btn" onClick={() => setNewOpen(false)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {renameOpen && (
        <div className="mc-pop edit" role="dialog" aria-label="沙盒改名"
          style={{ width: "min(420px,calc(100% - 24px))" }}>
          <div className="mc-pop-head">
            <h3>沙盒改名</h3>
            <button type="button" className="mc-pop-close" aria-label="关闭沙盒改名"
              onClick={() => setRenameOpen(false)}>✕</button>
          </div>
          <div className="mc-fields">
            <div className="mc-field">
              <label htmlFor="sb-rename-name">沙盒地图名称</label>
              <input id="sb-rename-name" {...FIELDS.renameSandboxMap.name} value={renameName}
                onChange={(e) => setRenameName(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && renameName.trim()) renameMut.mutate(); }} />
            </div>
            <div className="mc-actions">
              <button type="button" className="mc-primary"
                disabled={!renameName.trim() || renameMut.isPending}
                onClick={() => renameMut.mutate()}>
                {renameMut.isPending ? "保存中…" : "保存新名字"}
              </button>
              <button type="button" className="mc-ghost-btn" onClick={() => setRenameOpen(false)}>取消</button>
            </div>
          </div>
        </div>
      )}

      {deleteOpen && (
        <div className="mc-pop edit" role="dialog" aria-label="删除沙盒确认"
          style={{ width: "min(440px,calc(100% - 24px))" }}>
          <div className="mc-pop-head">
            <h3>删除沙盒「{currentName}」？</h3>
            <button type="button" className="mc-pop-close" aria-label="取消删除沙盒"
              onClick={() => setDeleteOpen(false)}>✕</button>
          </div>
          <div className="mc-fields">
            <p className="mc-coord-line">
              将删除这张沙盒的 {working.length} 个可编辑元素
              {baseKind === "world9" && compositionCounts
                ? `和九宫格底图构图层（散布 ${compositionCounts.scatter} 条、边界锚点 ${compositionCounts.anchors} 个）`
                : ""}
              ，不可恢复。相片地图与原书其他数据不受影响
              {sandboxes.length <= 1 ? "；删完就没有沙盒了，可以再新建一张空白沙盒" : ""}。
            </p>
            <div className="mc-actions">
              <button type="button" className="mc-danger" disabled={deleteMut.isPending}
                onClick={() => deleteMut.mutate()}>
                {deleteMut.isPending ? "删除中…" : "确认删除沙盒"}
              </button>
              <button type="button" className="mc-ghost-btn" onClick={() => setDeleteOpen(false)}>不删了</button>
            </div>
          </div>
        </div>
      )}

      {editEl && (
        <SandboxEditPop
          key={editEl.id}
          element={editEl}
          onClose={() => setEditId(null)}
          onApply={(patch) => {
            setWorking((w) => w.map((e) => (e.id === editEl.id ? { ...e, ...patch } : e)));
            setEditId(null);
            toast("编辑已应用，点顶部「保存」落库");
          }}
          onDelete={() => {
            setWorking((w) => w.filter((e) => e.id !== editEl.id));
            setEditId(null);
            setSelectedId(null);
            toast(`已删除元素「${editEl.name}」，点「保存」生效，「还原全部」可撤销`);
          }}
        />
      )}

      {notice && (
        <div aria-live="polite" className="pointer-events-none absolute bottom-24 left-1/2 z-[1200] max-w-[92%] -translate-x-1/2 rounded-full border border-[rgba(217,179,106,.55)] bg-[rgba(16,20,16,.88)] px-4 py-2 text-center text-sm text-[#f4efdd] shadow-xl">
          {notice}
        </div>
      )}

      <div className="mc-bottom" aria-label="沙盒状态">
        <span className="sb-name">{currentName}</span>
        <span className="sb-meta">
          {baseKind === "world9" && compositionCounts
            ? `九宫格底图构图层：散布 ${compositionCounts.scatter} 条 · 边界锚点 ${compositionCounts.anchors} 个 · `
            : "空白沙盒 · "}
          可编辑元素 {working.length} 个（SVG {working.filter((e) => e.materialKind === "svg").length}
          {" "}· 地点图 {working.filter((e) => e.materialKind === "place").length}）
          {currentSandbox?.compositionSavedAt
            ? ` · 构图已保存 ${new Date(currentSandbox.compositionSavedAt).toLocaleString("zh-CN")}`
            : " · 构图未刷新保存"}
          {dirty ? " · 有未保存改动" : ""}
        </span>
      </div>
    </div>
  );
}

function SandboxEditPop({ element: el, onClose, onApply, onDelete }: {
  element: SbElement;
  onClose: () => void;
  onApply: (patch: Partial<SbElement>) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(el.name);
  const [scale, setScale] = useState(String(el.scale));
  const [confirmDel, setConfirmDel] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="mc-pop edit" role="dialog" aria-label={`编辑沙盒元素 ${el.name}`}>
      <div className="mc-pop-head">
        <h3>编辑「{el.name}」</h3>
        <button type="button" className="mc-pop-close" aria-label="关闭沙盒元素编辑窗" onClick={onClose}>✕</button>
      </div>
      <div className="mc-fields">
        <p className="mc-coord-line">坐标 x={Math.round(el.x)}，y={Math.round(el.y)} · {el.materialKind === "place" ? "地点图素材" : "SVG 构图素材"} {el.material}</p>
        <div className="mc-field">
          <label htmlFor="sb-ep-name">名字</label>
          <input id="sb-ep-name" {...FIELDS.saveSandboxMap.elements.name} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="mc-field">
          <label htmlFor="sb-ep-scale">大小（0.2–4）</label>
          <input id="sb-ep-scale" {...FIELDS.saveSandboxMap.elements.scale} value={scale}
            onChange={(e) => setScale(e.target.value)} />
        </div>
        {error && <p role="alert" style={{ color: "#f0b48a", fontSize: 13, margin: 0 }}>{error}</p>}
        <div className="mc-actions">
          <button type="button" className="mc-primary" onClick={() => {
            const sc = Number(scale);
            if (!Number.isFinite(sc) || sc < 0.2 || sc > 4) { setError("大小请填 0.2–4"); return; }
            onApply({ name: name.trim() || "未命名", scale: sc });
          }}>应用编辑</button>
          <button type="button" className="mc-ghost-btn" onClick={onClose}>取消</button>
          {confirmDel ? (
            <>
              <button type="button" className="mc-danger" onClick={onDelete}>确认删除</button>
              <button type="button" className="mc-ghost-btn" onClick={() => setConfirmDel(false)}>不删了</button>
            </>
          ) : (
            <button type="button" className="mc-danger" onClick={() => setConfirmDel(true)}>删除元素</button>
          )}
        </div>
        <p className="mc-coord-line">应用后点顶部「保存」才落库。</p>
      </div>
    </div>
  );
}
