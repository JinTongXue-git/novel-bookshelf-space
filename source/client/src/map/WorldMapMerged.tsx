// 世界地图功能外壳（2026-12-22 Leaflet 原型合并）：
// 左边「世界地图」二级栏目顶部「地图编辑」（普通页增删改名，新增地图往下追加栏目），
// 其下逐张地图（切地图只走边栏，地图内无切换钮）、沙盒地图、地点图/人物图/沙盒构图素材
// 纯展示页（和图鉴一样上下滑动看素材，无操作功能；有功能的是地图内圆球）、
// 备份、方案/API 说明。相片地图与沙盒地图都是五层二维画布页面。
// 原沙盒快照已并入沙盒地图（九宫格底图构图层），不再单独出现。
// 数据与接口不变：地点/章节位置/连线/图片登记/导出导入照旧，编辑保存走数据库。
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../../server/src/actions";
import {
  paletteFor, placeMarkerMaterials, sandboxSvgMaterials, type Material,
} from "./materials";
import {
  METADATA_ANCHOR_COUNT, METADATA_SCATTER_COUNT, type MapFeature,
} from "./mapRender";
import { SPRITES, FIGURES, PLATE_URLS, spriteUrl, figureUrl, setBookMapAssetUrls, MAP_ASSET_DEFS } from "./sprites";
import { ensureBookMapAssets } from "../bookPackage";
import { SPEEDS, ANCHOR_PAIRS } from "./distance";
import { API_MD, GUIDE_MD } from "./docs";
import {
  LeafletPhotoMap, CHARACTER_LABEL, FIGURE_KEYS,
  type MapInfo, type MapMode,
} from "./LeafletPhotoMap";
import { SandboxMap } from "./SandboxMap";

const FIELDS = actionFields<typeof Actions>();

export type MapSubPage =
  | "photo" | "mapedit" | "sandbox" | "places" | "figures" | "sandboxmats"
  | "backup" | "guide" | "api";
export type { MapInfo };

/** 素材母版的 SVG 预览（展示页共用同一份路径数据） */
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

/** 素材缩略图按归属强制：地点图页只看透明精灵，沙盒构图素材页只看 SVG 母版 */
function MaterialThumb({ mat, kind, color = "", flip = false, className }: {
  mat: Material; kind: "places" | "sandboxmats";
  color?: string; flip?: boolean; className?: string;
}) {
  const sprite = kind === "places" ? SPRITES[mat.key] : undefined;
  if (sprite) {
    return <img src={spriteUrl(mat.key, "small")} alt={mat.name} loading="lazy" draggable={false} className={className}
      style={flip ? { transform: "scaleX(-1)" } : undefined} />;
  }
  return <SymbolSvg mat={mat} color={color} flip={flip} className={className} />;
}

