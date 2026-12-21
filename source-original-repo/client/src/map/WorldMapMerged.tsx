// 世界地图（2026-12-21 由世界地图试验空间合并进书内，同日按 Wong 反馈重排）：
// 一级菜单「世界地图」下缩进二级菜单（地点图/人物图浮窗、备份、SVG快照、SVG素材、方案/API说明），
// 地图页无中间栏；地图选择/新建地图与观看/编辑/编辑章节/主角视角/作者全图同在顶部工具栏一行。
// 地点图/人物图是浮窗（常用与最近用排前）：编辑模式长按拖地点素材、编辑章节长按拖人物小人，
// 拖动时浮窗消失、素材跟手、松手定点。章节进度条与小说正文章数绑定，像视频帧一样拉动，
// 人物进秘境自动切秘境图、离开切回主世界继续连线；连线带顺序号、可选中编辑。
// 地点编辑主动保存（按保存才生效）；移动地点图标名字跟着走不消失。
// 距离与境界（公里制）在书的设定区；测距工具仍用 distance.ts 的公里表。
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../../server/src/actions";
import { CATEGORIES, MATERIALS, MATERIAL_MAP, paletteFor, type Material } from "./materials";
import {
WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H, METADATA_ANCHOR_COUNT, METADATA_SCATTER_COUNT, CELLS,
effStateAt, hitTest, metadataInRect, renderSnapshotImages,
renderCleanContactSheet, renderSimpleSnapshot, renderLuoxiaSnapshot,
type ChapterLink, type ChapterPoint, type MapFeature, type MetadataEntry, type StateChange, type WorldRect,
} from "./mapRender";
import { SPRITES, FIGURES, PLATE_URLS, figureImage, onSpritesLoaded, plateImage, preloadFigures, preloadPlates, preloadSprites, spriteImage } from "./sprites";
import { SPEEDS, ANCHOR_PAIRS, distanceBetween, formatKm, formatTravel } from "./distance";
import { API_MD, GUIDE_MD } from "./docs";
import snap0 from "./assets/snapshot-cell-0.jpg";
import snap1 from "./assets/snapshot-cell-1.jpg";
import snap2 from "./assets/snapshot-cell-2.jpg";
import snap3 from "./assets/snapshot-cell-3.jpg";
import snap4 from "./assets/snapshot-cell-4.jpg";
import snap5 from "./assets/snapshot-cell-5.jpg";
import snap6 from "./assets/snapshot-cell-6.jpg";
import snap7 from "./assets/snapshot-cell-7.jpg";
import snap8 from "./assets/snapshot-cell-8.jpg";
/** 2026-12-21 从世界地图试验空间迁入的已保存 SVG 快照（九格）；服务端尚无快照时先显示它，
 *  并自动逐格存入本书服务端，之后打开直接加载服务端快照。 */
const MIGRATED_SNAPSHOT = [snap0, snap1, snap2, snap3, snap4, snap5, snap6, snap7, snap8];

const FIELDS = actionFields<typeof Actions>();

export type MapSubPage = "photo" | "backup" | "svgmap" | "svg" | "guide" | "api";
export type MapFloatKind = "places" | "figures";
type MapMode = "watch" | "edit" | "chapter";

interface MapInfo { id: number; bookId: number; name: string; kind: "world" | "secret" | "upper" | "custom"; description: string; featureCount: number }
const CHARACTER_LABEL: Record<string, string> = { hero: "沈临渊", chenzao: "陈枣", jiaojiao: "娇娇" };
const FIGURE_KEYS = ["hero", "chenzao", "jiaojiao"] as const;
type FigureKey = (typeof FIGURE_KEYS)[number];

/** 素材母版的 SVG 预览（素材墙 / 编辑层活元素共用同一份路径数据） */
function SymbolSvg({ mat, color = "", flip = false, className }: {
  mat: Material; color?: string; flip?: boolean; className?: string;
}) {
  const pal = paletteFor(mat, color);
  return (
    <svg viewBox="0 0 100 100" className={className} role="img" aria-label={mat.name}
      style={flip ? { transform: "scaleX(-1)" } : undefined}>
      {mat.paths.map((part, i) => part.stroke ? (
        <path key={i} d={part.d} fill="none" stroke={pal[part.role]} strokeWidth={part.sw ?? 3}
          strokeLinecap="round" strokeLinejoin="round" opacity={part.opacity ?? 1} />
      ) : (
        <path key={i} d={part.d} fill={pal[part.role]} opacity={part.opacity ?? 1} />
      ))}
    </svg>
  );
}

/** 素材缩略图：地点类用 AI 透明精灵小图（128 档），散布/线条类用 SVG 母版 */
function MaterialThumb({ mat, color = "", flip = false, className }: {
  mat: Material; color?: string; flip?: boolean; className?: string;
}) {
  const sprite = SPRITES[mat.key];
  if (sprite) {
    return <img src={sprite.small} alt={mat.name} loading="lazy" draggable={false} className={className}
      style={flip ? { transform: "scaleX(-1)" } : undefined} />;
  }
  return <SymbolSvg mat={mat} color={color} flip={flip} className={className} />;
}

interface UsageRow { kind: "place" | "figure"; materialKey: string; useCount: number; lastUsedAt: string }

/** 浮窗素材排序：常用（次数多）与最近用的排前面，其余保持原顺序。 */
function usageScore(usage: UsageRow[], kind: "place" | "figure", key: string): number {
  const row = usage.find((u) => u.kind === kind && u.materialKey === key);
  if (!row) return 0;
  const ageDays = Math.max(0, (Date.now() - new Date(row.lastUsedAt).getTime()) / 86_400_000);
  return row.useCount * 10 + Math.max(0, 30 - ageDays);
}

interface GhostDrag { kind: MapFloatKind; key: string; name: string; x: number; y: number }

