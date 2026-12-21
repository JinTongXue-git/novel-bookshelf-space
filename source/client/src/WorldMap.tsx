import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { dstr } from "./lib";
import { Empty, ImagePicker, btnCls, inputCls, primaryBtnCls, useMut, type ImageValue } from "./ui";

const FIELDS = actionFields<typeof Actions>();

/**
 * 通用世界地图（干净书架版）：多地图、地点三态（去过/听闻/未知）、章节人物
 * 位置与连线、SVG 快照查看、版本化备份。地图底图、地点素材定义、SVG 元数据
 * 全部是服务端数据（kind=map_asset），随书包导出导入，客户端不写死任何
 * 一本书的地点、人物或底图。没有地图时为空，由用户/AI 用 createMap 新建。
 */

type MapData = ApiResponse<typeof api, "getMap">;
type Feature = MapData["features"][number];
type State = "lit" | "rumor" | "dark";
const RANK: Record<State, number> = { dark: 0, rumor: 1, lit: 2 };
const KIND_LABEL: Record<string, string> = { world: "主世界", secret: "秘境", upper: "上层世界", custom: "自定义" };
const ROLE_LABEL: Record<string, string> = { base_plate: "地图底图", material_def: "地点素材", svg_meta: "SVG 元数据" };

function effState(f: Feature, changes: MapData["stateChanges"], chapter: number): State {
  let s: State = f.state === "dark" ? (chapter >= f.chapter ? "lit" : "dark")
    : f.state === "rumor" ? (chapter >= f.chapter ? "rumor" : "dark")
    : chapter >= f.chapter ? "lit" : "rumor";
  for (const c of changes) {
    if (c.featureId === f.id && c.chapter <= chapter && RANK[c.state] > RANK[s]) s = c.state;
  }
  return s;
}