export function WorldMapMerged({ bookId, novelMaxChapter, subPage, onSubPage,
  selectedMapId, onSelectMap, onCurrentMap }: {
  bookId: number;
  /** 小说正文实际写到的最大章号：小说地图时间线与它绑定。 */
  novelMaxChapter: number;
  subPage: MapSubPage;
  onSubPage: (p: MapSubPage) => void;
  /** 边栏二级栏目选中的地图；null = 跟随时间线自动切图。 */
  selectedMapId: number | null;
  onSelectMap: (id: number | null) => void;
  onCurrentMap: (id: number) => void;
}) {
  const [mode, setMode] = useState<MapMode>("watch");
  const [selectedChapter, setSelectedChapter] = useState<number | null>(null);
  const [topNotice, setTopNotice] = useState("");
  const queryClient = useQueryClient();
  const mapsQuery = useQuery({ queryKey: ["maps", bookId], queryFn: () => api.getMaps({ bookId }) });
  const timelineQuery = useQuery({ queryKey: ["map-timeline", bookId], queryFn: () => api.getMapTimeline({ bookId }) });
  const usageQuery = useQuery({ queryKey: ["material-usage", bookId], queryFn: () => api.getMaterialUsage({ bookId }) });
  const assetsQuery = useQuery({ queryKey: ["map-assets", bookId], queryFn: () => api.getMapAssets({ bookId }) });
  const [assetsVersion, setAssetsVersion] = useState(0);
  useEffect(() => {
    const assets = assetsQuery.data?.assets;
    if (!assets) return;
    setAssetsVersion(setBookMapAssetUrls(assets));
    if (assets.length < MAP_ASSET_DEFS.length) {
      // 软件默认库只作种子：缺的地图相片存入书专属位置并登记绑书。
      ensureBookMapAssets(bookId)
        .then(() => queryClient.invalidateQueries({ queryKey: ["map-assets", bookId] }))
        .catch(() => { /* 登记失败先用软件自带素材显示，不阻断看地图 */ });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assetsQuery.data, bookId]);
  const maps: MapInfo[] = mapsQuery.data?.maps ?? timelineQuery.data?.maps ?? [];
  const maxChapter = Math.max(novelMaxChapter, timelineQuery.data?.novelMaxChapter ?? 0);
  const chapter = maxChapter === 0 ? null
    : Math.min(Math.max(selectedChapter ?? maxChapter, 1), maxChapter);
  // 时间线像视频帧：拉到第 N 章，主角截至该章的最新位置在哪张地图，就自动显示哪张
  // （进秘境切秘境图，离开后切回主世界）；边栏手动选地图后暂时以手动为准，拉时间线恢复自动。
  const heroAtChapter = useMemo(() => {
    if (chapter === null) return null;
    const pts = (timelineQuery.data?.points ?? [])
      .filter((pt) => pt.character === "hero" && pt.chapter <= chapter && pt.featureName !== "__deleted__")
      .sort((a, b) => a.chapter - b.chapter || a.id - b.id);
    return pts[pts.length - 1] ?? null;
  }, [timelineQuery.data, chapter]);
  const autoMapId = heroAtChapter?.mapId ?? maps[0]?.id ?? 0;
  const currentMap: MapInfo = maps.find((m) => m.id === (selectedMapId ?? autoMapId)) ?? maps[0]
    ?? { id: 0, bookId, name: "主世界", kind: "world", description: "", featureCount: 0 };
  useEffect(() => {
    if (currentMap.id > 0) onCurrentMap(currentMap.id);
  }, [currentMap.id, onCurrentMap]);
  const mapQuery = useQuery({
    queryKey: ["map", currentMap.id],
    queryFn: () => api.getMap({ mapId: currentMap.id }),
    enabled: currentMap.id > 0,
  });
  const features = useMemo<MapFeature[]>(() => mapQuery.data?.features ?? [], [mapQuery.data]);
  const stateChanges = useMemo(() => mapQuery.data?.stateChanges ?? [], [mapQuery.data]);
  const invalidate = useCallback(() => {
    queryClient.invalidateQueries({ queryKey: ["map"] });
    queryClient.invalidateQueries({ queryKey: ["maps"] });
    queryClient.invalidateQueries({ queryKey: ["map-timeline"] });
    queryClient.invalidateQueries({ queryKey: ["material-usage"] });
  }, [queryClient]);
  const mobileSubNav = (
    <nav aria-label="世界地图二级菜单" className="no-scrollbar flex gap-1.5 overflow-x-auto border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 md:hidden">
      <button type="button" aria-current={subPage === "mapedit" ? "page" : undefined}
        className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${subPage === "mapedit"
          ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
          : "border-[var(--border)] text-[var(--dim)]"}`}
        onClick={() => onSubPage("mapedit")}>地图编辑</button>
      {maps.map((m) => (
        <button key={m.id} type="button"
          aria-current={subPage === "photo" && currentMap.id === m.id ? "page" : undefined}
          className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${subPage === "photo" && currentMap.id === m.id
            ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
            : "border-[var(--border)] text-[var(--dim)]"}`}
          onClick={() => { onSelectMap(m.id); onSubPage("photo"); }}>{m.name}</button>
      ))}
      {([
        { key: "sandbox", label: "沙盒地图" },
        { key: "places", label: "地点图" },
        { key: "figures", label: "人物图" },
        { key: "sandboxmats", label: "沙盒构图素材" },
        { key: "backup", label: "备份" },
        { key: "guide", label: "方案说明" },
        { key: "api", label: "API 说明" },
      ] as { key: MapSubPage; label: string }[]).map((item) => (
        <button key={item.key} type="button" aria-current={subPage === item.key ? "page" : undefined}
          className={`shrink-0 rounded-full border px-3 py-1.5 text-sm ${subPage === item.key
            ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
            : "border-[var(--border)] text-[var(--dim)]"}`}
          onClick={() => onSubPage(item.key)}>{item.label}</button>
      ))}
    </nav>
  );

  return (
    <div className="pb-24 text-[var(--text)] md:pb-0">
      {mobileSubNav}
      {topNotice && subPage !== "photo" && (
        <p className="border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--gold)]" aria-live="polite">{topNotice}</p>
      )}
      {subPage === "photo" && mapQuery.isPending && <p className="p-6 text-[var(--dim)]">正在摊开地图…</p>}
      {subPage === "photo" && mapQuery.error && (
        <div className="p-6">
          <p className="text-[#e07856]">地图数据没读出来。</p>
          <button type="button" onClick={() => mapQuery.refetch()}
            className="mt-3 rounded-lg bg-[var(--accent)] px-4 py-2 text-[var(--on-accent)]">重试</button>
        </div>
      )}
      {subPage === "photo" && mapQuery.data && (
        <div className="-mx-3 -mt-4 sm:-mx-5 md:-mb-12 md:-mt-6">
        <LeafletPhotoMap
          key={`${currentMap.id}-${assetsVersion}`}
          bookId={bookId}
          map={currentMap}
          features={features}
          stateChanges={stateChanges}
          timelinePoints={timelineQuery.data?.points ?? []}
          timelineLinks={timelineQuery.data?.links ?? []}
          chapter={chapter}
          maxChapter={maxChapter}
          onChapterChange={(n) => { setSelectedChapter(n); onSelectMap(null); }}
          mode={mode}
          onModeChange={setMode}
          onChanged={invalidate}
          usage={usageQuery.data?.usage ?? []}
        />
        </div>
      )}
      {subPage === "mapedit" && (
        <MapEditPage
          bookId={bookId}
          maps={maps}
          onOpenMap={(id) => { onSelectMap(id); onSubPage("photo"); }}
          onGoSandbox={() => onSubPage("sandbox")}
          onChanged={invalidate}
          setNotice={setTopNotice}
        />
      )}
      {subPage === "sandbox" && (<div className="-mx-3 -mt-4 sm:-mx-5 md:-mb-12 md:-mt-6"><SandboxMap bookId={bookId} /></div>)}
      {subPage === "places" && <GalleryPage kind="places" />}
      {subPage === "figures" && <GalleryPage kind="figures" />}
      {subPage === "sandboxmats" && <GalleryPage kind="sandboxmats" />}
      {subPage === "backup" && <BackupView bookId={bookId} maps={maps} onRestored={invalidate} />}
      {subPage === "guide" && <GuideView />}
      {subPage === "api" && <ApiView />}
    </div>
  );
}