export function WorldMapMerged({ bookId, novelMaxChapter, subPage, onSubPage, floatRequest }: {
  bookId: number;
  /** 小说正文实际写到的最大章号：章节进度条上限与它绑定。 */
  novelMaxChapter: number;
  subPage: MapSubPage;
  onSubPage: (p: MapSubPage) => void;
  floatRequest: { kind: MapFloatKind; nonce: number } | null;
}) {
  const [mode, setMode] = useState<MapMode>("watch");
  const [manualMapId, setManualMapId] = useState<number | null>(null);
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null);
  const [floatKind, setFloatKind] = useState<MapFloatKind | null>(null);
  const [ghost, setGhost] = useState<GhostDrag | null>(null);
  const [newMapOpen, setNewMapOpen] = useState(false);
  const [newMapName, setNewMapName] = useState("");
  const [newMapKind, setNewMapKind] = useState<MapInfo["kind"]>("secret");
  const [topNotice, setTopNotice] = useState("");
  const dropRef = useRef<((kind: MapFloatKind, key: string, clientX: number, clientY: number) => boolean) | null>(null);
  const queryClient = useQueryClient();
  const mapsQuery = useQuery({ queryKey: ["maps", bookId], queryFn: () => api.getMaps({ bookId }) });
  const timelineQuery = useQuery({ queryKey: ["map-timeline", bookId], queryFn: () => api.getMapTimeline({ bookId }) });
  const usageQuery = useQuery({ queryKey: ["material-usage", bookId], queryFn: () => api.getMaterialUsage({ bookId }) });
  const maps: MapInfo[] = mapsQuery.data?.maps ?? timelineQuery.data?.maps ?? [];
  const maxChapter = Math.max(novelMaxChapter, timelineQuery.data?.novelMaxChapter ?? 0);
  const chapter = maxChapter === 0 ? null
    : Math.min(Math.max(selectedChapter ?? maxChapter, 1), maxChapter);
  // 进度条像视频帧：拉到第 N 章，主角截至该章的最新位置在哪张地图，就自动显示哪张
  // （进秘境切秘境图，离开后切回主世界）；手动选地图后暂时以手动为准，拉进度条恢复自动。
  const heroAtChapter = useMemo(() => {
    if (chapter === null) return null;
    const pts = (timelineQuery.data?.points ?? [])
      .filter((pt) => pt.character === "hero" && pt.chapter <= chapter && pt.featureName !== "__deleted__")
      .sort((a, b) => a.chapter - b.chapter || a.id - b.id);
    return pts[pts.length - 1] ?? null;
  }, [timelineQuery.data, chapter]);
  const autoMapId = heroAtChapter?.mapId ?? maps[0]?.id ?? 0;
  const currentMap: MapInfo = maps.find((m) => m.id === (manualMapId ?? autoMapId)) ?? maps[0]
    ?? { id: 0, bookId, name: "主世界", kind: "world", description: "", featureCount: 0 };
  const mapQuery = useQuery({
    queryKey: ["map", currentMap.id],
    queryFn: () => api.getMap({ mapId: currentMap.id }),
    enabled: currentMap.id > 0,
  });
  const features = useMemo<MapFeature[]>(() => mapQuery.data?.features ?? [], [mapQuery.data]);
  const stateChanges = useMemo<StateChange[]>(() => mapQuery.data?.stateChanges ?? [], [mapQuery.data]);
  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["map"] });
    queryClient.invalidateQueries({ queryKey: ["maps"] });
    queryClient.invalidateQueries({ queryKey: ["map-timeline"] });
    queryClient.invalidateQueries({ queryKey: ["material-usage"] });
  }, [queryClient]);
  const snapshotMigratedRef = useRef(0);
  useEffect(() => {
    // 迁入的 SVG 快照九格：打开地图页即自动存入本书服务端（只存一次，之后以服务端快照为准）。
    if (currentMap.kind !== "world" || currentMap.id <= 0) return;
    if (snapshotMigratedRef.current === currentMap.id) return;
    snapshotMigratedRef.current = currentMap.id;
    void (async () => {
      try {
        const snap = await api.getSnapshot({ mapId: currentMap.id });
        if (snap.urls.length > 0) return;
        for (let i = 0; i < MIGRATED_SNAPSHOT.length; i++) {
          const image = await urlToDataUrl(MIGRATED_SNAPSHOT[i] ?? "");
          await api.saveSnapshotCell({ mapId: currentMap.id, index: i, total: MIGRATED_SNAPSHOT.length, image });
        }
        queryClient.invalidateQueries({ queryKey: ["snapshot", currentMap.id] });
      } catch { /* 存不进去时快照页仍显示迁入图，点刷新快照可手动保存 */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentMap.id, currentMap.kind]);
  useEffect(() => {
    if (floatRequest) setFloatKind(floatRequest.kind);
  }, [floatRequest]);
  const createMapMut = useMutation({
    mutationFn: () => api.createMap({ bookId, name: newMapName.trim(), kind: newMapKind, description: "" }),
    onSuccess: (data) => {
      setNewMapOpen(false); setNewMapName("");
      invalidate(); setManualMapId(data.map.id); onSubPage("photo");
      setTopNotice(`已新建地图「${data.map.name}」并切换过去。`);
    },
    onError: (e) => setTopNotice(`新建地图失败：${e instanceof Error ? e.message : "请重试"}`),
  });

  // 浮窗拖放：左键（或手指）长按素材拖动，浮窗立刻消失，素材跟随指针；
  // 在地图上松手即定点。没拖动只是点一下则不关闭浮窗。
  const startFloatDrag = (kind: MapFloatKind, key: string, name: string, e: React.PointerEvent) => {
    const allowed = kind === "places" ? mode === "edit" : mode === "chapter";
    if (!allowed) {
      setTopNotice(kind === "places"
        ? "观看/章节模式不能拿地点图素材：先切到「编辑模式」，再打开地点图长按拖动。"
        : "放人物小人要先进入「编辑章节」，再打开人物图长按拖动。");
      return;
    }
    const startX = e.clientX, startY = e.clientY;
    let dragging = false;
    const onMove = (ev: PointerEvent) => {
      if (!dragging && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 6) {
        dragging = true;
        setFloatKind(null);
      }
      if (dragging) setGhost({ kind, key, name, x: ev.clientX, y: ev.clientY });
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      if (dragging) {
        const dropped = dropRef.current?.(kind, key, ev.clientX, ev.clientY) ?? false;
        if (!dropped) setTopNotice("素材没落在地图上，已取消放置。重新打开浮窗再拖一次。");
        setGhost(null);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const mapSwitcher = (
    <div className="relative flex flex-wrap items-center gap-1.5" aria-label="选择地图与新建地图">
      <label className="sr-only" htmlFor="map-switcher">选择其他世界的地图</label>
      <select
        id="map-switcher"
        aria-label="选择其他世界的地图"
        value={currentMap.id}
        onChange={(e) => { setManualMapId(Number(e.target.value)); onSubPage("photo"); }}
        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm font-semibold text-[var(--text)]"
      >
        {maps.map((m) => (
          <option key={m.id} value={m.id}>
            {m.kind === "world" ? "🌏 " : m.kind === "secret" ? "🌀 " : m.kind === "upper" ? "☁️ " : "🗺️ "}
            {m.name} · {m.featureCount} 地点
          </option>
        ))}
      </select>
      <button type="button" onClick={() => setNewMapOpen((o) => !o)} aria-expanded={newMapOpen}
        className="rounded-lg border border-dashed border-[var(--gold)] px-3 py-1.5 text-sm font-semibold text-[var(--gold)]">
        ＋ 新建地图
      </button>
      {newMapOpen && (
        <div className="absolute left-0 top-full z-50 mt-1.5 flex w-72 flex-col gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-2xl">
          <label className="text-xs text-[var(--dim)]">新地图名字
            <input {...FIELDS.createMap.name} aria-label="新地图名字" value={newMapName}
              onChange={(e) => setNewMapName(e.target.value)}
              placeholder="如：落霞小秘境 / 大界域"
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm text-[var(--text)]" />
          </label>
          <label className="text-xs text-[var(--dim)]">类型
            <select aria-label="新地图类型" value={newMapKind}
              onChange={(e) => setNewMapKind(e.target.value as MapInfo["kind"])}
              className="mt-1 w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm text-[var(--text)]">
              <option value="secret">秘境地图</option>
              <option value="upper">上层世界地图</option>
              <option value="custom">自定义地图</option>
              <option value="world">世界地图</option>
            </select>
          </label>
          <button type="button" disabled={!newMapName.trim() || createMapMut.isPending}
            onClick={() => createMapMut.mutate()}
            className="rounded-lg bg-[var(--accent)] px-3 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
            {createMapMut.isPending ? "创建中…" : "创建并切换过去"}
          </button>
          <p className="text-xs leading-5 text-[var(--dim)]">
            新地图是独立画布：自己的地点、人物位置、连线和快照。主角在某章进入秘境时，把该章位置写到这张图，拉进度条会自动切过来；离开后写回主世界，又自动切回并继续连线。
          </p>
        </div>
      )}
    </div>
  );

  const mobileSubNav = (
    <nav aria-label="世界地图二级菜单" className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 md:hidden">
      <button type="button" className="shrink-0 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm"
        onClick={() => { onSubPage("photo"); setFloatKind("places"); }}>地点图</button>
      <button type="button" className="shrink-0 rounded-full border border-[var(--border)] px-3 py-1.5 text-sm"
        onClick={() => { onSubPage("photo"); setFloatKind("figures"); }}>人物图</button>
      {([
        { key: "backup", label: "备份" },
        { key: "svgmap", label: "SVG快照" },
        { key: "svg", label: "SVG素材" },
        { key: "guide", label: "方案说明" },
        { key: "api", label: "API 说明" },
      ] as { key: MapSubPage; label: string }[]).map((item) => (
        <button key={item.key} type="button" aria-current={subPage === item.key ? "page" : undefined}
          className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${subPage === item.key
            ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
            : "border-[var(--border)] text-[var(--dim)]"}`}
          onClick={() => onSubPage(item.key)}>{item.label}</button>
      ))}
      {subPage !== "photo" && (
        <button type="button" className="shrink-0 rounded-full border border-[var(--gold)] px-3 py-1.5 text-sm text-[var(--gold)]"
          onClick={() => onSubPage("photo")}>回世界地图</button>
      )}
    </nav>
  );

  return (
    <div className="pb-24 text-[var(--text)] md:pb-0">
      {mobileSubNav}
      {topNotice && subPage === "photo" && (
        <p className="border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--gold)]" aria-live="polite">{topNotice}</p>
      )}
      {mapQuery.isPending && subPage === "photo" && <p className="p-6 text-[var(--dim)]">正在摊开地图…</p>}
      {mapQuery.error && subPage === "photo" && (
        <div className="p-6">
          <p className="text-[#e07856]">地图数据没读出来。</p>
          <button type="button" onClick={() => mapQuery.refetch()}
            className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]">重试</button>
        </div>
      )}
      {mapQuery.data && subPage === "photo" && (
        <PhotoMapView
          key={currentMap.id}
          bookId={bookId}
          map={currentMap}
          mapSwitcher={mapSwitcher}
          features={features}
          stateChanges={stateChanges}
          timelinePoints={timelineQuery.data?.points ?? []}
          timelineLinks={timelineQuery.data?.links ?? []}
          timelineFeatures={timelineQuery.data?.features ?? []}
          chapter={chapter}
          maxChapter={maxChapter}
          onChapterChange={(n) => { setSelectedChapter(n); setManualMapId(null); }}
          mode={mode}
          onModeChange={setMode}
          onChanged={invalidate}
          onRegisterDrop={(fn) => { dropRef.current = fn; }}
          onOpenFloat={setFloatKind}
        />
      )}
      {subPage === "backup" && <BackupView bookId={bookId} maps={maps} onRestored={invalidate} />}
      {mapQuery.data && subPage === "svgmap" && (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
            {mapSwitcher}
            <span className="text-sm text-[var(--dim)]">快照按当前选择的地图显示。</span>
          </div>
          <SvgSnapshotView key={currentMap.id} map={currentMap} features={features} />
        </>
      )}
      {subPage === "svg" && <MaterialsView kind="svg" onPlace={() => {}} />}
      {subPage === "guide" && <GuideView />}
      {subPage === "api" && <ApiView />}
      {floatKind && (
        <MaterialFloat
          kind={floatKind}
          mode={mode}
          usage={usageQuery.data?.usage ?? []}
          onClose={() => setFloatKind(null)}
          onDragStart={startFloatDrag}
          onSwitchMode={(m) => { setMode(m); onSubPage("photo"); }}
        />
      )}
      {ghost && (
        <div aria-hidden className="pointer-events-none fixed z-[95] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center"
          style={{ left: ghost.x, top: ghost.y }}>
          {ghost.kind === "places" && MATERIAL_MAP.get(ghost.key) ? (
            <MaterialThumb mat={MATERIAL_MAP.get(ghost.key) as Material} className="h-20 w-20 object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.6)]" />
          ) : (
            <img src={FIGURES[ghost.key]?.url} alt="" draggable={false}
              className="h-24 object-contain drop-shadow-[0_6px_16px_rgba(0,0,0,0.6)]" />
          )}
          <span className="mt-1 rounded bg-[rgba(20,24,20,0.88)] px-2 py-0.5 text-xs font-semibold text-[#f4efe0]">
            {ghost.name} · 松手定点
          </span>
        </div>
      )}
    </div>
  );
}

/** 地点图 / 人物图浮窗：不跳页，素材网格+搜索分类，常用与最近用的排前面。
 *  仅对应模式可拿素材：地点图要编辑模式，人物图要编辑章节；长按拖动后浮窗消失。 */
function MaterialFloat({ kind, mode, usage, onClose, onDragStart, onSwitchMode }: {
  kind: MapFloatKind;
  mode: MapMode;
  usage: UsageRow[];
  onClose: () => void;
  onDragStart: (kind: MapFloatKind, key: string, name: string, e: React.PointerEvent) => void;
  onSwitchMode: (m: MapMode) => void;
}) {
  const [cat, setCat] = useState("全部");
  const [q, setQ] = useState("");
  const isPlaces = kind === "places";
  const allowed = isPlaces ? mode === "edit" : mode === "chapter";
  const placePool = useMemo(() => {
    const pool = MATERIALS.filter((m) => !!SPRITES[m.key]);
    return [...pool].sort((a, b) =>
      usageScore(usage, "place", b.key) - usageScore(usage, "place", a.key));
  }, [usage]);
  const placeList = placePool.filter((m) =>
    (cat === "全部" || m.cat === cat) &&
    (q.trim() === "" || m.name.includes(q) || m.region.includes(q) || m.desc.includes(q)));
  const figureList = [...FIGURE_KEYS].sort((a, b) =>
    usageScore(usage, "figure", b) - usageScore(usage, "figure", a));
  const usageOf = (k: "place" | "figure", key: string) =>
    usage.find((u) => u.kind === k && u.materialKey === key);

  return (
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-[rgba(8,10,12,0.55)] sm:items-center sm:p-6"
      role="dialog" aria-modal="true" aria-label={isPlaces ? "地点图素材浮窗" : "人物图素材浮窗"}
      onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="fade-in flex max-h-[86dvh] w-full max-w-3xl flex-col overflow-hidden rounded-t-2xl border border-[var(--border-2)] bg-[var(--surface)] shadow-2xl sm:rounded-2xl">
        <header className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] px-4 py-3">
          <h2 className="font-serif text-lg font-bold">{isPlaces ? "地点图" : "人物图"}</h2>
          <span className="text-sm text-[var(--dim)]">
            {allowed
              ? isPlaces
                ? "左键长按一个素材拖动：浮窗消失，素材跟手走，在地图上松手就定为新地点（占位名，之后点开改名保存）。"
                : "左键长按小人拖动：浮窗消失，小人跟手走，松手放到地点旁（拖到空地则按坐标放）。"
              : isPlaces
                ? "现在是观看/章节模式，只能看不能拿。切到编辑模式后长按拖动素材上图。"
                : "放人物小人要先进入编辑章节。切过去后长按拖动小人上图。"}
          </span>
          {!allowed && (
            <button type="button" onClick={() => onSwitchMode(isPlaces ? "edit" : "chapter")}
              className="rounded-lg bg-[var(--gold)] px-3 py-1.5 text-sm font-bold text-black">
              切到{isPlaces ? "编辑模式" : "编辑章节"}
            </button>
          )}
          <button type="button" onClick={onClose} aria-label="关闭浮窗"
            className="ml-auto rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">关闭</button>
        </header>
        {isPlaces && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-[var(--border)] px-4 py-2.5">
            {["全部", ...CATEGORIES].map((c) => (
              <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)}
                className={`rounded-full border px-3 py-1 text-sm ${cat === c
                  ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
                  : "border-[var(--border)] text-[var(--dim)]"}`}>{c}</button>
            ))}
            <input aria-label="搜索地点图素材" placeholder="搜素材 / 地域…" value={q}
              onChange={(e) => setQ(e.target.value)}
              className="ml-auto w-44 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm" />
          </div>
        )}
        <div className="overflow-y-auto px-4 py-3">
          <p className="mb-2 text-xs text-[var(--faint)]">常用与最近用的素材排在前面。</p>
          {isPlaces ? (
            <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
              {placeList.map((m) => {
                const u = usageOf("place", m.key);
                return (
                  <button key={m.key} type="button"
                    aria-label={`${allowed ? "长按拖动" : "查看"}地点图素材 ${m.name}`}
                    onPointerDown={(e) => onDragStart("places", m.key, m.name, e)}
                    className={`touch-none select-none rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-2 text-left ${allowed ? "cursor-grab active:cursor-grabbing" : "cursor-not-allowed opacity-80"}`}>
                    <MaterialThumb mat={m} className="aspect-square w-full rounded-lg bg-[#22332a] p-1 object-contain" />
                    <div className="mt-1.5 text-sm font-medium leading-5">{m.name}</div>
                    <div className="text-[11px] leading-4 text-[var(--dim)]">
                      {m.cat} · {m.region}{u ? ` · 用过 ${u.useCount} 次` : ""}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid grid-cols-3 gap-2.5">
              {figureList.map((key) => {
                const u = usageOf("figure", key);
                return (
                  <button key={key} type="button"
                    aria-label={`${allowed ? "长按拖动" : "查看"}人物图 ${CHARACTER_LABEL[key]}`}
                    onPointerDown={(e) => onDragStart("figures", key, CHARACTER_LABEL[key] ?? key, e)}
                    className={`touch-none select-none rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-2 text-left ${allowed ? "cursor-grab active:cursor-grabbing" : "cursor-not-allowed opacity-80"}`}>
                    <img src={FIGURES[key]?.url} alt={CHARACTER_LABEL[key]} draggable={false}
                      className="aspect-square w-full rounded-lg bg-[#22332a] object-contain p-1" />
                    <div className="mt-1.5 text-sm font-medium leading-5">{CHARACTER_LABEL[key]}</div>
                    <div className="text-[11px] leading-4 text-[var(--dim)]">
                      {key === "hero" ? "主角" : "同伴"}{u ? ` · 用过 ${u.useCount} 次` : ""}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
          {isPlaces && placeList.length === 0 && (
            <p className="py-6 text-center text-sm text-[var(--dim)]">没有符合的素材，换个关键词试试。</p>
          )}
        </div>
      </section>
    </div>
  );
}

/* ================= 地图页 ================= */


/* 世界地图（最终相片版）：地形相片 + 地点小相片 + 中文地名。
顶部工具栏一行：地图选择/新建地图 + 观看/编辑/编辑章节 + 主角视角/作者全图。
章节进度条与小说正文章数绑定，像视频帧一样拉动：显示截至该章的人物位置与路线，
人物在秘境等其他地图时由上层自动切图。编辑模式拖地点图标/从地点图浮窗拖素材定点；
编辑章节拖人物小人、Shift+点两地点连带顺序号的线、从人物图浮窗拖小人，地点点不可移动。 */
interface TimelineFeature { id: number; mapId: number; name: string; x: number; y: number}

function PhotoMapView({ bookId, map, mapSwitcher, features, stateChanges, timelinePoints, timelineLinks, timelineFeatures, chapter, maxChapter, onChapterChange, mode, onModeChange, onChanged, onRegisterDrop, onOpenFloat}: {
bookId: number;
map: MapInfo;
mapSwitcher: ReactNode;
features: MapFeature[];
stateChanges: StateChange[];
timelinePoints: ChapterPoint[];
timelineLinks: ChapterLink[];
timelineFeatures: TimelineFeature[];
chapter: number | null;
maxChapter: number;
onChapterChange: (n: number) => void;
mode: MapMode;
onModeChange: (m: MapMode) => void;
onChanged: () => void;
onRegisterDrop: (fn: ((kind: MapFloatKind, key: string, clientX: number, clientY: number) => boolean) | null) => void;
onOpenFloat: (kind: MapFloatKind) => void;
}) {
const isWorld = map.kind === "world";
const editMode = mode === "edit";
const chapterEdit = mode === "chapter";
const canvasRef = useRef<HTMLCanvasElement>(null);
const wrapRef = useRef<HTMLDivElement>(null);
const viewRef = useRef({ scale: 0, ox: 0, oy: 0});
const [authorView, setAuthorView] = useState(false);
const [selectedId, setSelectedId] = useState<number | null>(null);
const [selectedLinkId, setSelectedLinkId] = useState<number | null>(null);
const [notice, setNotice] = useState("");
const [linkFromId, setLinkFromId] = useState<number | null>(null);
const [pendingDeleteFeature, setPendingDeleteFeature] = useState<MapFeature | null>(null);
const [undoDelete, setUndoDelete] = useState<
| { kind: "figure"; character: FigureKey; chapter: number; featureId: number | null; x: number; y: number; label: string }
| { kind: "link"; chapter: number; fromFeatureId: number; toFeatureId: number; label: string; text: string }
| null>(null);
const queryClient = useQueryClient();
// 更新后用服务端返回的完整记录合并本地缓存，不整表刷新重置（防名字/坐标被旧数据冲掉）。
const mergeFeature = (feature: MapFeature) => {
queryClient.setQueryData(["map", map.id], (old: { features: MapFeature[] } | undefined) =>
old ? { ...old, features: old.features.map((f) => (f.id === feature.id ? feature : f)) } : old);
};
const dragRef = useRef<{ type: "pan" | "feature" | "character"; x: number; y: number; startX: number; startY: number; id?: number; hitId?: number; cur?: MapFeature; character?: FigureKey; charX?: number; charY?: number} | null>(null);
const figureHitsRef = useRef<{ character: FigureKey; sx: number; sy: number; r: number}[]>([]);
const pointersRef = useRef(new Map<number, { x: number; y: number}>());
const pinchRef = useRef<{ dist: number; scale: number; ox: number; oy: number; cx: number; cy: number} | null>(null);
const stateChapter = chapter?? 1;
const selected = features.find((f) => f.id === selectedId)?? null;

// 截至当前章：每位人物取最新一条位置（只显示在本图上的），路线取全部已连的线。
const effectivePoints = useMemo<ChapterPoint[]>(() => {
if (chapter === null) return [];
const byChar = new Map<string, ChapterPoint>();
for (const pt of [...timelinePoints].sort((a, b) => a.chapter - b.chapter || a.id - b.id)) {
if (pt.chapter <= chapter) byChar.set(pt.character, pt);
}
return [...byChar.values()].filter((pt) => pt.mapId === map.id && pt.featureName !== "__deleted__");
}, [timelinePoints, chapter, map.id]);
const heroTrail = useMemo(() => {
if (chapter === null) return [];
return timelinePoints
.filter((pt) => pt.character === "hero" && pt.chapter <= chapter && pt.mapId === map.id && pt.featureName !== "__deleted__")
.sort((a, b) => a.chapter - b.chapter || a.id - b.id)
.map((pt) => {
const f = timelineFeatures.find((x) => x.id === pt.featureId);
return { chapter: pt.chapter, x: f?.x?? pt.x, y: f?.y?? pt.y, name: f?.name?? pt.featureName};
});
}, [timelinePoints, timelineFeatures, chapter, map.id]);
// 连线顺序号：全部地图按章节、创建先后排，线上的数字标明行程第几段。
const visibleLinks = useMemo(() => {
if (chapter === null) return [];
return [...timelineLinks]
.sort((a, b) => a.chapter - b.chapter || a.id - b.id)
.map((link, i) => ({ link, seq: i + 1}))
.filter(({ link}) => link.chapter <= chapter && link.mapId === map.id);
}, [timelineLinks, chapter, map.id]);
const selectedLink = visibleLinks.find(({ link}) => link.id === selectedLinkId)?? null;
const heroPoint = effectivePoints.find((pt) => pt.character === "hero")?? null;

const updateMut = useMutation({
mutationFn: (args: { id: number; patch: Record<string, unknown>}) =>
api.updateFeature(args as Parameters<typeof api.updateFeature>[0]),
onSuccess: (data) => { mergeFeature(data.feature); onChanged(); setNotice(`已保存「${data.feature.name || "未命名地点"}」，位置与名字都保留。`);},
onError: (e) => setNotice(`地点保存失败：${e instanceof Error? e.message: "请重试"}`),
});
const moveMut = useMutation({
mutationFn: (args: { id: number; patch: Record<string, unknown>}) =>
api.updateFeature(args as Parameters<typeof api.updateFeature>[0]),
onSuccess: (data) => { mergeFeature(data.feature); onChanged(); },
onError: (e) => setNotice(`地点位置保存失败：${e instanceof Error? e.message: "请重试"}`),
});
const createMut = useMutation({
mutationFn: (args: Record<string, unknown>) =>
api.createFeature(args as Parameters<typeof api.createFeature>[0]),
onSuccess: (data) => {
onChanged();
setSelectedId(data.feature.id);
setNotice(`已定点「${data.feature.name}」（占位名）。点开上方编辑卡片改名字，改完按「保存」生效。`);
},
onError: (e) => setNotice(`地点创建失败：${e instanceof Error? e.message: "请重试"}`),
});
const deleteMut = useMutation({
mutationFn: (id: number) => api.deleteFeature({ id}),
onSuccess: () => { setSelectedId(null); onChanged(); setNotice("地点已删除。");},
onError: (e) => setNotice(`地点删除失败：${e instanceof Error? e.message: "请重试"}`),
});
const setPositionMut = useMutation({
mutationFn: (args: Parameters<typeof api.setChapterCharacterPosition>[0]) =>
api.setChapterCharacterPosition(args),
onSuccess: (data) => {
setNotice(`第 ${data.point.chapter} 章：${CHARACTER_LABEL[data.point.character]?? data.point.character}已放到${data.point.featureName}。`);
onChanged();
},
onError: (e) => setNotice(`人物位置保存失败：${e instanceof Error? e.message: "请重试"}`),
});
const createLinkMut = useMutation({
mutationFn: (args: { fromFeatureId: number; toFeatureId: number}) => api.createChapterLink({
mapId: map.id, chapter: chapter?? 1,...args}),
onSuccess: (data) => {
setLinkFromId(null);
setSelectedLinkId(data.link.id);
setNotice(data.created
? `第 ${data.link.chapter} 章已连线：${data.link.fromName} — ${data.link.toName}（线上有顺序号）。`
: `这条线已经有了：${data.link.fromName} — ${data.link.toName}。`);
onChanged();
},
onError: (e) => setNotice(`连线失败：${e instanceof Error? e.message: "请重试"}`),
});
const updateLinkMut = useMutation({
mutationFn: (args: { id: number; chapter: number; label: string}) => api.updateChapterLink(args),
onSuccess: () => { onChanged(); setNotice("连线信息已保存。");},
onError: (e) => setNotice(`连线保存失败：${e instanceof Error? e.message: "请重试"}`),
});
const deleteLinkMut = useMutation({
mutationFn: (id: number) => api.deleteChapterLink({ id}),
onSuccess: () => { setSelectedLinkId(null); onChanged(); setNotice("连线已删除。");},
onError: (e) => setNotice(`删除连线失败：${e instanceof Error? e.message: "请重试"}`),
});
const deleteFigureMut = useMutation({
mutationFn: (character: FigureKey) => api.deleteChapterCharacterPosition({
mapId: map.id, chapter: chapter ?? 1, character }),
onSuccess: () => { onChanged(); },
onError: (e) => setNotice(`删除小人失败：${e instanceof Error ? e.message : "请重试"}`),
});
const recordUseMut = useMutation({
mutationFn: (args: { kind: "place" | "figure"; materialKey: string}) =>
api.recordMaterialUse({ bookId,...args}),
onSuccess: onChanged,
});

// 浮窗拖放落点：指针松手时由上层调用，坐标换算到世界坐标后定点。
useEffect(() => {
onRegisterDrop((kind, key, clientX, clientY) => {
const wrap = wrapRef.current;
const v = viewRef.current;
if (!wrap || v.scale === 0) return false;
const rect = wrap.getBoundingClientRect();
if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
const wx = (clientX - rect.left - v.ox) / v.scale;
const wy = (clientY - rect.top - v.oy) / v.scale;
if (kind === "places") {
if (mode!== "edit") return false;
const mat = MATERIAL_MAP.get(key);
if (!mat) return false;
createMut.mutate({ mapId: map.id, material: key, name: `新${mat.name}`,
x: Math.round(wx), y: Math.round(wy), state: "lit", chapter: stateChapter, zOrder: 10});
recordUseMut.mutate({ kind: "place", materialKey: key});
return true;
}
if (mode!== "chapter" || chapter === null) return false;
if (!FIGURE_KEYS.includes(key as FigureKey)) return false;
const near = hitTest(features.filter((f) => SPRITES[f.material] || f.scale >= 1.3),
wx, wy, 999, v.scale);
if (near) {
setPositionMut.mutate({ mapId: map.id, chapter, character: key as FigureKey, featureId: near.id});
} else {
setPositionMut.mutate({ mapId: map.id, chapter, character: key as FigureKey,
featureId: null, x: Math.round(wx), y: Math.round(wy)});
}
recordUseMut.mutate({ kind: "figure", materialKey: key});
return true;
});
return () => onRegisterDrop(null);
// eslint-disable-next-line react-hooks/exhaustive-deps
}, [mode, chapter, features, map.id, stateChapter]);

const draw = useCallback(() => {
const canvas = canvasRef.current, wrap = wrapRef.current;
if (!canvas ||!wrap) return;
const w = wrap.clientWidth, h = wrap.clientHeight;
const dpr = Math.min(2, window.devicePixelRatio || 1);
canvas.width = w * dpr; canvas.height = h * dpr;
canvas.style.width = w + "px"; canvas.style.height = h + "px";
const ctx = canvas.getContext("2d");
if (!ctx) return;
const v = viewRef.current;
if (v.scale === 0) {
const bx = isWorld? WORLD_X0: 0, by = isWorld? WORLD_Y0: 0;
const bw = isWorld? WORLD_W: 4000, bh = isWorld? WORLD_H: 3000;
// 初始满幅铺满画布（不留两侧绿边），纵向居中；点「全图」才缩到整图可见。
v.scale = Math.max(w / bw, h / bh);
v.ox = (w - bw * v.scale) / 2 - bx * v.scale;
v.oy = (h - bh * v.scale) / 2 - by * v.scale;
}
ctx.scale(dpr, dpr);
ctx.fillStyle = "#33402f";
ctx.fillRect(0, 0, w, h);
ctx.translate(v.ox, v.oy);
ctx.scale(v.scale, v.scale);
const isLuoxia = !isWorld && (map.name.includes("落霞") || features.some((f) => f.material.startsWith("luoxia-")));
if (isLuoxia) {
// 落霞福地相片版：干净地貌底图（无文字无图标），地点相片与名字后叠。
const plate = plateImage("luoxia");
if (plate) ctx.drawImage(plate, 0, 0, 4000, 3000);
else { ctx.fillStyle = "#7fae6d"; ctx.fillRect(0, 0, 4000, 3000); }
if (authorView) {
// 作者全图才画主角路线：入峡→药坡→妖兽林→剑谱石壁→挪移符逃向地下河。
const byMat = new Map(features.map((f) => [f.material, f]));
const route = ["luoxia-gorge", "luoxia-herb", "luoxia-beastforest", "luoxia-swordwall", "luoxia-river"]
.map((k) => byMat.get(k)).filter((f): f is MapFeature => !!f);
if (route.length > 1) {
ctx.beginPath();
route.forEach((f, i) => (i === 0 ? ctx.moveTo(f.x, f.y) : ctx.lineTo(f.x, f.y)));
ctx.strokeStyle = "rgba(200,69,44,0.85)";
ctx.lineWidth = 3 / v.scale;
ctx.setLineDash([12 / v.scale, 9 / v.scale]);
ctx.stroke();
ctx.setLineDash([]);
route.forEach((f, i) => {
ctx.beginPath(); ctx.arc(f.x, f.y, 12 / v.scale, 0, Math.PI * 2);
ctx.fillStyle = "#8a2e1e"; ctx.fill();
ctx.lineWidth = 1.8 / v.scale; ctx.strokeStyle = "#fff6dd"; ctx.stroke();
ctx.fillStyle = "#fff6dd";
ctx.font = `700 ${12 / v.scale}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
ctx.fillText(String(i + 1), f.x, f.y + 4.5 / v.scale);
});
}
}
} else if (!isWorld) {
const grad = ctx.createLinearGradient(0, 0, 0, 3000);
if (map.kind === "secret") { grad.addColorStop(0, "#33423a"); grad.addColorStop(1, "#1e2822");}
else if (map.kind === "upper") { grad.addColorStop(0, "#b9d2de"); grad.addColorStop(1, "#dfe6d4");}
else { grad.addColorStop(0, "#b3c298"); grad.addColorStop(1, "#8fae7f");}
ctx.fillStyle = grad;
ctx.fillRect(0, 0, 4000, 3000);
ctx.strokeStyle = map.kind === "upper"? "rgba(90,120,110,0.25)": "rgba(220,230,200,0.14)";
ctx.lineWidth = 2 / v.scale;
for (let gx = 0; gx <= 4000; gx += 500) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, 3000); ctx.stroke();}
for (let gy = 0; gy <= 3000; gy += 500) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(4000, gy); ctx.stroke();}
if (features.length === 0) {
ctx.font = `700 ${110}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
ctx.fillStyle = "rgba(244,239,224,0.75)";
ctx.fillText("空白地图：编辑模式打开地点图，拖素材放上来", 2000, 1500);
}
}
const plates: [number, number, string, string, boolean][] = isWorld? [
[-4000, -3000, "nw", "#dfe7ea", true], [0, -3000, "north", "#cfd8cf", true],
[4000, -3000, "ne", "#c3d2d4", true],
[-4000, 0, "west", "#d8c9a3", true], [0, 0, "center", "#b7c49c", false],
[4000, 0, "east", "#8fb8c9", true],
[-4000, 3000, "sw", "#9db98a", true], [0, 3000, "south", "#7f9c66", true],
[4000, 3000, "se", "#7fa8bc", true],
]: [];
for (const [x, y, key, color] of plates) {
const img = plateImage(key);
if (img) ctx.drawImage(img, x, y, 4000, 3000);
else { ctx.fillStyle = color; ctx.fillRect(x, y, 4000, 3000);}
}
// 主角视角与作者视角底图完全一致，只灰地点标记，不罩灰雾。
const dragCur = dragRef.current?.cur;
const effOf = (f: MapFeature) => authorView? "lit" as const: effStateAt(f, stateChanges, stateChapter);
const pointXY = (pt: ChapterPoint) => {
const f = features.find((x) => x.id === pt.featureId);
return f? { x: f.x, y: f.y, name: f.name}: { x: pt.x, y: pt.y, name: pt.featureName};
};
// 主角行程轨迹（截至当前章）：细虚线串起他在本图去过的位置。
if (heroTrail.length > 1) {
ctx.beginPath();
heroTrail.forEach((pt, i) => { if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y);});
ctx.strokeStyle = "rgba(200,69,44,0.45)";
ctx.lineWidth = 2 / v.scale;
ctx.setLineDash([8 / v.scale, 8 / v.scale]);
ctx.stroke();
ctx.setLineDash([]);
}
// 手动连线：截至当前章全部显示，线上有顺序号（第几段行程）。
for (const { link, seq} of visibleLinks) {
const from = features.find((f) => f.id === link.fromFeatureId);
const to = features.find((f) => f.id === link.toFeatureId);
if (!from ||!to) continue;
const isSel = link.id === selectedLinkId;
ctx.beginPath();
ctx.moveTo(from.x, from.y);
ctx.lineTo(to.x, to.y);
ctx.strokeStyle = isSel? "#c9a45c": "rgba(200,69,44,0.92)";
ctx.lineWidth = (isSel? 4.2: 2.8) / v.scale;
ctx.lineCap = "round";
ctx.setLineDash([10 / v.scale, 7 / v.scale]);
ctx.stroke();
ctx.setLineDash([]);
for (const pt of [from, to]) {
ctx.beginPath();
ctx.arc(pt.x, pt.y, 5.5 / v.scale, 0, Math.PI * 2);
ctx.fillStyle = "#c8452c";
ctx.fill();
ctx.lineWidth = 1.8 / v.scale;
ctx.strokeStyle = "rgba(244,239,224,0.95)";
ctx.stroke();
}
const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
const r = 11 / v.scale;
ctx.beginPath();
ctx.arc(mx, my, r, 0, Math.PI * 2);
ctx.fillStyle = isSel? "#c9a45c": "#8a2e1e";
ctx.fill();
ctx.lineWidth = 1.8 / v.scale;
ctx.strokeStyle = "rgba(244,239,224,0.95)";
ctx.stroke();
ctx.font = `700 ${12 / v.scale}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
ctx.fillStyle = "#fff6dd";
ctx.fillText(String(seq), mx, my + 4.5 / v.scale);
if (link.label) {
ctx.font = `700 ${12 / v.scale}px "Noto Serif SC", serif`;
const tw = ctx.measureText(link.label).width;
ctx.fillStyle = "rgba(20,24,20,0.85)";
ctx.fillRect(mx - tw / 2 - 6 / v.scale, my + r + 3 / v.scale, tw + 12 / v.scale, 20 / v.scale);
ctx.fillStyle = "#f4efe0";
ctx.fillText(link.label, mx, my + r + 17 / v.scale);
}
}
if (linkFromId!== null) {
const from = features.find((f) => f.id === linkFromId);
if (from) {
ctx.beginPath();
ctx.arc(from.x, from.y - 18 / v.scale, 24 / v.scale, 0, Math.PI * 2);
ctx.strokeStyle = "#c9a45c";
ctx.lineWidth = 3 / v.scale;
ctx.setLineDash([6 / v.scale, 5 / v.scale]);
ctx.stroke();
ctx.setLineDash([]);
}
}
const labelTier = v.scale < 0.10? 0: v.scale < 0.22? 1: 2;
const visible = features
.map((f0) => (dragCur && dragCur.id === f0.id? dragCur: f0))
.filter((f) => SPRITES[f.material] || f.scale >= 1.3 || f.id === selectedId);
const neighborsOf = (f: MapFeature) => visible.filter((o) =>
o.id!== f.id && Math.hypot(o.x - f.x, o.y - f.y) * v.scale < 54).length;
const labelItems: { f: MapFeature; size: number; prio: number; text: string; region: boolean; force: boolean}[] = [];
for (const f of visible) {
const st = effOf(f);
const nb = neighborsOf(f);
const shrink = nb === 0? 1: nb === 1? 0.85: nb === 2? 0.72: nb === 3? 0.62: 0.55;
const iconPx = Math.max(14, Math.min(100, 25 * f.scale * Math.pow(v.scale / 0.09, 0.55)) * shrink);
const size = iconPx / v.scale;
const region =!SPRITES[f.material];
const isDragged = dragCur?.id === f.id;
if (f.id === selectedId || isDragged) {
ctx.beginPath();
ctx.arc(f.x, f.y - size / 2, size * 0.62, 0, Math.PI * 2);
ctx.strokeStyle = "#c9a45c";
ctx.lineWidth = 2.5 / v.scale;
ctx.stroke();
}
if (!authorView && st!== "lit") {
const r = (st === "rumor"? 15: 17) / v.scale;
const fog = ctx.createRadialGradient(f.x, f.y - r * 0.4, r * 0.1, f.x, f.y - r * 0.4, r * 1.9);
fog.addColorStop(0, "rgba(52,56,54,0.92)");
fog.addColorStop(0.55, "rgba(70,74,72,0.75)");
fog.addColorStop(1, "rgba(70,74,72,0)");
ctx.fillStyle = fog;
ctx.beginPath(); ctx.arc(f.x, f.y - r * 0.4, r * 1.9, 0, Math.PI * 2); ctx.fill();
ctx.beginPath(); ctx.arc(f.x, f.y - r * 0.4, r * 0.42, 0, Math.PI * 2);
ctx.fillStyle = st === "rumor"? "#8b8f88": "#5c605c";
ctx.fill();
ctx.lineWidth = 1.5 / v.scale;
ctx.strokeStyle = "rgba(20,24,20,0.8)";
ctx.stroke();
if (st === "dark") {
ctx.font = `700 ${15 / v.scale}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
ctx.fillStyle = "#e8e4d6";
ctx.fillText("？", f.x, f.y - r * 0.4 + 5.5 / v.scale);
}
} else if (region) {
// 区域名：只写字，不叠图标
} else {
const asDot = f.id!== selectedId &&!isDragged && (
(labelTier === 0 && f.scale < 1.05) || (labelTier === 1 && f.scale < 0.95)
|| (nb >= 3 && f.scale < 1.05));
const img = spriteImage(f.material);
if (asDot) {
ctx.beginPath();
ctx.arc(f.x, f.y - 5 / v.scale, 4.5 / v.scale, 0, Math.PI * 2);
ctx.fillStyle = "#c9a45c";
ctx.fill();
ctx.lineWidth = 1.5 / v.scale;
ctx.strokeStyle = "rgba(20,24,20,0.85)";
ctx.stroke();
} else if (img) {
ctx.drawImage(img, f.x - size / 2, f.y - size, size, size);
}
if (asDot) continue;
}
const showLabel = f.id === selectedId || isDragged
|| (labelTier === 0? f.scale >= 1.25: labelTier === 1? f.scale >= 1.0: true);
// 没名字的地点不画空黑框；选中/拖动中的名字强制显示且不参与避让（移动时名字不消失）。
if (showLabel && (f.name.trim()!== "" || st === "dark")) {
const text = st === "dark" &&!authorView? "？？？"
: st === "rumor" &&!authorView? `${f.name}`
: region? f.name.split("").join(" "): f.name;
labelItems.push({ f, size: region || st!== "lit"? 18 / v.scale: size, text, region,
force: f.id === selectedId || isDragged,
prio: (f.id === selectedId || isDragged? 100: 0) + f.scale * 10 + (st === "lit"? 3: st === "rumor"? 1: 0)});
}
}
labelItems.sort((a, b) => b.prio - a.prio);
const taken: { x0: number; y0: number; x1: number; y1: number}[] = [];
for (const { f, size, text, force} of labelItems) {
const fontPx = Math.min(18.5, Math.max(12, 12.5 + 1.6 * Math.log2(v.scale / 0.035)) + (f.scale >= 1.25? 1.5: 0));
const fs = fontPx / v.scale;
ctx.font = `700 ${fs}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
const tw = ctx.measureText(text).width;
const bw = tw + 16 / v.scale, bh = fs + 11 / v.scale;
const candidates: [number, number][] = [
[f.x, f.y + 5 / v.scale],
[f.x, f.y - size - bh - 5 / v.scale],
[f.x + size / 2 + bw / 2 + 6 / v.scale, f.y - size / 2 - bh / 2],
[f.x - size / 2 - bw / 2 - 6 / v.scale, f.y - size / 2 - bh / 2],
];
let placed: [number, number] | null = null;
for (const [cx, top] of candidates) {
const box = { x0: cx - bw / 2, y0: top, x1: cx + bw / 2, y1: top + bh};
if (force ||!taken.some((t) => box.x0 < t.x1 && box.x1 > t.x0 && box.y0 < t.y1 && box.y1 > t.y0)) {
placed = [cx, top];
taken.push(box);
break;
}
}
if (!placed) continue;
const st = effOf(f);
ctx.fillStyle = st === "lit" || authorView? "rgba(20,24,20,0.8)": "rgba(46,48,46,0.85)";
ctx.fillRect(placed[0] - bw / 2, placed[1], bw, bh);
ctx.fillStyle = st === "dark" &&!authorView? "#b9bcb4": "#f4efe0";
ctx.fillText(text, placed[0], placed[1] + bh - 4 / v.scale);
}
// 人物小人：显示截至当前章的最新位置（进度条像视频帧，角色走到哪就到哪）。
figureHitsRef.current = [];
const ordered = [...effectivePoints].sort((a, b) =>
(a.character === "hero"? 1: 0) - (b.character === "hero"? 1: 0));
const slotAt = new Map<string, number>();
for (const pt of ordered) {
const character = pt.character;
const baseXY = pointXY(pt);
const drag = dragRef.current;
const xy = drag?.type === "character" && drag.character === character
&& drag.charX!== undefined && drag.charY!== undefined
? { x: drag.charX, y: drag.charY, name: "手动位置"}: baseXY;
const key = `${Math.round(baseXY.x)},${Math.round(baseXY.y)}`;
const slot = slotAt.get(key)?? 0;
slotAt.set(key, slot + 1);
const isHero = character === "hero";
const hPx = Math.max(46, Math.min(150, 64 * Math.pow(v.scale / 0.09, 0.42))) * (isHero? 1: 0.66);
const h = hPx / v.scale;
const img = figureImage(character);
const aspect = img && img.naturalHeight > 0? img.naturalWidth / img.naturalHeight: 0.5;
const wFig = h * aspect;
const offsetPx = pt.featureId? (isHero? 40: -40 - slot * 34): 0;
const cx = xy.x + offsetPx / v.scale;
if (FIGURE_KEYS.includes(character as FigureKey)) {
figureHitsRef.current.push({ character: character as FigureKey,
sx: cx * v.scale + v.ox, sy: (xy.y - h / 2) * v.scale + v.oy,
r: Math.max(34, hPx * 0.55)});
}
ctx.beginPath();
ctx.ellipse(cx, xy.y + 3 / v.scale, wFig * 0.42, 6 / v.scale, 0, 0, Math.PI * 2);
ctx.fillStyle = "rgba(0,0,0,0.32)";
ctx.fill();
if (img) ctx.drawImage(img, cx - wFig / 2, xy.y - h, wFig, h);
const label = isHero? `沈临渊 · 第${chapter}章`: (CHARACTER_LABEL[character]?? character);
const fs = (isHero? 13: 11.5) / v.scale;
ctx.font = `700 ${fs}px "Noto Serif SC", serif`;
ctx.textAlign = "center";
const tw = ctx.measureText(label).width;
const bw = tw + 14 / v.scale, bh = fs + 9 / v.scale;
const top = xy.y - h - bh - 4 / v.scale;
ctx.fillStyle = isHero? "rgba(116,36,22,0.92)": "rgba(20,24,20,0.85)";
ctx.fillRect(cx - bw / 2, top, bw, bh);
ctx.strokeStyle = isHero? "rgba(242,217,138,0.95)": "rgba(201,164,92,0.7)";
ctx.lineWidth = 1.4 / v.scale;
ctx.strokeRect(cx - bw / 2, top, bw, bh);
ctx.fillStyle = "#fff6dd";
ctx.fillText(label, cx, top + bh - 3.5 / v.scale);
}
}, [features, authorView, chapter, stateChapter, selectedId, selectedLinkId, effectivePoints, visibleLinks, heroTrail, stateChanges, isWorld, map.kind, map.name, linkFromId]);
useEffect(() => {
preloadSprites(); preloadPlates(); preloadFigures();
draw();
const off = onSpritesLoaded(draw);
window.addEventListener("resize", draw);
return () => { off(); window.removeEventListener("resize", draw);};
}, [draw]);
useEffect(() => {
const wrap = wrapRef.current;
if (!wrap) return;
const onWheel = (e: WheelEvent) => {
e.preventDefault();
const rect = wrap.getBoundingClientRect();
const v = viewRef.current;
if (v.scale === 0) return;
const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
const dy = e.deltaY * (e.deltaMode === 1? 33: 1);
const next = Math.max(0.02, Math.min(2.4, v.scale * Math.exp(-dy * 0.0016)));
const k = next / v.scale;
v.ox = sx - (sx - v.ox) * k; v.oy = sy - (sy - v.oy) * k; v.scale = next;
draw();
};
wrap.addEventListener("wheel", onWheel, { passive: false});
return () => wrap.removeEventListener("wheel", onWheel);
}, [draw]);

const toWorld = (e: React.PointerEvent) => {
const rect = wrapRef.current?.getBoundingClientRect();
const v = viewRef.current;
if (!rect) return { x: 0, y: 0};
return { x: (e.clientX - rect.left - v.ox) / v.scale, y: (e.clientY - rect.top - v.oy) / v.scale};
};
const pickLink = (wx: number, wy: number): number | null => {
const v = viewRef.current;
const tol = 14 / v.scale;
let best: { id: number; d: number} | null = null;
for (const { link} of visibleLinks) {
const a = features.find((f) => f.id === link.fromFeatureId);
const b = features.find((f) => f.id === link.toFeatureId);
if (!a ||!b) continue;
const dx = b.x - a.x, dy = b.y - a.y;
const len2 = dx * dx + dy * dy || 1;
const t = Math.max(0, Math.min(1, ((wx - a.x) * dx + (wy - a.y) * dy) / len2));
const d = Math.hypot(wx - (a.x + t * dx), wy - (a.y + t * dy));
if (d <= tol && (!best || d < best.d)) best = { id: link.id, d};
}
return best?.id?? null;
};
const tryLinkClick = (featureId: number) => {
if (linkFromId === null) {
setLinkFromId(featureId);
setNotice(`连线起点已选「${features.find((f) => f.id === featureId)?.name?? ""}」，再点第二个地点（或按住 Shift 点）。`);
} else if (linkFromId === featureId) {
setNotice("连线两端不能是同一个地点，请点另一个地点。");
} else {
createLinkMut.mutate({ fromFeatureId: linkFromId, toFeatureId: featureId});
}
};
const switchMode = (m: MapMode) => {
dragRef.current = null;
setLinkFromId(null);
onModeChange(m);
setNotice(m === "watch"
? "已回到观看模式，地点图标与人物已锁定，只可缩放平移、拉章节进度条。"
: m === "edit"
? "编辑模式：拖动地点图标移动（名字跟着走、不丢失），或打开地点图浮窗长按拖素材上图；改名后按「保存」生效，位置不变。Alt+点击地点可删除。"
: `编辑章节（第 ${chapter?? "—"} 章）：拖人物小人、从人物图浮窗拖小人、Shift+点两个地点连线；Alt+点击小人删除小人、Alt+点击连线删除连线；地点点不可移动。`);
};

return (
<div className="flex flex-col">
<div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
{mapSwitcher}
<div className="flex gap-1" role="group" aria-label="观看、编辑地点或编辑章节">
<button type="button" aria-pressed={mode === "watch"} onClick={() => switchMode("watch")}
className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${mode === "watch"? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]": "border-[var(--border)]"}`}>👁 观看模式</button>
<button type="button" aria-pressed={editMode} onClick={() => switchMode("edit")}
className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${editMode? "border-[var(--gold)] bg-[var(--gold)] text-black": "border-[var(--gold)] text-[var(--gold)]"}`}>✎ 编辑模式</button>
<button type="button" aria-pressed={chapterEdit} onClick={() => switchMode("chapter")}
className={`rounded-lg border px-3 py-1.5 text-sm font-semibold ${chapterEdit? "border-[var(--gold)] bg-[var(--gold)] text-black": "border-[var(--gold)] text-[var(--gold)]"}`}>✎ 编辑章节</button>
</div>
<div className="flex gap-1" role="group" aria-label="知识视角">
<button type="button" aria-pressed={!authorView} onClick={() => setAuthorView(false)}
className={`rounded-lg border px-3 py-1.5 text-sm ${!authorView? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]": "border-[var(--border)]"}`}>主角视角</button>
<button type="button" aria-pressed={authorView} onClick={() => setAuthorView(true)}
className={`rounded-lg border px-3 py-1.5 text-sm ${authorView? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]": "border-[var(--border)]"}`}>作者全图</button>
</div>
{editMode && (
<button type="button" onClick={() => onOpenFloat("places")}
className="rounded-lg border border-[var(--gold)] px-3 py-1.5 text-sm font-semibold text-[var(--gold)]">
地点图浮窗（拖素材上图）
</button>
)}
{chapterEdit && (
<button type="button" onClick={() => onOpenFloat("figures")}
className="rounded-lg border border-[var(--gold)] px-3 py-1.5 text-sm font-semibold text-[var(--gold)]">
人物图浮窗（拖小人上图）
</button>
)}
<span className="w-full text-sm text-[var(--dim)]">
<span className="font-serif font-bold text-[var(--text)]">{map.name} · 相片版</span>
{" "}
{linkFromId!== null
? `连线中：已选「${features.find((f) => f.id === linkFromId)?.name?? ""}」，再点第二个地点成线。`
: mode === "watch"
? "观看模式：像快照一样只可缩放平移，地点图标已锁定；拉下面进度条看行程，轻点地点/连线看详情。"
: editMode
? "编辑模式：可拖动地点图标（名字跟着走不丢失，松手保存坐标）；地点图浮窗长按拖素材，松手定点；改名改备注后按「保存」才生效且位置不变；Alt+点击地点删除。"
: `编辑章节第 ${chapter?? "—"} 章：拖人物小人改位置，人物图浮窗拖小人到地点旁；Shift+点两个地点连线（线上有顺序号）；Alt+点击小人删除小人、Alt+点击连线删除连线；地点点不可移动。`}
</span>
</div>
{/* 详情/编辑卡片在画布上方、工具栏正下方（Wong 要求）：点地点不用再往下找编辑区。
卡片限高可滚动，画布同时收矮，关闭后恢复满高。 */}
{(selectedLink || selected) && (
<div className="max-h-[44dvh] overflow-y-auto border-b-2 border-[var(--gold)]">
{selectedLink && (
<LinkPanel
key={selectedLink.link.id}
seq={selectedLink.seq}
link={selectedLink.link}
maxChapter={maxChapter}
editable={chapterEdit}
saving={updateLinkMut.isPending}
onSave={(chapterNo, label) => updateLinkMut.mutate({ id: selectedLink.link.id, chapter: chapterNo, label})}
onDelete={() => deleteLinkMut.mutate(selectedLink.link.id)}
onClose={() => setSelectedLinkId(null)}
/>
)}
{selected &&!selectedLink && (
<FeaturePanel
key={selected.id}
feature={selected}
chapter={stateChapter}
editable={editMode}
chapterEdit={chapterEdit}
authorView={authorView}
stateChanges={stateChanges}
qingya={isWorld? features.find((f) => f.name === "青崖镇")?? null: null}
saving={updateMut.isPending}
linkFrom={linkFromId === selected.id}
onStartLink={() => { setLinkFromId(selected.id); setNotice(`连线起点已选「${selected.name}」，再点第二个地点成线。`);}}
onSave={(patch) => updateMut.mutate({ id: selected.id, patch})}
onDelete={() => deleteMut.mutate(selected.id)}
onClose={() => setSelectedId(null)}
/>
)}
</div>
)}
<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2">
<span className="whitespace-nowrap font-serif text-sm font-semibold">
{chapter === null? "小说还没写章节": `第 ${chapter} 章`}
</span>
{maxChapter > 0? (
<>
<span className="text-xs text-[var(--dim)]">第 1 章</span>
<input type="range" min={1} max={maxChapter} step={1}
value={chapter?? 1} disabled={maxChapter < 2}
aria-label={`章节进度条，与小说章数绑定，共 ${maxChapter} 章`}
onChange={(e) => { onChapterChange(Number(e.target.value)); setLinkFromId(null);}}
className="min-w-32 flex-1 accent-[#c8452c]" />
<span className="text-xs text-[var(--dim)]">第 {maxChapter} 章（小说写到哪，进度条到哪）</span>
</>
): (
<span className="text-xs text-[var(--dim)]">写出第 1 章后，这里会出现与小说章数绑定的进度条。</span>
)}
<span className="basis-full text-xs text-[var(--dim)] sm:basis-auto">
{(() => {
const where = heroPoint
? `沈临渊在${features.find((f) => f.id === heroPoint.featureId)?.name?? heroPoint.featureName} · `
: chapter === null? "": "本章人物未定位（编辑章节里放小人）· ";
return authorView? `${where}作者全图：全部真名真图标`
: `${where}去过亮色真名 · 听闻灰蒙点+名 · 未知灰蒙点+？？？`;
})()}
</span>
</div>
{notice && (
<div className="flex flex-wrap items-center gap-2 px-3 py-2" aria-live="polite">
<p className="text-sm text-[var(--gold)]">{notice}</p>
{undoDelete && (
<button type="button" className="rounded-lg border border-[var(--gold)] px-3 py-1 text-sm font-semibold text-[var(--gold)]"
onClick={() => {
if (undoDelete.kind === "figure") {
setPositionMut.mutate({ mapId: map.id, chapter: undoDelete.chapter,
character: undoDelete.character, featureId: undoDelete.featureId,
...(undoDelete.featureId ? {} : { x: undoDelete.x, y: undoDelete.y }) });
setNotice(`已恢复小人「${undoDelete.label}」。`);
} else {
createLinkMut.mutate({ fromFeatureId: undoDelete.fromFeatureId, toFeatureId: undoDelete.toFeatureId });
setNotice(`已恢复连线「${undoDelete.text}」。`);
}
setUndoDelete(null);
}}>撤销删除</button>
)}
{pendingDeleteFeature && (
<>
<button type="button" className="rounded-lg bg-[#8a2e1e] px-3 py-1 text-sm font-semibold"
onClick={() => { deleteMut.mutate(pendingDeleteFeature.id); setPendingDeleteFeature(null); }}>
确认删除「{pendingDeleteFeature.name || "未命名地点"}」</button>
<button type="button" className="rounded-lg border border-[var(--border)] px-3 py-1 text-sm"
onClick={() => { setPendingDeleteFeature(null); setNotice("已取消删除。"); }}>取消</button>
</>
)}
</div>
)}
<div ref={wrapRef}
className={`relative touch-none select-none overflow-hidden bg-[#33402f] ${(selectedLink || selected) ? "h-[calc(100dvh-560px)] min-h-[300px]" : "h-[calc(100dvh-260px)] min-h-[480px]"} ${mode!== "watch"? "shadow-[inset_0_0_0_3px_var(--gold)]": ""}`}
onPointerDown={(e) => {
(e.target as HTMLElement).setPointerCapture(e.pointerId);
const rect = wrapRef.current?.getBoundingClientRect();
if (rect) pointersRef.current.set(e.pointerId, { x: e.clientX - rect.left, y: e.clientY - rect.top});
if (pointersRef.current.size === 2) {
const pts = [...pointersRef.current.values()];
const a = pts[0]!, b = pts[1]!;
pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: viewRef.current.scale,
ox: viewRef.current.ox, oy: viewRef.current.oy, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2};
dragRef.current = null;
draw();
return;
}
const w = toWorld(e);
const hit = hitTest(features.filter((f) => SPRITES[f.material] || f.scale >= 1.3), w.x, w.y, authorView? 999: stateChapter, viewRef.current.scale);
// Alt+点击快捷删除：编辑章节删小人/连线（可撤销），编辑模式删地点（先确认，防误删）。
if (e.altKey && mode !== "watch") {
dragRef.current = null;
if (chapterEdit && chapter !== null && rect) {
const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
const fig = [...figureHitsRef.current].reverse()
.find((f) => Math.hypot(f.sx - sx, f.sy - sy) <= f.r);
if (fig) {
const pt = effectivePoints.find((pt2) => pt2.character === fig.character);
if (pt) {
setUndoDelete({ kind: "figure", character: fig.character, chapter,
featureId: pt.featureId, x: pt.x, y: pt.y,
label: CHARACTER_LABEL[fig.character] ?? fig.character });
deleteFigureMut.mutate(fig.character);
setNotice(`已删除小人「${CHARACTER_LABEL[fig.character] ?? fig.character}」（第 ${chapter} 章起不再显示），可撤销。`);
return;
}
}
const linkId = pickLink(w.x, w.y);
if (linkId !== null) {
const found = visibleLinks.find(({ link }) => link.id === linkId);
if (found) {
setUndoDelete({ kind: "link", chapter: found.link.chapter,
fromFeatureId: found.link.fromFeatureId, toFeatureId: found.link.toFeatureId,
label: found.link.label, text: `${found.link.fromName} — ${found.link.toName}` });
setSelectedLinkId(null);
deleteLinkMut.mutate(linkId);
setNotice(`已删除第 ${found.seq} 条连线「${found.link.fromName} — ${found.link.toName}」，可撤销。`);
return;
}
}
setNotice("Alt+点击没点中小人或连线：对准小人或线身再点。");
return;
}
if (editMode && hit) {
setSelectedId(hit.id);
setPendingDeleteFeature(hit);
setNotice(`准备删除地点「${hit.name || "未命名地点"}」，请在上方确认。`);
return;
}
setNotice("Alt+点击没点中地点：对准地点图标再点。");
return;
}
// 编辑章节：按住 Shift 点地点直接连线（先点一个，再点另一个）。
if (chapterEdit && chapter!== null && e.shiftKey && hit) {
setSelectedId(hit.id);
tryLinkClick(hit.id);
dragRef.current = null;
return;
}
// 编辑章节：拖人物小人优先；地点点不可移动（只选中）。
if (chapterEdit && chapter!== null && rect) {
const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
const fig = [...figureHitsRef.current].reverse()
.find((f) => Math.hypot(f.sx - sx, f.sy - sy) <= f.r);
if (fig) {
const pt = effectivePoints.find((p) => p.character === fig.character);
if (pt) {
const f = features.find((x) => x.id === pt.featureId);
dragRef.current = { type: "character", x: e.clientX, y: e.clientY,
startX: e.clientX, startY: e.clientY, character: fig.character,
charX: f?.x?? pt.x, charY: f?.y?? pt.y};
return;
}
}
}
if (editMode && hit) {
setSelectedId(hit.id);
setSelectedLinkId(null);
dragRef.current = { type: "feature", x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, id: hit.id, cur: hit};
} else {
dragRef.current = { type: "pan", x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, hitId: hit?.id};
}
}}
onPointerMove={(e) => {
const rect = wrapRef.current?.getBoundingClientRect();
if (rect && pointersRef.current.has(e.pointerId)) {
pointersRef.current.set(e.pointerId, { x: e.clientX - rect.left, y: e.clientY - rect.top});
}
if (pinchRef.current && pointersRef.current.size === 2) {
const pts = [...pointersRef.current.values()];
const a = pts[0]!, b = pts[1]!;
const p0 = pinchRef.current;
const dist = Math.hypot(a.x - b.x, a.y - b.y);
const next = Math.max(0.02, Math.min(2.4, p0.scale * (dist / p0.dist)));
const k = next / p0.scale;
viewRef.current = { scale: next,
ox: p0.cx - (p0.cx - p0.ox) * k + ((a.x + b.x) / 2 - p0.cx),
oy: p0.cy - (p0.cy - p0.oy) * k + ((a.y + b.y) / 2 - p0.cy)};
draw();
return;
}
const drag = dragRef.current;
if (!drag) return;
const v = viewRef.current;
if (drag.type === "pan") {
v.ox += e.clientX - drag.x; v.oy += e.clientY - drag.y;
} else if (drag.type === "character" && drag.charX!== undefined && drag.charY!== undefined) {
drag.charX += (e.clientX - drag.x) / v.scale;
drag.charY += (e.clientY - drag.y) / v.scale;
} else if (editMode && drag.cur) {
drag.cur = {...drag.cur, x: drag.cur.x + (e.clientX - drag.x) / v.scale, y: drag.cur.y + (e.clientY - drag.y) / v.scale};
}
drag.x = e.clientX; drag.y = e.clientY;
draw();
}}
onPointerUp={(e) => {
pointersRef.current.delete(e.pointerId);
if (pointersRef.current.size < 2) pinchRef.current = null;
const drag = dragRef.current;
if (drag?.type === "character" && drag.character && chapter!== null
&& drag.charX!== undefined && drag.charY!== undefined) {
const moved = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
if (moved >= 4) {
const near = hitTest(features.filter((f) => SPRITES[f.material] || f.scale >= 1.3),
drag.charX, drag.charY, 999, viewRef.current.scale);
if (near) {
setPositionMut.mutate({ mapId: map.id, chapter, character: drag.character, featureId: near.id});
} else {
setPositionMut.mutate({ mapId: map.id, chapter, character: drag.character,
featureId: null, x: Math.round(drag.charX), y: Math.round(drag.charY)});
}
}
} else if (drag?.type === "feature" && drag.cur && editMode) {
const cur = drag.cur;
const orig = features.find((f) => f.id === cur.id);
if (orig && (Math.round(cur.x)!== Math.round(orig.x) || Math.round(cur.y)!== Math.round(orig.y))) {
moveMut.mutate({ id: cur.id, patch: { x: Math.round(cur.x), y: Math.round(cur.y)}});
setNotice(`「${cur.name || "未命名地点"}」新坐标已保存。`);
}
} else if (drag?.type === "pan") {
const moved = Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY);
if (moved < 6) {
if (chapterEdit && chapter!== null && linkFromId!== null && drag.hitId) {
setSelectedId(drag.hitId);
tryLinkClick(drag.hitId);
} else if (drag.hitId) {
setSelectedId(drag.hitId);
setSelectedLinkId(null);
} else {
const w = toWorld(e);
const linkId = pickLink(w.x, w.y);
setSelectedLinkId(linkId);
if (linkId === null) setSelectedId(null);
}
}
}
dragRef.current = null;
draw();
}}
onPointerCancel={() => { dragRef.current = null; pointersRef.current.clear(); pinchRef.current = null; draw();}}>
<canvas ref={canvasRef} aria-label="世界地图相片版画布" className="block cursor-grab" />
<div aria-live="polite"
className={`pointer-events-none absolute left-3 top-3 rounded-full px-3 py-1.5 text-sm font-semibold ${mode!== "watch"? "bg-[var(--gold)] text-black": "bg-[rgba(20,24,20,0.82)] text-[#f4efe0]"}`}>
{linkFromId!== null? "✎ 连线中 · 再点第二个地点"
: chapterEdit? `✎ 编辑第 ${chapter?? "—"} 章 · 拖小人 / Shift+点两地点连线`
: editMode? "✎ 编辑模式 · 可拖动地点图标": "👁 观看模式 · 图标已锁定"}
</div>
<div className="absolute right-3 top-3 flex flex-col gap-1.5">
<button type="button" aria-label="放大地图" onClick={() => { const wrap = wrapRef.current; const v = viewRef.current; if (!wrap) return; const next = Math.min(2.4, v.scale * 1.3); const k = next / v.scale; const cx = wrap.clientWidth / 2, cy = wrap.clientHeight / 2; v.ox = cx - (cx - v.ox) * k; v.oy = cy - (cy - v.oy) * k; v.scale = next; draw();}}
className="h-10 w-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-lg font-bold">＋</button>
<button type="button" aria-label="缩小地图" onClick={() => { const wrap = wrapRef.current; const v = viewRef.current; if (!wrap) return; const next = Math.max(0.02, v.scale / 1.3); const k = next / v.scale; const cx = wrap.clientWidth / 2, cy = wrap.clientHeight / 2; v.ox = cx - (cx - v.ox) * k; v.oy = cy - (cy - v.oy) * k; v.scale = next; draw();}}
className="h-10 w-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-lg font-bold">－</button>
<button type="button" aria-label="复位全图" onClick={() => { const wrap = wrapRef.current; const v = viewRef.current; if (!wrap) return; const bx = isWorld ? WORLD_X0 : 0, by = isWorld ? WORLD_Y0 : 0; const bw = isWorld ? WORLD_W : 4000, bh = isWorld ? WORLD_H : 3000; v.scale = Math.min(wrap.clientWidth / bw, wrap.clientHeight / bh) * 0.98; v.ox = (wrap.clientWidth - bw * v.scale) / 2 - bx * v.scale; v.oy = (wrap.clientHeight - bh * v.scale) / 2 - by * v.scale; draw(); }}
className="h-10 w-10 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm">全图</button>
</div>
</div>
<p className="px-3 py-2.5 text-sm text-[var(--dim)]">
滚轮在地图上以光标为中心缩放（Ctrl+滚轮同理），页面滚动在画布外。
章节进度条与小说章数绑定（共 {maxChapter} 章），像视频帧一样拉动：人物走到哪就到哪，
进秘境自动切秘境图，离开后切回并继续连线；手动连线带顺序号。
{isWorld
? "主世界九宫格地形相片已生成，地点图标与地名按坐标叠在地形上。"
: `这是「${map.name}」的独立画布，地点、人物位置、连线、快照都与主世界分开。`}
</p>

</div>
);
}