export function WorldMap({ bookId }: { bookId: number }) {
  const qc = useQueryClient();
    const mapsQuery = useQuery({ queryKey: ["maps", bookId], queryFn: () => api.getMaps({ bookId }) });
  const assetsQuery = useQuery({ queryKey: ["map-assets", bookId], queryFn: () => api.listMapAssets({ bookId }) });
  const backupsQuery = useQuery({ queryKey: ["map-backups", bookId], queryFn: () => api.listBackups({ bookId }) });
  const maps = mapsQuery.data?.maps ?? [];
  const [mapId, setMapId] = useState<number | null>(null);
  const activeMapId = mapId != null && maps.some((m) => m.id === mapId) ? mapId : (maps[0]?.id ?? null);
  const mapQuery = useQuery({
    queryKey: ["map", activeMapId],
    queryFn: () => api.getMap({ mapId: activeMapId as number }),
    enabled: activeMapId != null,
  });
  const snapshotQuery = useQuery({
    queryKey: ["map-snapshot", activeMapId],
    queryFn: () => api.getSnapshot({ mapId: activeMapId as number }),
    enabled: activeMapId != null,
  });
  const data = mapQuery.data;
  const assets = assetsQuery.data?.assets ?? [];
  const basePlate = assets.find((a) => dstr(a, "role") === "base_plate" && Number(a.data.mapId) === activeMapId);

  const [chapter, setChapter] = useState(1);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newMapName, setNewMapName] = useState("");
  const [newMapKind, setNewMapKind] = useState<"world" | "secret" | "upper" | "custom">("world");
  const [pointCharacter, setPointCharacter] = useState("hero");
  const [pointFeatureId, setPointFeatureId] = useState<number | "">("");
  const [linkFrom, setLinkFrom] = useState<number | "">("");
  const [linkTo, setLinkTo] = useState<number | "">("");
  const [assetTitle, setAssetTitle] = useState("");
  const [assetRole, setAssetRole] = useState("material_def");
  const [assetImage, setAssetImage] = useState<ImageValue>({ key: null, url: null });
  const [assetMeta, setAssetMeta] = useState("");
  const [confirmReset, setConfirmReset] = useState(false);
  const [confirmRestore, setConfirmRestore] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ id: number; moved: boolean } | null>(null);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["maps", bookId] });
    void qc.invalidateQueries({ queryKey: ["map", activeMapId] });
    void qc.invalidateQueries({ queryKey: ["map-assets", bookId] });
    void qc.invalidateQueries({ queryKey: ["map-backups", bookId] });
  };
  const createMap = useMut(
    () => api.createMap({ bookId, name: newMapName.trim(), kind: newMapKind, description: "" }),
    { success: "地图已新建", onSuccess: (res) => { setMapId(res.map.id); setNewMapName(""); refresh(); } },
  );
  const createFeature = useMut(
    () => api.createFeature({
      mapId: activeMapId as number, material: "", name: "新地点",
      x: 500, y: 375, scale: 1, flip: false, state: "rumor", chapter,
      faction: "", note: "", zOrder: 0,
    }),
    { success: "地点已添加，拖动它到合适位置再改名", onSuccess: (res) => { setSelectedId(res.feature.id); refresh(); } },
  );
  const updateFeature = useMut(
    (args: { id: number; patch: Record<string, unknown> }) =>
      api.updateFeature({ id: args.id, patch: args.patch as never }),
    { onSuccess: refresh },
  );
  const deleteFeature = useMut((id: number) => api.deleteFeature({ id }), {
    success: "地点已删除", onSuccess: () => { setSelectedId(null); refresh(); },
  });
  const setPoint = useMut(
    () => api.setChapterCharacterPosition({
      mapId: activeMapId as number, chapter, character: pointCharacter.trim() || "hero",
      featureId: pointFeatureId === "" ? undefined : pointFeatureId, note: "",
    }),
    { success: "人物位置已记录", onSuccess: refresh },
  );
  const createLink = useMut(
    () => api.createChapterLink({
      mapId: activeMapId as number, chapter,
      fromFeatureId: linkFrom as number, toFeatureId: linkTo as number, label: "",
    }),
    { success: "连线已添加", onSuccess: refresh },
  );
  const deleteLink = useMut((id: number) => api.deleteChapterLink({ id }), {
    success: "连线已删除", onSuccess: refresh,
  });
  const createAsset = useMut(
    () => api.createEntity({
      bookId, kind: "map_asset", title: assetTitle.trim() || ROLE_LABEL[assetRole] || "地图素材",
      category: assetRole, status: "", body: assetMeta, tags: "", sortOrder: 0,
      data: { role: assetRole, mapId: activeMapId, svgMeta: assetMeta },
      imageKey: assetImage.key,
    }),
    {
      success: "素材定义已存入服务端，随书包迁移",
      onSuccess: () => { setAssetTitle(""); setAssetMeta(""); setAssetImage({ key: null, url: null }); refresh(); },
    },
  );
  const deleteAsset = useMut((id: number) => api.deleteEntity({ id }), {
    success: "素材定义已删除", onSuccess: refresh,
  });
  const createBackup = useMut(
    () => api.createBackup({ bookId, label: "", clientManifest: "{}", snapshotImages: [] }),
    { success: "地图备份已生成", onSuccess: refresh },
  );
  const restoreBackup = useMut((id: number) => api.restoreBackup({ id }), {
    success: "已恢复到该备份", onSuccess: refresh,
  });
  const deleteBackup = useMut((id: number) => api.deleteBackup({ id }), {
    success: "备份已删除", onSuccess: refresh,
  });
  const resetMap = useMut(() => api.resetMap({ mapId: activeMapId as number }), {
    success: "地图已清空", onSuccess: () => { setSelectedId(null); refresh(); },
  });

  const bounds = useMemo(() => {
    const feats = data?.features ?? [];
    if (!feats.length) return { minX: 0, minY: 0, w: 1000, h: 750 };
    const xs = feats.map((f) => f.x), ys = feats.map((f) => f.y);
    const minX = Math.min(...xs), maxX = Math.max(...xs);
    const minY = Math.min(...ys), maxY = Math.max(...ys);
    const padX = Math.max((maxX - minX) * 0.12, 60), padY = Math.max((maxY - minY) * 0.12, 60);
    return { minX: minX - padX, minY: minY - padY, w: maxX - minX + padX * 2, h: maxY - minY + padY * 2 };
  }, [data]);

  const selected = data?.features.find((f) => f.id === selectedId) ?? null;
  const chapterPoints = (data?.chapterPoints ?? []).filter((p) => p.chapter <= chapter);
  const latestPoints = useMemo(() => {
    const byChar = new Map<string, (typeof chapterPoints)[number]>();
    for (const p of chapterPoints) byChar.set(p.character, p);
    return [...byChar.values()];
  }, [chapterPoints]);
  const chapterLinks = (data?.chapterLinks ?? []).filter((l) => l.chapter === chapter);
  const maxChapter = Math.max(1, ...(data?.chapters.map((c) => c.chapter) ?? [1]),
    ...(data?.chapterPoints.map((p) => p.chapter) ?? [1]));

  function svgPoint(evt: React.PointerEvent): { x: number; y: number } | null {
    const svg = svgRef.current;
    if (!svg) return null;
    const rect = svg.getBoundingClientRect();
    return {
      x: bounds.minX + ((evt.clientX - rect.left) / rect.width) * bounds.w,
      y: bounds.minY + ((evt.clientY - rect.top) / rect.height) * bounds.h,
    };
  }

  if (mapsQuery.isPending) return <p className="py-16 text-center text-[var(--dim)]">正在打开世界地图…</p>;
  if (mapsQuery.error) {
    return (
      <div className="py-16 text-center">
        <p className="text-[var(--dim)]">地图没打开：{mapsQuery.error.message}</p>
        <button type="button" className={`${btnCls} mt-4`} onClick={() => void mapsQuery.refetch()}>重试</button>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {maps.map((m) => (
          <button
            key={m.id} type="button" aria-pressed={m.id === activeMapId}
            className={`rounded-full border px-3 py-1.5 text-sm ${m.id === activeMapId
              ? "border-[var(--gold)] bg-[var(--gold-soft)] font-semibold text-[var(--gold)]"
              : "border-[var(--border-2)] bg-[var(--surface)] text-[var(--dim)]"}`}
            onClick={() => { setMapId(m.id); setSelectedId(null); }}
          >
            {m.name}（{KIND_LABEL[m.kind] ?? m.kind} · {m.featureCount} 地点）
          </button>
        ))}
        <input {...FIELDS.createMap.name} aria-label="新地图名称" className={inputCls} style={{ width: "9rem" }} placeholder="新地图名" value={newMapName}
          onChange={(e) => setNewMapName(e.target.value)} />
        <select aria-label="新地图类型" className={inputCls} style={{ width: "auto" }} value={newMapKind}
          onChange={(e) => setNewMapKind(e.target.value as typeof newMapKind)}>
          <option value="world">主世界</option><option value="secret">秘境</option>
          <option value="upper">上层世界</option><option value="custom">自定义</option>
        </select>
        <button type="button" className={btnCls} disabled={!newMapName.trim() || createMap.isPending}
          onClick={() => createMap.mutate(undefined as never)}>＋ 新建地图</button>
      </div>

      {activeMapId == null ? (
        <Empty text="这本书还没有地图。软件不预置任何地点——新建一张主世界地图，或导入带地图的书数据包。" />
      ) : (
        <>
          <div className="mb-2 flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-sm text-[var(--dim)]">
              第 {chapter} 章视角
              <input aria-label="章节视角" type="range" min={1} max={Math.max(maxChapter, chapter)} value={chapter}
                onChange={(e) => setChapter(Number(e.target.value))} />
            </label>
            <span className="text-xs text-[var(--faint)]">亮色=去过 · 灰蒙=听闻 · 问号=未知（主角认知）</span>
            <button type="button" className={`${btnCls} ml-auto`} onClick={() => createFeature.mutate(undefined as never)}>
              ＋ 添加地点
            </button>
            <button type="button" className={btnCls} aria-label="清空地图"
              onClick={() => { if (confirmReset) { resetMap.mutate(undefined as never); setConfirmReset(false); } else setConfirmReset(true); }}>
              {confirmReset ? "确认清空全部地点/连线？" : "清空地图"}
            </button>
          </div>

          <svg
            ref={svgRef} role="img" aria-label="世界地图画布"
            viewBox={`${bounds.minX} ${bounds.minY} ${bounds.w} ${bounds.h}`}
            className="aspect-[4/3] w-full touch-none rounded-xl border border-[var(--border)] bg-[var(--bg-2)]"
            onPointerMove={(evt) => {
              const drag = dragRef.current;
              if (!drag) return;
              const pt = svgPoint(evt);
              if (!pt) return;
              drag.moved = true;
              updateFeature.mutate({ id: drag.id, patch: { x: Math.round(pt.x), y: Math.round(pt.y) } });
            }}
            onPointerUp={() => { dragRef.current = null; }}
          >
            {basePlate?.imageUrl ? (
              <image href={basePlate.imageUrl} x={bounds.minX} y={bounds.minY} width={bounds.w} height={bounds.h}
                preserveAspectRatio="xMidYMid slice" opacity={0.9} />
            ) : null}
            {(data?.chapterLinks ?? []).filter((l) => l.chapter <= chapter).map((l) => {
              const a = data?.features.find((f) => f.id === l.fromFeatureId);
              const b = data?.features.find((f) => f.id === l.toFeatureId);
              if (!a || !b) return null;
              return <line key={l.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
                stroke="var(--accent)" strokeWidth={bounds.w / 400} strokeDasharray="6 5" opacity={0.75} />;
            })}
            {(data?.features ?? []).map((f) => {
              const st = effState(f, data?.stateChanges ?? [], chapter);
              const r = bounds.w / 90;
              return (
                <g key={f.id} opacity={st === "dark" ? 0.45 : st === "rumor" ? 0.7 : 1}
                  onPointerDown={(evt) => { setSelectedId(f.id); dragRef.current = { id: f.id, moved: false }; evt.preventDefault(); }}
                  style={{ cursor: "grab" }}>
                  <circle cx={f.x} cy={f.y} r={r}
                    fill={f.id === selectedId ? "var(--accent)" : st === "lit" ? "var(--gold)" : "var(--dim)"}
                    stroke="var(--surface)" strokeWidth={r / 4} />
                  <text x={f.x} y={f.y - r * 1.5} textAnchor="middle" fontSize={bounds.w / 42}
                    fill="var(--text)" fontWeight={st === "lit" ? 700 : 400}>
                    {st === "dark" ? "？" : f.name || "未命名"}
                  </text>
                </g>
              );
            })}
            {latestPoints.map((p) => {
              const f = p.featureId != null ? data?.features.find((x) => x.id === p.featureId) : undefined;
              const x = f ? f.x : p.x, y = f ? f.y : p.y;
              return (
                <g key={p.id}>
                  <circle cx={x} cy={y + bounds.w / 55} r={bounds.w / 130} fill="var(--accent)" />
                  <text x={x} y={y + bounds.w / 32} textAnchor="middle" fontSize={bounds.w / 55} fill="var(--accent)">
                    {p.character === "hero" ? "主角" : p.character}
                  </text>
                </g>
              );
            })}
          </svg>

          {selected ? (
            <div className="mt-3 grid gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:grid-cols-3">
              <label className="text-sm text-[var(--dim)]">地点名
                <input aria-label="地点名" className={inputCls} defaultValue={selected.name} key={`n${selected.id}`}
                  onBlur={(e) => updateFeature.mutate({ id: selected.id, patch: { name: e.target.value } })} />
              </label>
              <label className="text-sm text-[var(--dim)]">三态
                <select aria-label="地点三态" className={inputCls} value={selected.state}
                  onChange={(e) => updateFeature.mutate({ id: selected.id, patch: { state: e.target.value } })}>
                  <option value="lit">去过</option><option value="rumor">听闻</option><option value="dark">未知</option>
                </select>
              </label>
              <label className="text-sm text-[var(--dim)]">达到该状态的章号
                <input aria-label="地点章号" type="number" min={1} className={inputCls} defaultValue={selected.chapter}
                  key={`c${selected.id}`}
                  onBlur={(e) => updateFeature.mutate({ id: selected.id, patch: { chapter: Number(e.target.value) || 1 } })} />
              </label>
              <label className="text-sm text-[var(--dim)]">势力
                <input aria-label="地点势力" className={inputCls} defaultValue={selected.faction} key={`f${selected.id}`}
                  onBlur={(e) => updateFeature.mutate({ id: selected.id, patch: { faction: e.target.value } })} />
              </label>
              <label className="text-sm text-[var(--dim)]">素材 key（地点图）
                <input aria-label="地点素材 key" className={inputCls} defaultValue={selected.material} key={`m${selected.id}`}
                  onBlur={(e) => updateFeature.mutate({ id: selected.id, patch: { material: e.target.value } })} />
              </label>
              <label className="text-sm text-[var(--dim)]">备注
                <input aria-label="地点备注" className={inputCls} defaultValue={selected.note} key={`t${selected.id}`}
                  onBlur={(e) => updateFeature.mutate({ id: selected.id, patch: { note: e.target.value } })} />
              </label>
              <div className="flex items-end gap-2">
                <span className="text-xs text-[var(--faint)]">坐标 {Math.round(selected.x)}, {Math.round(selected.y)}（拖动圆点移动）</span>
                <button type="button" className={btnCls} onClick={() => deleteFeature.mutate(selected.id)}>删除地点</button>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-sm text-[var(--faint)]">点一个地点编辑它；共 {data?.features.length ?? 0} 个地点。</p>
          )}

          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3" aria-label="章节位置与连线">
              <h3 className="mb-2 font-semibold">第 {chapter} 章位置与连线</h3>
              <div className="flex flex-wrap gap-2">
                <input {...FIELDS.setChapterCharacterPosition.character} aria-label="人物标识" className={inputCls} style={{ width: "7rem" }} value={pointCharacter}
                  onChange={(e) => setPointCharacter(e.target.value)} placeholder="hero=主角" />
                <select aria-label="人物所在地点" className={inputCls} value={pointFeatureId}
                  onChange={(e) => setPointFeatureId(e.target.value === "" ? "" : Number(e.target.value))}>
                  <option value="">选地点</option>
                  {(data?.features ?? []).map((f) => <option key={f.id} value={f.id}>{f.name || `#${f.id}`}</option>)}
                </select>
                <button type="button" className={btnCls} disabled={pointFeatureId === ""}
                  onClick={() => setPoint.mutate(undefined as never)}>记录位置</button>
              </div>
              <ul className="mt-2 space-y-1 text-sm text-[var(--dim)]">
                {latestPoints.map((p) => (
                  <li key={p.id}>{p.character === "hero" ? "主角" : p.character} 在 {p.featureName || "途中"}（第 {p.chapter} 章起）</li>
                ))}
                {latestPoints.length === 0 ? <li>本章还没有人物位置记录。</li> : null}
              </ul>
              <div className="mt-3 flex flex-wrap gap-2">
                <select aria-label="连线起点" className={inputCls} value={linkFrom}
                  onChange={(e) => setLinkFrom(e.target.value === "" ? "" : Number(e.target.value))}>
                  <option value="">起点</option>
                  {(data?.features ?? []).map((f) => <option key={f.id} value={f.id}>{f.name || `#${f.id}`}</option>)}
                </select>
                <select aria-label="连线终点" className={inputCls} value={linkTo}
                  onChange={(e) => setLinkTo(e.target.value === "" ? "" : Number(e.target.value))}>
                  <option value="">终点</option>
                  {(data?.features ?? []).map((f) => <option key={f.id} value={f.id}>{f.name || `#${f.id}`}</option>)}
                </select>
                <button type="button" className={btnCls} disabled={linkFrom === "" || linkTo === "" || linkFrom === linkTo}
                  onClick={() => createLink.mutate(undefined as never)}>添加连线</button>
              </div>
              <ul className="mt-2 space-y-1 text-sm text-[var(--dim)]">
                {chapterLinks.map((l) => (
                  <li key={l.id} className="flex items-center gap-2">
                    {l.fromName} → {l.toName}{l.label ? `（${l.label}）` : ""}
                    <button type="button" className={btnCls} aria-label={`删除连线 ${l.fromName} 到 ${l.toName}`}
                      onClick={() => deleteLink.mutate(l.id)}>删</button>
                  </li>
                ))}
                {chapterLinks.length === 0 ? <li>本章还没有连线。</li> : null}
              </ul>
            </section>

            <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3" aria-label="地图素材库">
              <h3 className="mb-1 font-semibold">地图素材库（服务端数据，随书包迁移）</h3>
              <p className="mb-2 text-xs text-[var(--faint)]">
                地图底图、地点素材定义、SVG 元数据（散布/锚点）都存这里，不写死在软件里。
              </p>
              <ul className="mb-3 space-y-1.5 text-sm">
                {assets.map((a) => (
                  <li key={a.id} className="flex items-center gap-2">
                    {a.imageThumbUrl || a.imageUrl ? (
                      <img src={a.imageThumbUrl ?? a.imageUrl ?? ""} alt={a.title} className="h-8 w-8 rounded object-cover" />
                    ) : null}
                    <span className="min-w-0 flex-1 truncate">
                      {a.title} <span className="text-xs text-[var(--faint)]">{ROLE_LABEL[dstr(a, "role")] ?? dstr(a, "role")}</span>
                    </span>
                    <button type="button" className={btnCls} aria-label={`删除素材 ${a.title}`}
                      onClick={() => deleteAsset.mutate(a.id)}>删</button>
                  </li>
                ))}
                {assets.length === 0 ? <li className="text-[var(--faint)]">还没有素材定义。</li> : null}
              </ul>
              <div className="grid gap-2">
                <div className="flex flex-wrap gap-2">
                  <input {...FIELDS.createEntity.title} aria-label="素材名称" className={`${inputCls} flex-1`} placeholder="素材名称" value={assetTitle}
                    onChange={(e) => setAssetTitle(e.target.value)} />
                  <select aria-label="素材角色" className={inputCls} value={assetRole}
                    onChange={(e) => setAssetRole(e.target.value)}>
                    <option value="base_plate">地图底图（当前地图）</option>
                    <option value="material_def">地点素材</option>
                    <option value="svg_meta">SVG 元数据</option>
                  </select>
                </div>
                <ImagePicker label="素材图片" value={assetImage} onChange={setAssetImage}
                  orientation="landscape" aspect="aspect-[4/3]" genPlaceholder="描述底图/素材画面" />
                <textarea {...FIELDS.createEntity.body} aria-label="SVG 元数据 JSON" className={inputCls} rows={3} value={assetMeta}
                  placeholder="SVG 元数据 / 说明（JSON 或文字，如散布规则、锚点坐标）"
                  onChange={(e) => setAssetMeta(e.target.value)} />
                <button type="button" className={primaryBtnCls} disabled={createAsset.isPending}
                  onClick={() => createAsset.mutate(undefined as never)}>存入素材库</button>
              </div>
            </section>
          </div>

          <section className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3" aria-label="快照与备份">
            <h3 className="mb-2 font-semibold">SVG 快照与地图备份</h3>
            {snapshotQuery.data?.urls.length ? (
              <div className="mb-3 grid grid-cols-3 gap-1">
                {snapshotQuery.data.urls.map((u, i) => (
                  <img key={i} src={u} alt={`地图快照第 ${i + 1} 格`} className="w-full rounded" />
                ))}
                <p className="col-span-3 text-xs text-[var(--faint)]">快照保存于 {snapshotQuery.data.savedAt}</p>
              </div>
            ) : (
              <p className="mb-3 text-sm text-[var(--faint)]">这张地图还没有保存过快照（快照随书包一起导出导入）。</p>
            )}
            <button type="button" className={btnCls} onClick={() => createBackup.mutate(undefined as never)}>
              生成地图备份
            </button>
            <ul className="mt-2 space-y-1.5 text-sm text-[var(--dim)]">
              {(backupsQuery.data?.backups ?? []).map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-2">
                  <span className="flex-1">{b.label || "地图备份"} · {new Date(b.createdAt).toLocaleString()}</span>
                  <button type="button" className={btnCls} aria-label={`恢复备份 ${b.id}`}
                    onClick={() => { if (confirmRestore === b.id) { restoreBackup.mutate(b.id); setConfirmRestore(null); } else setConfirmRestore(b.id); }}>
                    {confirmRestore === b.id ? "确认覆盖当前地图？" : "恢复"}
                  </button>
                  <button type="button" className={btnCls} aria-label={`删除备份 ${b.id}`}
                    onClick={() => deleteBackup.mutate(b.id)}>删除</button>
                </li>
              ))}
              {(backupsQuery.data?.backups.length ?? 0) === 0 ? <li>还没有备份。</li> : null}
            </ul>
          </section>
          <p className="mt-2 text-xs text-[var(--faint)]">
            当前三态统计：去过 {(data?.features ?? []).filter((f) => effState(f, data?.stateChanges ?? [], chapter) === "lit").length} ·
            听闻 {(data?.features ?? []).filter((f) => effState(f, data?.stateChanges ?? [], chapter) === "rumor").length} ·
            未知 {(data?.features ?? []).filter((f) => effState(f, data?.stateChanges ?? [], chapter) === "dark").length}
          </p>
        </>
      )}
    </div>
  );
}