/* ================= 地图编辑：普通页面，不用二维画布 ================= */
function MapEditPage({ bookId, maps, onOpenMap, onGoSandbox, onChanged, setNotice }: {
  bookId: number;
  maps: MapInfo[];
  onOpenMap: (id: number) => void;
  onGoSandbox: () => void;
  onChanged: () => void;
  setNotice: (msg: string) => void;
}) {
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<MapInfo["kind"]>("secret");
  const [renameDraft, setRenameDraft] = useState<Record<number, string>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [error, setError] = useState("");

  const createMut = useMutation({
    mutationFn: () => api.createMap({ bookId, name: newName.trim(), kind: newKind, description: "" }),
    onSuccess: (data) => {
      setNewName("");
      setError("");
      onChanged();
      setNotice(`已新建地图「${data.map.name}」，已追加到左边二级栏目，点它就能打开。`);
      onOpenMap(data.map.id);
    },
    onError: (e) => setError(`新建地图失败：${e instanceof Error ? e.message : "请重试"}`),
  });
  const renameMut = useMutation({
    mutationFn: (args: { mapId: number; name: string }) => api.renameMap(args),
    onSuccess: (data) => {
      setError("");
      onChanged();
      setNotice(`已改名为「${data.map.name}」，左边二级栏目同步更新。`);
    },
    onError: (e) => setError(`改名失败：${e instanceof Error ? e.message : "请重试"}`),
  });
  const deleteMut = useMutation({
    mutationFn: (mapId: number) => api.deleteMap({ mapId }),
    onSuccess: (data) => {
      setConfirmDeleteId(null);
      setError("");
      onChanged();
      setNotice(`已删除地图「${data.name}」，二级栏目同步去掉。`);
    },
    onError: (e) => setError(e instanceof Error ? e.message : "删除失败，请重试"),
  });

  const kindLabel = (k: MapInfo["kind"]) =>
    k === "world" ? "主世界" : k === "secret" ? "秘境" : k === "upper" ? "上层世界" : "自定义";

  return (
    <div className="px-3 py-4 md:px-5">
      <h1 className="font-serif-cn text-xl font-bold">地图编辑</h1>
      <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--dim)]">
        这里增删地图、给已有的地图改名。新增的地图会追加到左边「世界地图」二级栏目下面，
        名字就用这里填的，点它就能打开。沙盒地图不和这里深绑定：
        在这里建好地图后，去沙盒地图里新建一张同名沙盒即可。
      </p>
      <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="text-xs text-[var(--dim)]">新地图名字
          <input {...FIELDS.createMap.name} aria-label="新地图名字" value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="如：落霞秘境 / 大界域"
            className="mt-1 block w-64 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]" />
        </label>
        <label className="text-xs text-[var(--dim)]">类型
          <select aria-label="新地图类型" value={newKind}
            onChange={(e) => setNewKind(e.target.value as MapInfo["kind"])}
            className="mt-1 block rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-sm text-[var(--text)]">
            <option value="secret">秘境地图</option>
            <option value="upper">上层世界地图</option>
            <option value="custom">自定义地图</option>
            <option value="world">世界地图</option>
          </select>
        </label>
        <button type="button" disabled={!newName.trim() || createMut.isPending}
          onClick={() => createMut.mutate()}
          className="rounded-full bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--on-accent)] disabled:opacity-50">
          {createMut.isPending ? "创建中…" : "新增地图"}
        </button>
        <button type="button" onClick={onGoSandbox}
          className="rounded-full border border-[var(--border)] px-5 py-2 text-sm">
          去沙盒地图
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-[#e07856]">{error}</p>}
      <div className="mt-4">
        {maps.map((m) => {
          const draft = renameDraft[m.id] ?? m.name;
          const isWorld = m.kind === "world";
          return (
            <div key={m.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border)] py-3">
              <span className="font-serif-cn min-w-36 text-base font-black">{m.name}</span>
              <span className="text-xs text-[var(--dim)]">
                {kindLabel(m.kind)} · {m.featureCount} 个地点
                {isWorld ? " · 绑着小说地图时间线，不能删，可以改名" : ""}
              </span>
              <input aria-label={`给地图 ${m.name} 改名`} {...FIELDS.renameMap.name} value={draft}
                onChange={(e) => setRenameDraft((d) => ({ ...d, [m.id]: e.target.value }))}
                className="w-48 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-sm text-[var(--text)]" />
              <button type="button"
                disabled={!draft.trim() || draft.trim() === m.name || renameMut.isPending}
                onClick={() => renameMut.mutate({ mapId: m.id, name: draft.trim() })}
                className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm disabled:opacity-40">
                改名
              </button>
              <button type="button" onClick={() => onOpenMap(m.id)}
                className="rounded-full border border-[var(--gold)] px-4 py-1.5 text-sm text-[var(--gold)]">
                打开
              </button>
              {confirmDeleteId === m.id ? (
                <>
                  <button type="button" disabled={deleteMut.isPending}
                    onClick={() => deleteMut.mutate(m.id)}
                    className="rounded-full bg-[#8a2e1e] px-4 py-1.5 text-sm font-semibold text-white">
                    确认删除「{m.name}」
                  </button>
                  <button type="button" onClick={() => setConfirmDeleteId(null)}
                    className="rounded-full border border-[var(--border)] px-4 py-1.5 text-sm">取消</button>
                </>
              ) : (
                <button type="button" disabled={isWorld}
                  aria-label={isWorld ? `${m.name}是主世界，不能删除` : `删除地图 ${m.name}`}
                  onClick={() => setConfirmDeleteId(m.id)}
                  className="rounded-full border border-[#5a2e24] px-4 py-1.5 text-sm text-[#e07856] disabled:opacity-40">
                  删除
                </button>
              )}
            </div>
          );
        })}
      </div>
      <p className="mt-4 text-sm leading-6 text-[var(--dim)]">
        地图只从左边「世界地图」二级栏目切换，地图里面不放切换钮。
        删除地图会连带删它的地点、章节位置与连线；主世界不能删。
      </p>
    </div>
  );
}