/** 选中连线的信息面板：顺序号、两端、章节、备注；编辑章节模式可改可删，主动保存。 */
function LinkPanel({ seq, link, maxChapter, editable, saving, onSave, onDelete, onClose}: {
seq: number;
link: ChapterLink;
maxChapter: number;
editable: boolean;
saving: boolean;
onSave: (chapter: number, label: string) => void;
onDelete: () => void;
onClose: () => void;
}) {
const [chapterNo, setChapterNo] = useState(String(link.chapter));
const [label, setLabel] = useState(link.label);
const [confirmDel, setConfirmDel] = useState(false);
const [error, setError] = useState("");
const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm";
const dirty = Number(chapterNo)!== link.chapter || label!== link.label;
return (
<section className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-3" aria-label={`连线详情 第 ${seq} 条`}>
<div className="flex flex-wrap items-center gap-2">
<span className="flex h-7 w-7 items-center justify-center rounded-full bg-[#8a2e1e] text-sm font-bold text-[#fff6dd]">{seq}</span>
<h2 className="font-serif text-lg font-bold">第 {seq} 条线：{link.fromName} — {link.toName}</h2>
<span className="text-xs text-[var(--dim)]">第 {link.chapter} 章{link.label? ` · ${link.label}`: ""}</span>
<button type="button" onClick={onClose} aria-label="关闭连线详情" className="ml-auto px-2 text-lg text-[var(--dim)]">✕</button>
</div>
{editable? (
<div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
<label className="text-xs text-[var(--dim)]">所属章节（1–{maxChapter}）
<input aria-label="连线所属章节" type="number" min={1} max={maxChapter} className={inputCls}
value={chapterNo} onChange={(e) => setChapterNo(e.target.value)} />
</label>
<label className="col-span-2 text-xs text-[var(--dim)]">备注（写在线上）
<input {...FIELDS.createChapterLink.label} aria-label="连线备注" className={inputCls}
value={label} onChange={(e) => setLabel(e.target.value)} placeholder="如：逃亡 / 赴秘境 / 归途" />
</label>
<div className="flex items-end gap-2">
<button type="button" disabled={!dirty || saving}
onClick={() => {
const n = Number(chapterNo);
if (!Number.isInteger(n) || n < 1 || n > maxChapter) {
setError(`章节请填 1–${maxChapter} 的整数（与小说章数绑定）。`);
return;
}
setError("");
onSave(n, label.trim());
}}
className="rounded-lg bg-[var(--gold)] px-4 py-1.5 text-sm font-bold text-black disabled:opacity-50">
{saving? "保存中…": "保存"}
</button>
{confirmDel? (
<>
<button type="button" onClick={onDelete}
className="rounded-lg bg-[#8a2e1e] px-3 py-1.5 text-sm font-semibold">确认删除</button>
<button type="button" onClick={() => setConfirmDel(false)}
className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">取消</button>
</>
): (
<button type="button" onClick={() => setConfirmDel(true)}
className="rounded-lg border border-[#5a2e24] px-3 py-1.5 text-sm text-[#e07856]">删除这条线</button>
)}
</div>
{error && <p role="alert" className="col-span-full text-sm text-[#e07856]">{error}</p>}
{dirty && <p className="col-span-full text-xs text-[var(--gold)]">有未保存的修改，点「保存」才生效。</p>}
</div>
): (
<p className="mt-1.5 text-sm text-[var(--dim)]">切到「编辑章节」可改这条线的章节与备注，或删除它。</p>
)}
</section>
);
}