/* ================= 素材纯展示页：地点图 / 人物图 / 沙盒构图素材 =================
   和法宝图鉴一个思想：素材网格陈列、上下滑动查看，没有任何操作功能，
   和二维画布一点关系都没有。有功能的是地图里面的地点图/人物图圆球。
   按素材归属注册表取材：地点图页=地点标记素材，沙盒构图素材页=SVG 素材。 */
function GalleryPage({ kind }: { kind: "places" | "figures" | "sandboxmats" }) {
  const [cat, setCat] = useState("全部");
  const [q, setQ] = useState("");
  const title = kind === "places" ? "地点图" : kind === "figures" ? "人物图" : "沙盒构图素材";
  const pool = useMemo(() => {
    if (kind === "places") return placeMarkerMaterials();
    if (kind === "sandboxmats") return sandboxSvgMaterials();
    return [];
  }, [kind]);
  const categories = useMemo(
    () => Array.from(new Set(pool.map((m) => m.cat))), [pool]);
  const list = pool.filter((m) =>
    (cat === "全部" || m.cat === cat)
    && (q.trim() === "" || m.name.includes(q) || m.region.includes(q) || m.desc.includes(q)));
  return (
    <div className="px-3 py-4 md:px-5">
      <h1 className="font-serif-cn text-xl font-bold">{title}</h1>
      <p className="mt-1 max-w-3xl text-sm leading-6 text-[var(--dim)]">
        {kind === "places"
          ? `共 ${pool.length} 张透明底地点图（含落霞专用），纯展示。相片地图只用地点图+人物图；沙盒地图里也能摆地点图辅助生成相片。真正放地点，用地图里面左侧的地点图圆球（编辑模式长按拖放）。`
          : kind === "figures"
            ? "人物标记图，纯展示。往地图上放人物，用地图里面左侧的人物图圆球（编辑章节长按拖放）。"
            : `共 ${pool.length} 种沙盒构图 SVG 素材（山、树、河、海等矢量母版），纯展示，只进沙盒地图画地图底，绝不进相片地图。往沙盒里摆素材，用沙盒地图里面的素材圆球。`}
      </p>
      {kind !== "figures" && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {["全部", ...categories].map((c) => (
            <button key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)}
              className={`rounded-full border px-3.5 py-1.5 text-sm ${cat === c
                ? "border-transparent bg-[var(--accent)] font-semibold text-[var(--on-accent)]"
                : "border-[var(--border)] text-[var(--dim)]"}`}>{c}</button>
          ))}
          <input aria-label={`搜索${title}素材`} placeholder="搜素材 / 地域…" value={q}
            onChange={(e) => setQ(e.target.value)}
            className="ml-auto w-44 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-sm" />
        </div>
      )}
      {kind === "figures" ? (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {FIGURE_KEYS.map((key) => (
            <figure key={key} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="flex h-56 items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[#22332a]">
                <img src={figureUrl(key)} alt={CHARACTER_LABEL[key]} loading="lazy"
                  className="max-h-52 object-contain" />
              </div>
              <figcaption className="pt-2 text-center">
                <b className="font-serif-cn">{CHARACTER_LABEL[key]}</b>
                <span className="ml-2 text-xs text-[var(--dim)]">{key === "hero" ? "主角" : "同伴"}</span>
              </figcaption>
            </figure>
          ))}
        </div>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          {list.map((m) => (
            <figure key={m.key} className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3">
              <div className="flex h-32 items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[#22332a]">
                <MaterialThumb mat={m} kind={kind === "places" ? "places" : "sandboxmats"} className="h-28 w-28 object-contain p-1" />
              </div>
              <figcaption className="pt-2 text-center">
                <b className="font-serif-cn">{m.name}</b>
                <span className="ml-2 text-xs text-[var(--dim)]">{m.cat} · {m.region}</span>
                <p className="mt-1 text-xs leading-5 text-[var(--dim)]">{m.desc}</p>
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {kind !== "figures" && list.length === 0 && (
        <p className="mt-6 text-sm text-[var(--dim)]">没有符合的素材，换个关键词试试。</p>
      )}
    </div>
  );
}

/* ================= 备份页（新数据模型 v3） =================
   点「备份」生成带时间戳的版本化备份，永不覆盖旧备份。覆盖现行结构：
   相片地图/地点/三态/章节位置/连线 + 沙盒地图及元素（含底图构图层散布锚点）
   + 素材归属清单 + 快照图/构图图副本。恢复只动地图与沙盒表，
   不误伤章节正文、Markdown 文档、人物图鉴与图片登记。 */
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
      const compositionImages: { sandboxId: number; index: number; image: string }[] = [];
      const sandboxList = (await api.getSandboxMaps({ bookId })).sandboxes;
      for (const sb of sandboxList) {
        if (!sb.compositionSavedAt) continue;
        const detail = await api.getSandboxMap({ sandboxId: sb.id });
        for (let i = 0; i < detail.compositionImageUrls.length; i++) {
          const url = detail.compositionImageUrls[i];
          if (url) compositionImages.push({ sandboxId: sb.id, index: i, image: await urlToDataUrl(url) });
        }
      }
      const clientManifest = {
        materialOwnership: {
          placeMarkers: placeMarkerMaterials().map((m) => m.key),
          sandboxSvg: sandboxSvgMaterials().map((m) => m.key),
          figures: [...FIGURE_KEYS],
          note: "相片地图只用地点图+人物图；沙盒两种都能摆，元素标 materialKind 归属",
        },
        composition: {
          scatter: METADATA_SCATTER_COUNT, anchors: METADATA_ANCHOR_COUNT,
          note: "九宫格底图构图层随主世界沙盒 composition 走，本清单只记计数",
        },
        aiImages: [
          ...Object.entries(PLATE_URLS).map(([k, url]) => ({ kind: "地形相片", name: k, ref: url })),
          ...Object.entries(SPRITES).map(([k, v]) => ({ kind: "地点图", name: k, ref: v.big })),
          ...Object.entries(FIGURES).map(([k, v]) => ({ kind: "人物图", name: `${k} ${v.name}`, ref: v.url })),
        ],
        guide: GUIDE_MD,
        api: API_MD,
        distance: {
          markdown: "距离与境界（公里制）正文在书的设定区「世界尺度与距离」；此处只备份测距速度表与锚点。",
          speeds: SPEEDS.map((sp) => ({ name: sp.name, speed: sp.speedLabel })),
          anchors: ANCHOR_PAIRS.map(([a, b, note]) => ({ a, b, note })),
        },
        mapList: maps.map((m) => ({ id: m.id, name: m.name, kind: m.kind })),
        sandboxList: sandboxList.map((sb) => ({
          id: sb.id, name: sb.name, baseKind: sb.baseKind, elementCount: sb.elementCount,
          composition: sb.composition.counts,
        })),
      };
      const data = await api.createBackup({ bookId,
        label: "", clientManifest: JSON.stringify(clientManifest), snapshotImages: [] });
      for (const img of snapshotImages) {
        await api.addBackupSnapshotImage({ backupId: data.id, ...img });
      }
      for (const img of compositionImages) {
        await api.addBackupCompositionImage({ backupId: data.id, ...img });
      }
      invalidateBackups();
      setNotice(`备份完成（第 ${data.id} 份，${new Date(data.createdAt).toLocaleString("zh-CN", { hour12: false })}）：相片地图+沙盒地图+素材归属+快照/构图图副本，旧备份原样保留。`);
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
      const composition = [];
      for (const s of data.compositionUrls) {
        composition.push({ sandboxId: s.sandboxId, index: s.index, image: await urlToDataUrl(s.url) });
      }
      payload.compositionImageData = composition;
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `世界地图备份-${id}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
      setNotice(`第 ${id} 份备份包已下载（含快照图与沙盒构图图数据）。`);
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
      const compTotals = new Map<number, number>();
      for (const s of data.compositionUrls) compTotals.set(s.sandboxId, (compTotals.get(s.sandboxId) ?? 0) + 1);
      for (const s of data.compositionUrls) {
        await api.saveSandboxCompositionCell({ sandboxId: s.sandboxId, index: s.index,
          total: compTotals.get(s.sandboxId) ?? 1, image: await urlToDataUrl(s.url) });
      }
      setConfirmRestore(null);
      onRestored();
      queryClient.invalidateQueries({ queryKey: ["snapshot"] });
      queryClient.invalidateQueries({ queryKey: ["sandbox-maps", bookId] });
      queryClient.invalidateQueries({ queryKey: ["sandbox-map"] });
      setNotice(`已恢复到第 ${id} 份备份：${data.restored.maps} 张相片地图、${data.restored.features} 个地点、${data.restored.chapterPoints} 个人物位置、${data.restored.chapterLinks} 条连线、${data.restored.sandboxes} 张沙盒地图（${data.restored.sandboxElements} 个元素），快照图与构图图已写回；章节正文、Markdown 文档、人物图鉴与图片登记未动。`);
    } catch (e) {
      setNotice(`恢复失败：${e instanceof Error ? e.message : "未知错误"}，现有数据请检查后再试。`);
    } finally { setBusy(""); }
  };

  const deleteMut = useMutation({
    mutationFn: (id: number) => api.deleteBackup({ id }),
    onSuccess: () => { setConfirmDelete(null); invalidateBackups(); setNotice("这份备份已删除，当前相片地图与沙盒数据不受影响。"); },
    onError: (e) => setNotice(`删除备份失败：${e instanceof Error ? e.message : "未知错误"}`),
  });

  const backups = backupsQuery.data?.backups ?? [];
  return (
    <div className="px-3 md:px-5 py-4 max-w-3xl">
      <h1 className="font-serif text-xl font-bold">备份</h1>
      <p className="text-sm text-[var(--dim)] mt-1.5 leading-6">
        点「备份」按现行数据模型生成一份带时间戳的版本化备份，<b className="text-[var(--text)]">永不覆盖旧备份</b>。
        书是动态写的，相片地图与沙盒地图以后怎么变，新备份都会自动把当时的全部内容收进去。
        恢复只动地图与沙盒，不误伤章节正文、Markdown 文档、人物图鉴与图片登记。
      </p>
      <section className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4" aria-label="备份内容清单">
        <h2 className="font-serif font-bold">每份备份包含</h2>
        <ol className="text-sm leading-7 text-[#d8d0ba] mt-2 list-decimal pl-5">
          <li>相片地图：全部地图、地点与三态、逐章三态变化、每章人物位置与连线</li>
          <li>沙盒地图：每张沙盒的底图构图层（主世界九宫格 {METADATA_SCATTER_COUNT} 条散布、{METADATA_ANCHOR_COUNT} 个边界锚点）与可编辑元素（标素材归属）</li>
          <li>素材归属清单：{placeMarkerMaterials().length} 个地点图素材、{sandboxSvgMaterials().length} 个沙盒构图 SVG 素材、人物图及落点规则</li>
          <li>快照图与沙盒构图图副本（刷新保存的干净构图分格图）</li>
          <li>AI 生成图片引用清单、方案/API 说明、距离设定摘要、备份清单与数量校验</li>
        </ol>
        <button type="button" onClick={doBackup} disabled={busy !== ""}
          className="mt-3 rounded-lg bg-[var(--gold)] text-black font-bold px-5 py-2.5 disabled:opacity-60">
          {busy === "backup" ? "备份中…" : "💾 备份"}
        </button>
        <span className="ml-3 text-xs text-[var(--dim)]">当前 {maps.length} 张相片地图：{maps.map((m) => m.name).join("、") || "读取中"}</span>
      </section>
      {notice && <p className="mt-3 text-sm text-[var(--gold)]" aria-live="polite">{notice}</p>}
      <h2 className="font-serif text-lg font-bold mt-6">备份列表（{backups.length} 份）</h2>
      {backupsQuery.isPending && <p className="text-sm text-[var(--dim)] mt-2">正在读取备份列表…</p>}
      {backups.length === 0 && !backupsQuery.isPending && (
        <p className="text-sm text-[var(--dim)] mt-2">还没有备份。点上面的「备份」生成第一份。</p>)}
      <div className="flex flex-col gap-2.5 mt-3">
        {backups.map((b) => {
          let manifest: { counts?: Record<string, number>; checklist?: string[]; mapNames?: string[]; sandboxNames?: string[] } = {};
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
                  {c.maps ?? "?"} 相片地图 · {c.features ?? "?"} 地点 · {c.sandboxes ?? 0} 沙盒 · {c.sandboxElements ?? 0} 沙盒元素
                  · 散布 {c.compositionScatter ?? 0} · 锚点 {c.compositionAnchors ?? 0}
                  · {c.snapshotImages ?? 0} 张快照图 · {c.compositionImages ?? 0} 张构图图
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
                      {busy === `rs-${b.id}` ? "恢复中…" : "确认恢复（覆盖当前地图与沙盒）"}</button>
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
                  <p>相片地图：{(manifest.mapNames ?? []).join("、") || "—"}；沙盒地图：{(manifest.sandboxNames ?? []).join("、") || "—"}</p>
                  <p>数量校验：地点 {c.features ?? "?"} · 人物位置 {c.chapterPoints ?? "?"} · 连线 {c.chapterLinks ?? 0} · 三态变化 {c.stateChanges ?? "?"}
                    · 沙盒 {c.sandboxes ?? 0} 张 / 元素 {c.sandboxElements ?? 0} 个 · 构图散布 {c.compositionScatter ?? 0} 条、锚点 {c.compositionAnchors ?? 0} 个
                    · 快照图 {c.snapshotImages ?? 0} · 构图图 {c.compositionImages ?? 0}
                    · 地点图素材 {c.placeMarkers ?? "?"} · SVG 构图素材 {c.sandboxSvgMaterials ?? "?"}</p>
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