/* SVG世界地图快照（绘图工作台）：只显示预渲染好的快照图片（九格拼接）。
   打开页面不自动渲染、不被动刷新；点「刷新快照」才按元数据重新渲染并缓存。
   无主角/作者视角、无用户编辑——调整由 Muse 改元数据后刷新快照。
   矩形框选只读：列出框内元数据条目供核对。 */
function SvgSnapshotView({ map, features }: { map: MapInfo; features: MapFeature[] }) {
  const isWorld = map.kind === "world";
  const cellTotal = isWorld ? 9 : 1;
  const snapQuery = useQuery({ queryKey: ["snapshot", map.id], queryFn: () => api.getSnapshot({ mapId: map.id }) });
  const [localUrls, setLocalUrls] = useState<string[] | null>(null);
  const [localAt, setLocalAt] = useState("");
  const migrated = isWorld ? MIGRATED_SNAPSHOT : null;
  const urls = localUrls ?? (snapQuery.data && snapQuery.data.urls.length === cellTotal
    ? snapQuery.data.urls : (snapQuery.data ? migrated : null));
  const savedAtRaw = localAt || snapQuery.data?.savedAt || "";
  const renderedAt = savedAtRaw ? new Date(savedAtRaw).toLocaleString("zh-CN", { hour12: false }) : "";
  const [saveError, setSaveError] = useState("");
  const saveMut = useMutation({
    mutationFn: async (images: string[]) => {
      let savedAt = "";
      for (let i = 0; i < images.length; i++) {
        const data = await api.saveSnapshotCell({ mapId: map.id, index: i, total: images.length, image: images[i] ?? "" });
        savedAt = data.savedAt;
      }
      return savedAt;
    },
    onSuccess: (savedAt) => { setLocalAt(savedAt); setSaveError(""); },
    onError: () => setSaveError("快照已渲染但保存到服务端失败，下次打开仍是旧快照，请再点一次刷新。"),
  });
  const [rendering, setRendering] = useState(false);
  const migratedSavedRef = useRef(false);
  useEffect(() => {
    // 迁入快照自动存入本书服务端一次（之后以服务端快照为准，不再走迁入图）。
    if (!isWorld || migratedSavedRef.current || !snapQuery.data || snapQuery.data.urls.length > 0) return;
    migratedSavedRef.current = true;
    void (async () => {
      try {
        const images: string[] = [];
        for (const url of MIGRATED_SNAPSHOT) images.push(await urlToDataUrl(url));
        saveMut.mutate(images);
      } catch { /* 存不进去就继续显示迁入图，点刷新快照可手动保存 */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWorld, snapQuery.data]);
  const isLuoxia = !isWorld && (map.name.includes("落霞") || features.some((f) => f.material.startsWith("luoxia-")));
  const luoxiaSavedRef = useRef(false);
  useEffect(() => {
    // 落霞福地 SVG 构图首次打开自动渲染并保存到该地图（之后以服务端快照为准）。
    if (!isLuoxia || luoxiaSavedRef.current || !snapQuery.data || snapQuery.data.urls.length > 0) return;
    if (features.length < 8) return;
    const t = setTimeout(() => {
      luoxiaSavedRef.current = true;
      const img = renderLuoxiaSnapshot(features);
      setLocalUrls([img]);
      saveMut.mutate([img]);
    }, 60);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLuoxia, snapQuery.data, features]);
  const [rectTool, setRectTool] = useState(false);
  const [rectDrag, setRectDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [rectInfo, setRectInfo] = useState<{ label: string; entries: MetadataEntry[]; feats: MapFeature[] } | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef({ scale: 0, ox: 0, oy: 0 });
  const [, force] = useState(0);
  const dragRef = useRef<{ x: number; y: number } | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ dist: number; scale: number; ox: number; oy: number; cx: number; cy: number } | null>(null);
  const zoomAt = (sx: number, sy: number, factor: number) => {
    const v = viewRef.current;
    const next = Math.max(0.02, Math.min(2.4, v.scale * factor));
    const k = next / v.scale;
    v.ox = sx - (sx - v.ox) * k; v.oy = sy - (sy - v.oy) * k; v.scale = next;
    force((n) => n + 1);
  };

  const refreshSnapshot = () => {
    setRendering(true);
    setTimeout(() => {
      const next = isWorld ? renderSnapshotImages(features)
        : isLuoxia ? [renderLuoxiaSnapshot(features)]
        : [renderSimpleSnapshot(features, map.kind)];
      setLocalUrls(next);
      setRendering(false);
      saveMut.mutate(next);
    }, 30);
  };
  const fit = (x0: number, y0: number, w: number, h: number) => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const cw = wrap.clientWidth, ch = wrap.clientHeight;
    const scale = Math.min(cw / w, ch / h);
    viewRef.current = { scale, ox: (cw - w * scale) / 2 - x0 * scale, oy: (ch - h * scale) / 2 - y0 * scale };
    force((n) => n + 1);
  };
  useEffect(() => {
    if (isWorld) fit(WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H);
    else fit(0, 0, 4000, 3000);
    const onResize = () => force((n) => n + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  // 滚轮手感与相片页一致：画布上普通/Ctrl 滚轮都以光标为中心缩放，不滚动页面、不触发浏览器缩放。
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = wrap.getBoundingClientRect();
      const dy = e.deltaY * (e.deltaMode === 1 ? 33 : 1);
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, Math.exp(-dy * 0.0016));
    };
    wrap.addEventListener("wheel", onWheel, { passive: false });
    return () => wrap.removeEventListener("wheel", onWheel);
    // zoomAt 只用 ref 与 setState，挂载时绑定一次即可
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const toWorld = (sx: number, sy: number) => {
    const v = viewRef.current;
    return { x: (sx - v.ox) / v.scale, y: (sy - v.oy) / v.scale };
  };
  const runRect = (rect: WorldRect, label: string) => {
    setRectInfo({
      label,
      entries: metadataInRect(rect),
      feats: features.filter((f) => f.x >= rect.x0 && f.x <= rect.x1 && f.y >= rect.y0 && f.y <= rect.y1),
    });
  };
  const junction = (jx: number, jy: number, label: string) => {
    const rect = { x0: jx - 1100, y0: jy - 850, x1: jx + 1100, y1: jy + 850 };
    fit(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
    runRect(rect, label);
  };
  const v = viewRef.current;
  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b border-[var(--border)] bg-[var(--surface)]">
        <span className="font-serif font-bold">{map.name} · SVG快照工作台</span>
        <span className="text-sm text-[var(--dim)]">
          {isWorld
            ? <>元数据 {METADATA_SCATTER_COUNT} 条散布 + {METADATA_ANCHOR_COUNT} 个边界锚点 + {features.length} 个地点；</>
            : <>这张地图独立快照，{features.length} 个地点；</>}
          快照{renderedAt ? `保存于 ${renderedAt}（服务端）` : "尚未保存"}，打开直接加载已保存快照。
        </span>
        <div className="ml-auto flex flex-wrap gap-1.5">
          <button type="button" onClick={refreshSnapshot} disabled={rendering}
            className="rounded-lg bg-[var(--gold)] text-black font-bold px-3 py-1.5 text-sm disabled:opacity-60">
            {rendering ? "渲染中…" : "⟳ 刷新快照"}</button>
          {isWorld && (
            <button type="button" onClick={() => {
              const url = renderCleanContactSheet();
              const a = document.createElement("a");
              a.href = url; a.download = "九宫格干净构图-无字无图标.jpg"; a.click();
            }} className="rounded-lg border border-[var(--gold)] text-[var(--gold)] px-3 py-1.5 text-sm">
              ⬇ 生图用干净构图（无字）
            </button>
          )}
          {isWorld && (
          <button type="button" aria-pressed={rectTool} onClick={() => setRectTool((t) => !t)}
            className={`rounded-lg border px-3 py-1.5 text-sm ${rectTool ? "bg-[var(--gold)] text-black border-[var(--gold)] font-bold" : "border-[var(--border)]"}`}>
            ⛶ 框选核对</button>
          )}
          <button type="button" onClick={() => isWorld ? fit(WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H) : fit(0, 0, 4000, 3000)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">全图</button>
          {isWorld && (
          <button type="button" onClick={() => fit(1350, 950, 2700, 2025)}
            className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">青崖近域</button>
          )}
        </div>
      </div>
      {rectTool && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--surface)]">
          <span className="text-sm text-[var(--dim)]">拖出矩形，只读列出框内元数据（调整由 Muse 改数据后刷新快照）：</span>
          <button type="button" onClick={() => junction(0, 0, "西北衔接角落")} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm">西北衔接</button>
          <button type="button" onClick={() => junction(4000, 0, "东北衔接角落")} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm">东北衔接</button>
          <button type="button" onClick={() => junction(0, 3000, "西南衔接角落")} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm">西南衔接</button>
          <button type="button" onClick={() => junction(4000, 3000, "东南衔接角落")} className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm">东南衔接</button>
        </div>
      )}
      <div ref={wrapRef} className="relative overflow-hidden bg-[#33402f] touch-none select-none h-[calc(100dvh-240px)] min-h-[480px]"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
          pointersRef.current.set(e.pointerId, { x: sx, y: sy });
          if (pointersRef.current.size === 2) {
            const pts = [...pointersRef.current.values()];
            const a = pts[0]!, b = pts[1]!;
            pinchRef.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), scale: viewRef.current.scale,
              ox: viewRef.current.ox, oy: viewRef.current.oy, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
            dragRef.current = null;
            return;
          }
          if (rectTool) setRectDrag({ x0: sx, y0: sy, x1: sx, y1: sy });
          else dragRef.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const rect = wrapRef.current?.getBoundingClientRect();
          if (!rect) return;
          if (pointersRef.current.has(e.pointerId)) {
            pointersRef.current.set(e.pointerId, { x: e.clientX - rect.left, y: e.clientY - rect.top });
          }
          if (pinchRef.current && pointersRef.current.size === 2) {
            const pts = [...pointersRef.current.values()];
            const a = pts[0]!, b = pts[1]!;
            const p0 = pinchRef.current;
            const dist = Math.hypot(a.x - b.x, a.y - b.y);
            const next = Math.max(0.02, Math.min(2.4, p0.scale * (dist / p0.dist)));
            const k = next / p0.scale;
            viewRef.current = { scale: next,
              ox: p0.cx - (p0.cx - p0.ox) * k + ((a.x + b.x) / 2 - p0.cx),
              oy: p0.cy - (p0.cy - p0.oy) * k + ((a.y + b.y) / 2 - p0.cy) };
            force((n) => n + 1);
            return;
          }
          if (rectTool && rectDrag) {
            setRectDrag({ ...rectDrag, x1: e.clientX - rect.left, y1: e.clientY - rect.top });
          } else if (dragRef.current) {
            viewRef.current.ox += e.clientX - dragRef.current.x;
            viewRef.current.oy += e.clientY - dragRef.current.y;
            dragRef.current = { x: e.clientX, y: e.clientY };
            force((n) => n + 1);
          }
        }}
        onPointerUp={(e) => {
          pointersRef.current.delete(e.pointerId);
          if (pointersRef.current.size < 2) pinchRef.current = null;
          const rect = wrapRef.current?.getBoundingClientRect();
          if (rectTool && rectDrag && rect) {
            const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
            const a = toWorld(Math.min(rectDrag.x0, sx), Math.min(rectDrag.y0, sy));
            const b = toWorld(Math.max(rectDrag.x0, sx), Math.max(rectDrag.y0, sy));
            setRectDrag(null);
            if (b.x - a.x > 80 && b.y - a.y > 80) runRect({ x0: a.x, y0: a.y, x1: b.x, y1: b.y }, "手动框选");
          }
          dragRef.current = null;
        }}
        onPointerCancel={() => { dragRef.current = null; setRectDrag(null); pointersRef.current.clear(); pinchRef.current = null; }}>
        {urls ? (
          <div className={`absolute left-0 top-0 grid ${isWorld ? "grid-cols-3" : "grid-cols-1"}`} aria-label="SVG 快照图"
            style={{
              width: (isWorld ? WORLD_W : 4000) * v.scale, height: (isWorld ? WORLD_H : 3000) * v.scale,
              transform: `translate(${v.ox + (isWorld ? WORLD_X0 : 0) * v.scale}px, ${v.oy + (isWorld ? WORLD_Y0 : 0) * v.scale}px)`,
            }}>
            {urls.map((url, i) => (
              <img key={i} src={url} alt={`快照第 ${i + 1} 格`} draggable={false}
                className="block w-full h-full object-cover" />
            ))}
          </div>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-[var(--dim)] text-sm leading-6">
              服务端还没有保存的快照。点「刷新快照」按底层元数据渲染一次并保存到服务端，之后每次打开直接加载已保存的快照，不再重新渲染。
              之后看的、拖的都是几张图片，不会卡。
            </p>
            <button type="button" onClick={refreshSnapshot} disabled={rendering}
              className="rounded-lg bg-[var(--gold)] text-black font-bold px-4 py-2 disabled:opacity-60">
              {rendering ? "渲染中…" : "⟳ 刷新快照"}</button>
          </div>
        )}
        <div className="absolute right-3 top-3 flex flex-col gap-1.5 z-10">
          <button type="button" aria-label="放大快照" onClick={() => { const w = wrapRef.current; if (w) zoomAt(w.clientWidth / 2, w.clientHeight / 2, 1.35); }}
            className="w-10 h-10 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-lg font-bold">＋</button>
          <button type="button" aria-label="缩小快照" onClick={() => { const w = wrapRef.current; if (w) zoomAt(w.clientWidth / 2, w.clientHeight / 2, 1 / 1.35); }}
            className="w-10 h-10 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-lg font-bold">－</button>
          <button type="button" aria-label="复位全图" onClick={() => isWorld ? fit(WORLD_X0, WORLD_Y0, WORLD_W, WORLD_H) : fit(0, 0, 4000, 3000)}
            className="w-10 h-10 rounded-lg bg-[var(--surface)] border border-[var(--border)] text-sm">全图</button>
        </div>
        {rectDrag && (
          <div aria-hidden className="absolute border-2 border-dashed border-[var(--gold)] bg-[rgba(201,164,92,0.14)] pointer-events-none"
            style={{
              left: Math.min(rectDrag.x0, rectDrag.x1), top: Math.min(rectDrag.y0, rectDrag.y1),
              width: Math.abs(rectDrag.x1 - rectDrag.x0), height: Math.abs(rectDrag.y1 - rectDrag.y0),
            }} />
        )}
      </div>
      {saveError && <p className="px-3 py-2 text-sm text-[#e07856]">{saveError}</p>}
      <p className="px-3 py-2.5 text-sm text-[var(--dim)]">
        这里只审阅构图：无主角/作者视角、无编辑。哪里不对告诉 Muse，改完元数据点「刷新快照」看新图；
        主世界九宫格相片已按这套干净构图生成并替换到「世界地图」页；以后改构图，重新生成相片即可。
        <b className="text-[var(--gold)]">生图纪律：拿去生图的是「干净构图」——只有地形，没有地点名、没有任何文字、没有地点图标；
        地名是生成完之后再叠上去的，绝不带进生图，否则会生成乱码字毁掉整张图。</b>
      </p>
      {rectInfo && (
        <section className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-3" aria-label="框选元数据清单">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-serif font-bold">{rectInfo.label} · 元数据清单（只读）</h2>
            <span className="text-sm text-[var(--dim)]">
              SVG 元素 {rectInfo.entries.length} 条 · 地点 {rectInfo.feats.length} 个
            </span>
            <button type="button" onClick={() => setRectInfo(null)}
              className="ml-auto rounded-lg border border-[var(--border)] px-2.5 py-1 text-sm">关闭清单</button>
          </div>
          {rectInfo.feats.length > 0 && (
            <p className="text-sm mt-2">地点：{rectInfo.feats.map((f) => `${f.name}（${Math.round(f.x)},${Math.round(f.y)}）`).join("、")}</p>
          )}
          <ul className="mt-2 grid sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1 text-sm text-[#d8d0ba] max-h-64 overflow-auto">
            {rectInfo.entries.slice(0, 120).map((en, i) => (
              <li key={i}>{en.matName} · ({en.x},{en.y}) · 大小 {en.size} · {en.cellName}</li>
            ))}
          </ul>
          {rectInfo.entries.length > 120 && (
            <p className="text-xs text-[var(--dim)] mt-1.5">只列前 120 条，共 {rectInfo.entries.length} 条。</p>
          )}
        </section>
      )}
    </div>
  );
}

/** 地点详情/编辑：主动保存——改完名字、势力、状态、备注等，点「保存」才生效并提示已保存。
* 编辑章节模式选中地点时出现「连线」小按钮。 */
function FeaturePanel({ feature: f, chapter, editable, chapterEdit, authorView, stateChanges, qingya, saving, linkFrom, onStartLink, onSave, onDelete, onClose}: {
feature: MapFeature; chapter: number; editable: boolean; chapterEdit: boolean;
authorView: boolean; stateChanges: StateChange[]; qingya: MapFeature | null;
saving: boolean; linkFrom: boolean;
onStartLink: () => void;
onSave: (patch: Record<string, unknown>) => void; onDelete: () => void; onClose: () => void;
}) {
const [name, setName] = useState(f.name);
const [faction, setFaction] = useState(f.faction);
const [note, setNote] = useState(f.note);
const [state, setState] = useState(f.state);
const [stateChapter, setStateChapter] = useState(String(f.chapter));
const [scale, setScale] = useState(f.scale);
const [flip, setFlip] = useState(f.flip);
const [confirmDel, setConfirmDel] = useState(false);
const [error, setError] = useState("");
const mat = MATERIAL_MAP.get(f.material);
const effState = authorView? "lit": effStateAt(f, stateChanges, chapter);
const stateLabel = authorView? "作者视角 · 真名": effState === "lit"? "去过 · 亮色": effState === "rumor"? "听闻 · 灰蒙点": "未知 · 灰蒙点+问号";
const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-sm";
const dirty = name!== f.name || faction!== f.faction || note!== f.note
|| state!== f.state || Number(stateChapter)!== f.chapter || scale!== f.scale || flip!== f.flip;

return (
<section className="border-t border-[var(--border)] bg-[var(--surface)] px-3 py-3" aria-label={`地点详情 ${f.name || "未命名"}`}>
<div className="flex items-start gap-3">
{mat && <MaterialThumb mat={mat} flip={flip} className="h-16 w-16 shrink-0 rounded-lg bg-[#22332a] object-contain p-1" />}
<div className="min-w-0 flex-1">
<div className="flex flex-wrap items-center gap-2">
<h2 className="font-serif text-lg font-bold">{effState === "dark" &&!authorView? "？？？": f.name || "未命名地点"}</h2>
<span className="rounded-full border border-[var(--gold)] px-2 py-0.5 text-xs text-[var(--gold)]">{stateLabel}</span>
<span className="text-xs text-[var(--dim)]">{SPRITES[f.material]? "地点图": "区域名"} · 「{mat?.name?? f.material}」· 第{f.chapter}章起达到此状态</span>
{f.faction && <span className="text-xs text-[var(--dim)]">势力：{f.faction}</span>}
{chapterEdit && (
<button type="button" onClick={onStartLink} disabled={linkFrom}
className="rounded-lg bg-[var(--gold)] px-3 py-1 text-sm font-bold text-black disabled:opacity-60">
{linkFrom? "已是连线起点，再点另一个地点": "⇢ 连线（从这里连到另一个地点）"}
</button>
)}
</div>
{qingya && f.name!== "青崖镇" && (() => {
const d = distanceBetween(
{ name: "青崖镇", x: qingya.x, y: qingya.y}, { name: f.name, x: f.x, y: f.y});
const known = authorView || effState === "lit";
const tiers = SPEEDS.filter((sp) => ["炼气 · 轻身", "筑基 · 御剑", "金丹 · 遁光", "元婴 · 破空"].includes(sp.name));
return (
<p className="mt-1.5 text-sm leading-6">
<span className="font-semibold text-[var(--gold)]">距青崖镇 </span>
{known? <>{formatKm(d.km)}{d.note && <span className="text-[var(--dim)]">（{d.note}）</span>}
<span className="text-[var(--dim)]"> · {tiers.map((t) => `${t.name.split(" ")[0]}${formatTravel(d.km, t)}`).join(" / ")}</span></>
: <span className="text-[var(--dim)]">真实距离未知（听闻之地，切「作者全图」可见）</span>}
</p>
);
})()}
<p className="mt-1 text-sm leading-6 text-[var(--dim)]">
{effState === "dark" &&!authorView? "未知之地：灰蒙点加问号，主角连听都没听说过。切到「作者全图」能看到真名，或在编辑模式改它的状态。": f.note || "还没有写下这里的故事。"}
</p>
{chapterEdit && (
<p className="mt-1 text-xs text-[var(--faint)]">编辑章节里地点点不可移动；改名字请切「编辑模式」。</p>
)}
</div>
<button type="button" onClick={onClose} aria-label="关闭详情" className="px-2 text-lg text-[var(--dim)]">✕</button>
</div>

{editable && (
<div className="mt-3 grid grid-cols-2 gap-2.5 md:grid-cols-4">
<label className="text-xs text-[var(--dim)]">名称
<input {...FIELDS.updateFeature.patch.name} aria-label="要素名称" className={inputCls} value={name}
onChange={(e) => setName(e.target.value)} placeholder="给这个地点起名字" />
</label>
<label className="text-xs text-[var(--dim)]">势力
<input {...FIELDS.updateFeature.patch.faction} aria-label="所属势力" className={inputCls} value={faction}
onChange={(e) => setFaction(e.target.value)} />
</label>
<label className="text-xs text-[var(--dim)]">状态
<select aria-label="认知状态" className={inputCls} value={state}
onChange={(e) => setState(e.target.value as MapFeature["state"])}>
<option value="lit">去过（亮色）</option>
<option value="rumor">听闻（名字后加）</option>
<option value="dark">未知（灰色，不露真名）</option>
</select>
</label>
<label className="text-xs text-[var(--dim)]">第几章起达到此状态
<input {...FIELDS.updateFeature.patch.chapter} aria-label="知晓章节" className={inputCls}
value={stateChapter} onChange={(e) => setStateChapter(e.target.value)} />
</label>
<label className="text-xs text-[var(--dim)]">标签重要度 {scale.toFixed(2)}×（≥1.05 远景也显示）
<input aria-label="要素大小" type="range" min={0.4} max={2.6} step={0.05} value={scale}
className="w-full accent-[#c9a45c]"
onChange={(e) => setScale(Number(e.target.value))} />
</label>
<div className="text-xs text-[var(--dim)]">{SPRITES[f.material]? "地点图（相片生成）": "区域名（只写字）"}
<div className="mt-1.5 flex items-center gap-2">
<button type="button" aria-pressed={flip} onClick={() => setFlip((v) =>!v)}
className={`rounded-lg border px-2.5 py-1 text-xs ${flip? "border-[var(--gold)] text-[var(--gold)]": "border-[var(--border)]"}`}>
镜像翻转{flip? "（已翻）": ""}
</button>
</div>
</div>
<label className="col-span-2 text-xs text-[var(--dim)]">这里的故事（备注）
<textarea {...FIELDS.updateFeature.patch.note} aria-label="地点备注" className={inputCls} rows={2} value={note}
onChange={(e) => setNote(e.target.value)} />
</label>
<div className="flex flex-wrap items-end gap-2">
<button type="button" disabled={!dirty || saving}
onClick={() => {
const ch = Number(stateChapter);
if (!Number.isInteger(ch) || ch < 1 || ch > 999) {
setError("「第几章起」请填 1–999 的整数。");
return;
}
setError("");
onSave({ name: name.trim(), faction: faction.trim(), note, state, chapter: ch, scale, flip});
}}
className="rounded-lg bg-[var(--gold)] px-5 py-1.5 text-sm font-bold text-black disabled:opacity-50">
{saving? "保存中…": "保存"}
</button>
{confirmDel? (
<>
<button type="button" onClick={onDelete}
className="rounded-lg bg-[#8a2e1e] px-3 py-1.5 text-sm font-semibold">确认删除</button>
<button type="button" onClick={() => setConfirmDel(false)}
className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">取消</button>
</>
): (
<button type="button" onClick={() => setConfirmDel(true)}
className="rounded-lg border border-[#5a2e24] px-3 py-1.5 text-sm text-[#e07856]">删除这个地点</button>
)}
</div>
{error && <p role="alert" className="col-span-full text-sm text-[#e07856]">{error}</p>}
{dirty && <p className="col-span-full text-xs text-[var(--gold)]">有未保存的修改，点「保存」才生效。</p>}
</div>
)}
</section>
);
}

/* ================= 备份页 =================
   世界地图下的二级分类。点「备份」生成带时间戳的版本化备份，永不覆盖旧备份。
   内容：1 SVG 部分（元数据/散布/边界锚点/素材库清单）2 已渲染的整个世界地图（各地图快照图片副本）
   3 AI 生成图片引用清单 4 每章人物位置与连线；另加地点三态、地图清单、方案说明、
   距离/境界设定、备份清单与数量校验。书是动态写的，地图以后增删都自动进新备份。 */
async function urlToDataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  const blob = await res.blob();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(blob);
  });
}

function BackupView({ bookId, maps, onRestored }: { bookId: number; maps: MapInfo[]; onRestored: () => void }) {
  const queryClient = useQueryClient();
  const backupsQuery = useQuery({ queryKey: ["backups"], queryFn: () => api.listBackups({ bookId }) });
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState("");
  const [openId, setOpenId] = useState<number | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<number | null>(null);
  const invalidateBackups = () => queryClient.invalidateQueries({ queryKey: ["backups"] });

  const doBackup = async () => {
    setBusy("backup"); setNotice("");
    try {
      const snapshotImages: { mapId: number; index: number; image: string }[] = [];
      for (const m of maps) {
        const snap = await api.getSnapshot({ mapId: m.id });
        for (let i = 0; i < snap.urls.length; i++) {
          const url = snap.urls[i];
          if (url) snapshotImages.push({ mapId: m.id, index: i, image: await urlToDataUrl(url) });
        }
      }
      const clientManifest = {
        svgMaterialCount: MATERIALS.length,
        svgScatterCount: METADATA_SCATTER_COUNT,
        svgAnchorCount: METADATA_ANCHOR_COUNT,
        svgCells: CELLS.map((c) => ({ key: c.key, name: c.name, x: c.x, y: c.y, ground: c.ground,
          scatterSpecs: c.scatter.length })),
        svgMaterials: MATERIALS.map((m) => ({ key: m.key, name: m.name, cat: m.cat, region: m.region })),
        aiImages: [
          ...Object.entries(PLATE_URLS).map(([k, url]) => ({ kind: "地形相片", name: k, ref: url })),
          ...Object.entries(SPRITES).map(([k, v]) => ({ kind: "地点小图", name: k, ref: v.big })),
          ...Object.entries(FIGURES).map(([k, v]) => ({ kind: "人物小人", name: `${k} ${v.name}`, ref: v.url })),
        ],
        guide: GUIDE_MD,
        api: API_MD,
        distance: {
          markdown: "距离与境界（公里制）正文在书的设定区「世界尺度与距离」；此处只备份测距速度表与锚点。",
          speeds: SPEEDS.map((sp) => ({ name: sp.name, speed: sp.speedLabel })),
          anchors: ANCHOR_PAIRS.map(([a, b, note]) => ({ a, b, note })),
        },
        mapList: maps.map((m) => ({ id: m.id, name: m.name, kind: m.kind })),
      };
      const data = await api.createBackup({ bookId,
        label: "", clientManifest: JSON.stringify(clientManifest), snapshotImages: [] });
      // 快照图片逐张存入备份，避免单次请求过大被拦；原图质量不压缩。
      for (const img of snapshotImages) {
        await api.addBackupSnapshotImage({ backupId: data.id, ...img });
      }
      invalidateBackups();
      setNotice(`备份完成（第 ${data.id} 份，${new Date(data.createdAt).toLocaleString("zh-CN", { hour12: false })}），旧备份原样保留。`);
    } catch (e) {
      setNotice(`备份失败：${e instanceof Error ? e.message : "未知错误"}，请重试。`);
    } finally { setBusy(""); }
  };

  const doDownload = async (id: number) => {
    setBusy(`dl-${id}`); setNotice("");
    try {
      const data = await api.getBackup({ id });
      const payload = JSON.parse(data.payload) as Record<string, unknown>;
      const images = [];
      for (const s of data.snapshotUrls) {
        images.push({ mapId: s.mapId, index: s.index, image: await urlToDataUrl(s.url) });
      }
      payload.snapshotImageData = images;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `世界地图备份-${id}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setNotice(`第 ${id} 份备份包已下载（含快照图片数据）。`);
    } catch (e) {
      setNotice(`下载失败：${e instanceof Error ? e.message : "未知错误"}`);
    } finally { setBusy(""); }
  };

  const doRestore = async (id: number) => {
    setBusy(`rs-${id}`); setNotice("");
    try {
      const data = await api.restoreBackup({ id });
      const totals = new Map<number, number>();
      for (const s of data.snapshotUrls) totals.set(s.mapId, (totals.get(s.mapId) ?? 0) + 1);
      for (const s of data.snapshotUrls) {
        await api.saveSnapshotCell({ mapId: s.mapId, index: s.index,
          total: totals.get(s.mapId) ?? 1, image: await urlToDataUrl(s.url) });
      }
      setConfirmRestore(null);
      onRestored();
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      setNotice(`已恢复到第 ${id} 份备份：${data.restored.maps} 张地图、${data.restored.features} 个地点、${data.restored.chapters} 个章节、${data.restored.chapterPoints} 个人物位置、${data.restored.chapterLinks} 条连线、${data.restored.stateChanges} 条三态变化，快照图片已写回。`);
    } catch (e) {
      setNotice(`恢复失败：${e instanceof Error ? e.message : "未知错误"}，现有数据请检查后再试。`);
    } finally { setBusy(""); }
  };

  const deleteMut = useMutation({
    mutationFn: (id: number) => api.deleteBackup({ id }),
    onSuccess: () => { setConfirmDelete(null); invalidateBackups(); setNotice("这份备份已删除，当前地图数据不受影响。"); },
  });

  const backups = backupsQuery.data?.backups ?? [];
  return (
    <div className="px-3 md:px-5 py-4 max-w-3xl">
      <h1 className="font-serif text-xl font-bold">备份</h1>
      <p className="text-sm text-[var(--dim)] mt-1.5 leading-6">
        点「备份」生成一份带时间戳的版本化备份，<b className="text-[var(--text)]">永不覆盖旧备份</b>。
        书是动态写的，地图以后怎么变、还要不要增加地图，新备份都会自动把当时的全部内容收进去。
      </p>
      <section className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4" aria-label="备份内容清单">
        <h2 className="font-serif font-bold">每份备份包含</h2>
        <ol className="text-sm leading-7 text-[#d8d0ba] mt-2 list-decimal pl-5">
          <li>整个地图的 SVG 部分：九宫格元数据、{METADATA_SCATTER_COUNT} 条散布、{METADATA_ANCHOR_COUNT} 个边界锚点、{MATERIALS.length} 个素材库清单</li>
          <li>已经渲染出来的整个世界地图：每张地图的快照图片副本（主世界九格，以后新建的秘境/上层各自快照）</li>
          <li>AI 生成的图片引用清单：地形相片、地点小图、沈临渊/陈枣/娇娇人物小人</li>
          <li>每一章的人物位置与手动连线：沈临渊、陈枣、娇娇在各章的位置，以及地点之间的虚线</li>
          <li>另外补齐：全部地点数据与三态、逐章三态变化、地图清单、方案说明、距离/境界设定、备份清单与数量校验</li>
        </ol>
        <button type="button" onClick={doBackup} disabled={busy !== ""}
          className="mt-3 rounded-lg bg-[var(--gold)] text-black font-bold px-5 py-2.5 disabled:opacity-60">
          {busy === "backup" ? "备份中…" : "💾 备份"}
        </button>
        <span className="ml-3 text-xs text-[var(--dim)]">当前 {maps.length} 张地图：{maps.map((m) => m.name).join("、") || "读取中"}</span>
      </section>
      {notice && <p className="mt-3 text-sm text-[var(--gold)]" aria-live="polite">{notice}</p>}
      <h2 className="font-serif text-lg font-bold mt-6">备份列表（{backups.length} 份）</h2>
      {backupsQuery.isPending && <p className="text-sm text-[var(--dim)] mt-2">正在读取备份列表…</p>}
      {backups.length === 0 && !backupsQuery.isPending && (
        <p className="text-sm text-[var(--dim)] mt-2">还没有备份。点上面的「备份」生成第一份。</p>)}
      <div className="flex flex-col gap-2.5 mt-3">
        {backups.map((b) => {
          let manifest: { counts?: Record<string, number>; checklist?: string[]; mapNames?: string[]; maxHeroChapter?: number } = {};
          try { manifest = JSON.parse(b.manifest) as typeof manifest; } catch { manifest = {}; }
          const c = manifest.counts ?? {};
          return (
            <section key={b.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5"
              aria-label={`第 ${b.id} 份备份`}>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-serif font-bold">第 {b.id} 份备份</span>
                <span className="text-sm text-[var(--dim)]">
                  {new Date(b.createdAt).toLocaleString("zh-CN", { hour12: false })}{b.label ? ` · ${b.label}` : ""}
                </span>
                <span className="text-xs text-[var(--dim)]">
                  {c.maps ?? "?"} 地图 · {c.features ?? "?"} 地点 · {c.chapters ?? "?"} 章节 · {c.chapterPoints ?? "?"} 人物位置 · {c.chapterLinks ?? 0} 连线
                  · {c.snapshotImages ?? 0} 张快照图 · {c.aiImages ?? 0} 张 AI 图引用
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-2.5">
                <button type="button" aria-expanded={openId === b.id}
                  onClick={() => setOpenId(openId === b.id ? null : b.id)}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">
                  {openId === b.id ? "收起清单" : "查看内容清单"}</button>
                <button type="button" disabled={busy !== ""} onClick={() => doDownload(b.id)}
                  className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm disabled:opacity-60">
                  {busy === `dl-${b.id}` ? "打包中…" : "⬇ 下载备份包 (JSON)"}</button>
                {confirmRestore === b.id ? (
                  <>
                    <button type="button" disabled={busy !== ""} onClick={() => doRestore(b.id)}
                      className="rounded-lg bg-[#8a2e1e] px-3 py-1.5 text-sm font-semibold disabled:opacity-60">
                      {busy === `rs-${b.id}` ? "恢复中…" : "确认恢复（覆盖当前数据）"}</button>
                    <button type="button" onClick={() => setConfirmRestore(null)}
                      className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">取消</button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmRestore(b.id)}
                    className="rounded-lg border border-[#5a2e24] text-[#e07856] px-3 py-1.5 text-sm">恢复到这份备份</button>
                )}
                {confirmDelete === b.id ? (
                  <>
                    <button type="button" onClick={() => deleteMut.mutate(b.id)}
                      className="rounded-lg bg-[#8a2e1e] px-3 py-1.5 text-sm font-semibold">确认删除这份</button>
                    <button type="button" onClick={() => setConfirmDelete(null)}
                      className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm">取消</button>
                  </>
                ) : (
                  <button type="button" onClick={() => setConfirmDelete(b.id)}
                    className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-sm text-[var(--dim)]">删除</button>
                )}
              </div>
              {openId === b.id && (
                <div className="mt-3 text-sm leading-7 text-[#d8d0ba]">
                  <p>地图：{(manifest.mapNames ?? []).join("、") || "—"}</p>
                  <p>数量校验：地点 {c.features ?? "?"} · 章节 {c.chapters ?? "?"} · 人物位置 {c.chapterPoints ?? "?"} · 连线 {c.chapterLinks ?? 0} · 三态变化 {c.stateChanges ?? "?"}
                    · 快照图片 {c.snapshotImages ?? 0} · SVG 素材 {c.svgMaterials ?? "?"}（散布 {c.svgScatter ?? "?"} 条、锚点 {c.svgAnchors ?? "?"} 个）
                    · AI 图片引用 {c.aiImages ?? 0}</p>
                  <ul className="list-disc pl-5">
                    {(manifest.checklist ?? []).map((item) => <li key={item}>{item}</li>)}
                  </ul>
                </div>
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

/* ================= 说明页：Markdown 原文极简渲染 =================
   距离与境界 / API 说明 / 方案说明三页内容存于 docs.ts 的 Markdown 原文，
   这里只做纯文本式排版（标题/列表/表格/引用），无卡片无装饰，AI 读起来快。 */
function mdInline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
    part.startsWith("**") && part.endsWith("**")
      ? <strong key={i} className="text-[var(--gold)] font-semibold">{part.slice(2, -2)}</strong>
      : part);
}

function MarkdownText({ source }: { source: string }) {
  const blocks: ReactNode[] = [];
  const lines = source.split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    if (line.trim() === "") { i++; continue; }
    if (line.startsWith("|")) {
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? "").startsWith("|")) {
        const cells = (lines[i] ?? "").split("|").slice(1, -1).map((c) => c.trim());
        if (!cells.every((c) => /^-+$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div key={blocks.length} className="overflow-x-auto my-3">
          <table className="border-collapse text-sm leading-6">
            {head && <thead><tr>{head.map((c, j) => (
              <th key={j} className="border border-[var(--border)] px-2.5 py-1 text-left font-semibold whitespace-nowrap">{mdInline(c)}</th>))}</tr></thead>}
            <tbody>{body.map((r, ri) => (
              <tr key={ri}>{r.map((c, j) => (
                <td key={j} className="border border-[var(--border)] px-2.5 py-1 align-top">{mdInline(c)}</td>))}</tr>))}</tbody>
          </table>
        </div>);
      continue;
    }
    if (line.startsWith("- ")) {
      const items: string[] = [];
      while (i < lines.length && (lines[i] ?? "").startsWith("- ")) {
        items.push((lines[i] ?? "").slice(2)); i++;
      }
      blocks.push(
        <ul key={blocks.length} className="list-disc pl-5 my-2 space-y-1">
          {items.map((it, j) => <li key={j}>{mdInline(it)}</li>)}
        </ul>);
      continue;
    }
    if (line.startsWith("> ")) {
      const items: string[] = [];
      while (i < lines.length && (lines[i] ?? "").startsWith("> ")) {
        items.push((lines[i] ?? "").slice(2)); i++;
      }
      blocks.push(
        <blockquote key={blocks.length} className="border-l-2 border-[var(--gold)] pl-3 my-3 text-[var(--dim)]">
          {items.map((it, j) => <p key={j}>{mdInline(it)}</p>)}
        </blockquote>);
      continue;
    }
    if (line.startsWith("### ")) {
      blocks.push(<h3 key={blocks.length} className="font-bold mt-4 mb-1">{mdInline(line.slice(4))}</h3>); i++; continue;
    }
    if (line.startsWith("## ")) {
      blocks.push(<h2 key={blocks.length} className="text-lg font-bold mt-6 mb-1">{mdInline(line.slice(3))}</h2>); i++; continue;
    }
    if (line.startsWith("# ")) {
      blocks.push(<h1 key={blocks.length} className="text-xl font-bold mb-2">{mdInline(line.slice(2))}</h1>); i++; continue;
    }
    blocks.push(<p key={blocks.length} className="my-2">{mdInline(line)}</p>);
    i++;
  }
  return (
    <div className="px-3 md:px-5 py-4 max-w-3xl font-mono text-[15px] leading-7 text-[#d8d0ba]">
      {blocks}
    </div>
  );
}

function ApiView() { return <MarkdownText source={API_MD} />; }
function GuideView() { return <MarkdownText source={GUIDE_MD} />; }

/* ================= 材料库页 ================= */

function MaterialsView({ kind, onPlace }: { kind: "places" | "svg"; onPlace: (key: string) => void }) {
  const [cat, setCat] = useState<string>("全部");
  const [q, setQ] = useState("");
  const [detailKey, setDetailKey] = useState<string | null>(null);
  const pool = MATERIALS.filter((m) => kind === "places" ? !!SPRITES[m.key] : !SPRITES[m.key]);
  const list = pool.filter((m) =>
    (cat === "全部" || m.cat === cat) &&
    (q.trim() === "" || m.name.includes(q) || m.region.includes(q) || m.desc.includes(q)));
  const detail = detailKey ? MATERIAL_MAP.get(detailKey) : null;

  return (
    <div className="px-3 md:px-5 py-4">
      <h1 className="font-serif text-xl font-bold">{kind === "places" ? "地点图（相片生成）" : "SVG 构图素材（幕后）"}</h1>
      <p className="text-sm text-[var(--dim)] mt-1 leading-6">
        {kind === "places"
          ? `共 ${pool.length} 张相片/AI 生成的透明底地点图（小城、大城、宗门、秘境、营地等），逐个放到地形拼图上。近域只放小体量地点，大型宗门与王庭放在远处、设为听闻。`
          : `共 ${pool.length} 个 SVG 素材，这是 Muse 幕后生图构图用的，你不需要看。它不叠到成品地图上：先用 SVG 摆山海森林的布局草稿，再拿草稿去生地形图。`}
      </p>
      <div className="flex flex-wrap gap-2 mt-3 items-center">
        {["全部", ...CATEGORIES].map((c) => (
          <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)}
            className={`rounded-full px-3.5 py-1.5 text-sm border ${cat === c
              ? "bg-[var(--accent)] text-[var(--on-accent)] border-transparent font-semibold"
              : "border-[var(--border)] text-[var(--dim)]"}`}>{c}</button>
        ))}
        <input aria-label="搜索素材" placeholder="搜素材 / 地域…" value={q} onChange={(e) => setQ(e.target.value)}
          className="ml-auto rounded-lg bg-[var(--surface)] border border-[var(--border)] px-3 py-1.5 text-sm w-44" />
      </div>

      {detail && (
        <section className="mt-4 rounded-xl border border-[#57451f] bg-[var(--surface)] p-4" aria-label={`素材详情 ${detail.name}`}>
          <div className="flex flex-wrap gap-4">
            <div className="flex items-end gap-3">
              <MaterialThumb mat={detail} className="w-28 h-28 rounded-lg bg-[#22332a] p-1 object-contain" />
              <MaterialThumb mat={detail} color="#8a3a2e" className="w-20 h-20 rounded-lg bg-[#22332a] p-1 object-contain" />
              <MaterialThumb mat={detail} color="#2e5f7a" flip className="w-14 h-14 rounded-lg bg-[#22332a] p-1 object-contain" />
            </div>
            <div className="flex-1 min-w-56">
              <h2 className="font-serif text-lg font-bold">{detail.name}
                <span className="ml-2 text-xs font-normal text-[var(--gold)]">{detail.cat} · {detail.region}</span>
              </h2>
              <p className="text-sm text-[var(--dim)] mt-1 leading-6">{detail.desc}</p>
              <p className="text-xs text-[var(--dim)] mt-1">{SPRITES[detail.key]
                ? "相片/AI 生成透明底地点图，逐个放到地形拼图上；听闻态自动灰显。"
                : "SVG 母版：幕后构图草稿用，不上成品图。"}</p>
              <div className="flex gap-2 mt-3">
                {kind === "places" && (
                <button type="button" onClick={() => onPlace(detail.key)}
                  className="rounded-lg bg-[var(--accent)] text-[var(--on-accent)] px-4 py-2 text-sm font-semibold">
                  放到地图上
                </button>
                )}
                <button type="button" onClick={() => setDetailKey(null)}
                  className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm">收起</button>
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 gap-2.5 mt-4">
        {list.map((m) => (
          <button key={m.key} type="button" onClick={() => setDetailKey(m.key)}
            aria-label={`查看素材 ${m.name}`}
            className={`rounded-xl border p-2 text-left transition-colors ${detailKey === m.key
              ? "border-[var(--gold)] bg-[var(--surface2)]" : "border-[var(--border)] bg-[var(--surface)] hover:border-[#3d4a5e]"}`}>
            <MaterialThumb mat={m} className="w-full aspect-square rounded-lg bg-[#22332a] p-1 object-contain" />
            <div className="mt-1.5 text-sm font-medium leading-5">{m.name}</div>
            <div className="text-[11px] text-[var(--dim)] leading-4">{m.cat} · {m.region}</div>
          </button>
        ))}
      </div>
      {list.length === 0 && <p className="text-[var(--dim)] mt-6 text-sm">没有符合的素材，换个关键词试试。</p>}
    </div>
  );
}
