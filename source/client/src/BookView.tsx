// 书内页：左边栏（模块导航，Wong 定版不要乱动）+ 右侧模块分发。
// 模块：总览/设定/人物/关系图/世界地图/大纲/章节/伏笔/时间线/图鉴/素材/审稿/发布/API 目录。
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import {
MATERIAL_CATEGORIES, MODULES,
PUBLISH_CATEGORIES, REVIEW_STATUSES,
chapterHeading, chapterNo, dnum, dstr, entityArchived, entityPayload, fmtDate, fmtWords,
sortedChapters,
type Book, type Entity, type ModuleKey,
} from "./lib";
import {
ConfirmModal, Empty, SectionTitle, SmartImg, btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast,
} from "./ui";
import { EntityEditor, type EntityDraft, type FieldSpec } from "./editor";
import { BookEditor } from "./Bookshelf";
import { CharactersModule } from "./Characters";
import { WorldMapMerged, type MapSubPage } from "./map/WorldMapMerged";
import { RelationshipGraph } from "./RelationshipGraph";
import { AtlasModule } from "./Atlas";
import { ApiCatalogModule } from "./ApiCatalog";
import { defaultCoverSet } from "./art";
import { bookCoverSet, entityImageSet } from "./images";
import { ReaderModule } from "./Reader";
import { ForeshadowDocs, OutlineDocs, SettingsDocs, TimelineDocs, isDocOf } from "./MarkdownDocs";
import { exportBookPackageZip } from "./bookPackage";

/* ---------- generic module list ---------- */

interface ModuleConfig {
  kind: string;
  addLabel: string;
  emptyText: string;
  fields: FieldSpec[];
  defaults?: Partial<EntityDraft>;
  transform?: (d: EntityDraft) => EntityDraft;
  image?: { label: string; orientation?: "square" | "landscape" | "portrait"; genPlaceholder: string; aspect?: string };
  searchPlaceholder?: string;
  searchKeys?: (e: Entity) => string;
  filterOptions?: { label: string; values: string[]; get: (e: Entity) => string };
  renderMeta?: (e: Entity) => ReactNode;
  alert?: (e: Entity) => string | null;
  quickActions?: (e: Entity, act: (patch: Partial<Entity> & { data?: Record<string, unknown> }) => void) => ReactNode;
}

function GenericModule({ bookId, items, config, layout }: { bookId: number; items: Entity[]; config: ModuleConfig; layout?: "list" | "masonry" }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("全部");
  const [editing, setEditing] = useState<Entity | null | "new">(null);
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});

  const del = useMut((id: number) => api.deleteEntity({ id }), {
    success: "已删除",
    onSuccess: () => setDeleting(null),
  });
  const quick = useMut((args: { e: Entity; patch: Partial<Entity> & { data?: Record<string, unknown> } }) =>
    api.updateEntity(entityPayload(args.e, args.patch)),
  );

  const visible = items.filter((e) => {
    if (config.filterOptions && filter !== "全部" && config.filterOptions.get(e) !== filter) return false;
    const terms = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return true;
    const hay = (
      config.searchKeys
        ? config.searchKeys(e)
        : [e.title, e.category, e.status, e.body, e.tags].join(" ")
    ).toLowerCase();
    return terms.every((t) => hay.includes(t));
  });

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <input aria-label={config.searchPlaceholder ?? "搜索本模块"} className={`${inputCls} min-w-36 flex-1`} placeholder={config.searchPlaceholder ?? "搜索…"} value={search} onChange={(e) => setSearch(e.target.value)} />
        {config.filterOptions ? (
          <select aria-label={config.filterOptions.label} className={`${inputCls} w-auto`} value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="全部">全部</option>
            {config.filterOptions.values.map((v) => <option key={v} value={v}>{v}</option>)}
          </select>
        ) : null}
        <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ {config.addLabel}</button>
      </div>

      {visible.length === 0 ? (
        <Empty
          text={items.length === 0 ? config.emptyText : "没有符合筛选的记录。"}
          action={items.length === 0 ? <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ {config.addLabel}</button> : undefined}
        />
      ) : (
        <div className={layout === "masonry" ? "columns-1 gap-3 md:columns-2 2xl:columns-3" : "flex flex-col gap-3"}>
          {visible.map((e) => {
            const alert = config.alert?.(e);
            return (
              <article
                key={e.id}
                className={`rounded-xl border bg-[var(--surface)] p-4 ${layout === "masonry" ? "mb-3 break-inside-avoid" : ""} ${alert ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
              >
                <div className="flex flex-wrap items-start gap-2">
                  <h3 className="font-serif-cn min-w-0 flex-1 text-lg font-bold">{e.title || "未命名"}</h3>
                  {e.category ? <span className={chipCls}>{e.category}</span> : null}
                  {e.status ? (
                    <span className={`${chipCls} ${e.status === "已锁定" || e.status === "已通过" || e.status === "已回收" ? "border-[var(--green)] text-[var(--green)]" : ""} ${e.status === "待拍板" || e.status === "未回收" ? "border-[var(--accent)] text-[var(--accent)]" : ""}`}>
                      {e.status}
                    </span>
                  ) : null}
                </div>
                {alert ? <p className="mt-1.5 text-sm font-medium text-[var(--accent)]">⚠ {alert}</p> : null}
                {config.renderMeta ? <div className="mt-1.5 text-sm text-[var(--dim)]">{config.renderMeta(e)}</div> : null}
                {e.body ? (
                  <>
                    <p className={`mt-2 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)] ${expanded[e.id] ? "" : "line-clamp-4"}`}>{e.body}</p>
                    {e.body.length > 220 ? (
                      <button
                        type="button"
                        aria-label={expanded[e.id] ? `收起「${e.title}」全文` : `展开「${e.title}」全文`}
                        aria-expanded={!!expanded[e.id]}
                        className="mt-1 text-sm font-medium text-[var(--gold)]"
                        onClick={() => setExpanded((x) => ({ ...x, [e.id]: !x[e.id] }))}
                      >
                        {expanded[e.id] ? "收起全文 ▴" : "展开全文 ▾"}
                      </button>
                    ) : null}
                  </>
                ) : null}
                {entityImageSet(e) ? <SmartImg set={entityImageSet(e) as NonNullable<ReturnType<typeof entityImageSet>>} alt={e.title} tier="medium" sizes="(min-width: 768px) 50vw, 100vw" zoomable className="mt-2 max-h-56 w-full rounded-lg object-cover" /> : null}
                {e.tags ? <p className="mt-2 text-xs text-[var(--faint)]">标签：{e.tags}</p> : null}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {config.quickActions?.(e, (patch) => quick.mutate({ e, patch }))}
                  <button type="button" className={btnCls} onClick={() => setEditing(e)}>编辑</button>
                  <button type="button" className={btnCls} onClick={() => setDeleting(e)}>删除</button>
                  <span className="ml-auto text-xs text-[var(--faint)]">{fmtDate(e.updatedAt)}</span>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {editing !== null ? (
        <EntityEditor
          heading={editing === "new" ? config.addLabel : `编辑 · ${editing.title || "未命名"}`}
          bookId={bookId}
          kind={config.kind}
          entity={editing === "new" ? null : editing}
          defaults={config.defaults}
          fields={config.fields}
          image={config.image}
          transform={config.transform}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmModal
          title="删除这条记录？"
          body={`「${deleting.title || "未命名"}」会被删除，不能恢复。`}
          confirmLabel="确认删除"
          pending={del.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.id)}
        />
      ) : null}
    </div>
  );
}

/* ---------- overview ---------- */

function Overview({
  book, entities, goModule, onWrite,
}: {
  book: Book;
  entities: Entity[];
  goModule: (m: ModuleKey) => void;
  onWrite: (chapterId: number | null) => void;
}) {
  const chapters = entities.filter((e) => e.kind === "chapter");
  const buffer = chapters.filter((c) => c.status === "已通过").length;
  const published = chapters.filter((c) => c.status === "已发布").length;
  const risks: string[] = [];
  if (!book.ending) risks.push("结局方向还没定——先定结局，整本书才保证写完收尾");
  else if (!book.endingLocked) risks.push("结局还没锁定，写作中容易跑偏");
  if (book.openForeshadows > 0) risks.push(`伏笔台账里有 ${book.openForeshadows} 条未回收，盯住回收章节别挖坑不填`);
  if (book.pendingReviews > 0) risks.push(`有 ${book.pendingReviews} 条审稿事项等你拍板`);
  if (chapters.length > 0 && buffer === 0 && book.status === "连载中") risks.push("存稿缓冲为 0，连载容易断更");

  const recentChapters = [...sortedChapters(entities)]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 3);
  const pct = book.targetWords > 0 ? Math.min(100, Math.round((book.wordCount / book.targetWords) * 100)) : 0;
  const stats: { label: string; value: string; module: ModuleKey }[] = [
    { label: "总字数", value: `${fmtWords(book.wordCount)}${book.targetWords ? ` / ${fmtWords(book.targetWords)}` : ""}`, module: "read" },
    { label: "已写章节", value: `${chapters.length} 章（已发布 ${published}）`, module: "read" },
    { label: "存稿缓冲", value: `${buffer} 章`, module: "read" },
    { label: "人物", value: `${entities.filter((e) => e.kind === "character").length} 人`, module: "characters" },
    { label: "待审稿", value: `${book.pendingReviews} 条`, module: "reviews" },
    { label: "未回收伏笔", value: `${book.openForeshadows} 条`, module: "foreshadows" },
  ];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex gap-4 sm:gap-6">
        {/* No fixed slot ratio: the cover shows at its own proportions
            (generated covers are often 2:3, not the 3:4 slot), large and
            with the medium tier for sharpness — never cropped, never
            letterboxed. */}
        <div className="w-32 shrink-0 self-start overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-2)] shadow-lg sm:w-52 lg:w-60">
          {bookCoverSet(book, defaultCoverSet(book.title)) ? (
            <SmartImg
              set={bookCoverSet(book, defaultCoverSet(book.title)) as NonNullable<ReturnType<typeof bookCoverSet>>}
              alt={`《${book.title}》封面`}
              tier="medium"
              sizes="(min-width: 1024px) 240px, (min-width: 640px) 208px, 128px"
              zoomable
              className="block h-auto w-full"
            />
          ) : (
            <div className="font-serif-cn flex aspect-[3/4] items-center justify-center bg-[var(--surface-2)] px-3 text-center font-bold text-[var(--gold)]">{book.title}</div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap gap-1.5">
            <span className={chipCls}>{book.status}</span>
            {book.genre ? <span className={chipCls}>{book.genre}</span> : null}
            {book.platform ? <span className={chipCls}>目标平台：{book.platform}</span> : null}
            <span className={`${chipCls} ${book.endingLocked ? "border-[var(--green)] text-[var(--green)]" : ""}`}>
              {book.endingLocked ? "结局已锁定" : "结局未锁定"}
            </span>
          </div>
          <p className="font-serif-cn mt-3 text-xl font-bold leading-snug">{book.pitch || "一句话卖点还没写——编辑里补上，这本书最抓人的一句话。"}</p>
          {book.coreSetting ? <p className="mt-2 text-sm leading-relaxed text-[var(--dim)]"><b className="text-[var(--text)]">核心设定：</b>{book.coreSetting}</p> : null}
          {book.audience ? <p className="mt-1 text-sm text-[var(--dim)]"><b className="text-[var(--text)]">目标读者：</b>{book.audience}</p> : null}
          {book.ending ? <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]"><b className="text-[var(--text)]">结局方向：</b>{book.ending}</p> : null}
        </div>
      </div>

      <div>
        <div className="mb-1.5 flex justify-between text-sm text-[var(--dim)]">
          <span>字数进度</span>
          <span>{fmtWords(book.wordCount)}{book.targetWords ? ` / ${fmtWords(book.targetWords)}（${pct}%）` : "（还没设目标字数）"}</span>
        </div>
        <div className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-2)]">
          <div className="h-full rounded-full bg-[var(--gold)] transition-all" style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {stats.map((s) => (
          <button
            key={s.label}
            type="button"
            aria-label={`${s.label}：${s.value}，点开查看`}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition hover:border-[var(--gold)]"
            onClick={() => goModule(s.module)}
          >
            <div className="text-sm text-[var(--dim)]">{s.label}</div>
            <div className="font-serif-cn mt-1 text-xl font-bold">{s.value}</div>
          </button>
        ))}
      </div>

      {recentChapters.length > 0 ? (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="font-serif-cn mb-2 text-lg font-bold">最近写的章节</h2>
          <ul className="flex flex-col gap-1">
            {recentChapters.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-[var(--surface-2)]"
                  onClick={() => onWrite(c.id)}
                >
                  <span className="font-serif-cn min-w-0 flex-1 truncate font-semibold">{chapterHeading(c)}</span>
                  <span className={chipCls}>{c.status || "草稿"}</span>
                  <span className="text-xs text-[var(--faint)]">
                    {fmtWords(dnum(c, "words", 0))} · {fmtDate(c.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="font-serif-cn mb-2 text-lg font-bold">风险与待办</h2>
        {risks.length === 0 ? (
          <p className="text-sm text-[var(--dim)]">暂时没有风险提醒，稳步推进。</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {risks.map((r, i) => (
              <li key={i} className="text-sm text-[var(--accent)]">⚠ {r}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

/* ---------- book shell ---------- */

const KIND_TO_MODULE: Record<string, ModuleKey> = {
  setting: "settings", character: "characters", artifact_atlas: "artifacts",
  technique_atlas: "techniques", plant_atlas: "plants", talisman_atlas: "talismans",
  pill_atlas: "pills", inheritance_atlas: "inheritances", sect_atlas: "sects", relationship: "graph",
  outline: "outline", chapter: "read", annotation: "read", foreshadow: "foreshadows", foreshadowing: "foreshadows",
  timeline: "timeline", material: "materials", review: "reviews",
  publish: "publish",
};
const KIND_LABEL: Record<string, string> = {
  setting: "设定", character: "人物", artifact_atlas: "法宝图鉴", technique_atlas: "功法图鉴",
  plant_atlas: "植物图鉴", talisman_atlas: "符箓图鉴", pill_atlas: "丹药图鉴", inheritance_atlas: "传承图鉴", sect_atlas: "宗门图鉴",
  relationship: "关系", outline: "大纲",
  chapter: "章节", annotation: "批注", foreshadow: "伏笔", foreshadowing: "伏笔", markdown_doc: "文档", timeline: "时间线", material: "素材",
  review: "审稿", publish: "发布",
};

export function BookView({
  bookId, initialModule, onBack,
}: {
  bookId: number;
  initialModule?: ModuleKey;
  onBack: () => void;
}) {
  const query = useQuery({ queryKey: ["book", bookId], queryFn: () => api.getBook({ bookId }) });
  const [module, setModule] = useState<ModuleKey>(() => {
    if (initialModule) return initialModule;
    try {
      const saved = localStorage.getItem(`novel-space-module-${bookId}`);
      if (saved === "chapters") return "read"; // 阅读与写书已合并
      if (saved && MODULES.some((m) => m.key === saved)) return saved as ModuleKey;
    } catch {
      /* storage unavailable */
    }
    return "overview";
  });
  const [editingBook, setEditingBook] = useState(false);
  const [editingChar, setEditingChar] = useState<Entity | null | "new">(null);
  const [globalSearch, setGlobalSearch] = useState("");
  const [focusChapterId, setFocusChapterId] = useState<number | null>(null);
  const [focusDocId, setFocusDocId] = useState<number | null>(null);
  // 世界地图二级栏目：顶部「地图编辑」，其下逐张地图（切地图只走边栏），
  // 再下沙盒地图（原沙盒快照已并入）、地点图/人物图/沙盒构图素材纯展示页、备份、方案/API 说明。
  const [mapSubPage, setMapSubPage] = useState<MapSubPage>("photo");
  const [selectedMapId, setSelectedMapId] = useState<number | null>(null);
  const [currentMapId, setCurrentMapId] = useState<number | null>(null);
  const mapsQuery = useQuery({
    queryKey: ["maps", bookId],
    queryFn: () => api.getMaps({ bookId }),
    enabled: module === "map",
  });
  const sidebarMaps = mapsQuery.data?.maps ?? [];
  const toast = useToast();
  const [packageProgress, setPackageProgress] = useState("");
  const exportPackage = async () => {
    if (packageProgress) return;
    setPackageProgress("正在打包整本书（数据 + 全部照片本体）…");
    try {
      const res = await exportBookPackageZip(bookId, (done, total) =>
        setPackageProgress(`正在打包照片本体 ${done}/${total}…`));
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast(`整本书包已导出：含 ${res.images} 张照片本体与对照表`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "导出书包失败，请重试");
    } finally {
      setPackageProgress("");
    }
  };
  const exportMut = useMut(() => api.exportBook({ bookId }), {
    onSuccess: (res) => {
      const blob = new Blob([res.markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast("备份已导出为 Markdown");
    },
  });

  useEffect(() => {
    try {
      localStorage.setItem(`novel-space-module-${bookId}`, module);
    } catch {
      /* storage unavailable */
    }
    window.scrollTo({ top: 0 });
  }, [bookId, module]);

  const entities = query.data?.entities ?? [];
  const book = query.data?.book;
  const byKind = (kind: string) => entities.filter((e) => e.kind === kind);
  const characters = byKind("character");
  const chapters = byKind("chapter");
  const maxChapterNo = chapters.reduce((m, c) => Math.max(m, chapterNo(c)), 0);

  const searchResults = useMemo(() => {
    const q = globalSearch.trim();
    if (!q) return [];
    return entities
      .filter((e) => (KIND_TO_MODULE[e.kind] || e.kind === "markdown_doc") && !entityArchived(e) && [e.title, e.category, e.body, e.tags].some((s) => s.includes(q)))
      .slice(0, 20);
  }, [entities, globalSearch]);

  if (query.isPending) return <p className="px-4 py-16 text-center text-[var(--dim)]">正在翻开这本书…</p>;
  if (query.error || !book) {
    return (
      <div className="px-4 py-16 text-center">
        <p className="text-[var(--dim)]">这本书没打开：{query.error?.message ?? "不存在"}</p>
        <button type="button" className={`${btnCls} mt-4`} onClick={onBack}>回书架</button>
      </div>
    );
  }

  const moduleTitle = MODULES.find((m) => m.key === module)?.label ?? "";

  return (
    <div className="flex w-full">
      {/* desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-52 shrink-0 flex-col border-r border-[var(--border)] px-3 py-5 md:flex">
        <button type="button" className="mb-1 self-start text-sm text-[var(--dim)] hover:text-[var(--gold)]" onClick={onBack}>← 回书架</button>
        <h1 className="font-serif-cn mb-4 line-clamp-2 px-1 text-xl font-black leading-snug">《{book.title}》</h1>
        <nav aria-label="书内模块" className="flex flex-col gap-0.5 overflow-y-auto">
          {MODULES.map((m) => (
            <div key={m.key}>
              <button
                type="button"
                aria-current={module === m.key ? "page" : undefined}
                className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[15px] transition ${
                  module === m.key ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]" : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                }`}
                onClick={() => {
                  setModule(m.key);
                  if (m.key === "map") setMapSubPage("photo");
                }}
              >
                <span aria-hidden className="w-5 text-center">{m.icon}</span>
                {m.label}
                {m.key === "reviews" && book.pendingReviews > 0 ? (
                  <span className="ml-auto rounded-full bg-[var(--accent)] px-1.5 text-xs font-bold text-white">{book.pendingReviews}</span>
                ) : null}
                {m.key === "foreshadows" && book.openForeshadows > 0 ? (
                  <span className="ml-auto rounded-full bg-[var(--gold)] px-1.5 text-xs font-bold text-black">{book.openForeshadows}</span>
                ) : null}
              </button>
              {m.key === "map" && module === "map" ? (
                <div className="mb-1 ml-5 flex flex-col gap-0.5 border-l border-[var(--border)] pl-2" aria-label="世界地图二级菜单">
                  <button
                    type="button"
                    aria-current={mapSubPage === "mapedit" ? "page" : undefined}
                    className={`rounded-lg px-2.5 py-1.5 text-left text-sm transition ${
                      mapSubPage === "mapedit"
                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                        : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                    }`}
                    onClick={() => setMapSubPage("mapedit")}
                  >
                    └ 地图编辑
                  </button>
                  {sidebarMaps.map((mp) => (
                    <button
                      key={mp.id}
                      type="button"
                      aria-current={mapSubPage === "photo" && currentMapId === mp.id ? "page" : undefined}
                      className={`rounded-lg px-2.5 py-1.5 text-left text-sm transition ${
                        mapSubPage === "photo" && currentMapId === mp.id
                          ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                          : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                      }`}
                      onClick={() => { setSelectedMapId(mp.id); setMapSubPage("photo"); }}
                    >
                      └ {mp.name}
                    </button>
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
                    <button
                      key={item.key}
                      type="button"
                      aria-current={mapSubPage === item.key ? "page" : undefined}
                      className={`rounded-lg px-2.5 py-1.5 text-left text-sm transition ${
                        mapSubPage === item.key
                          ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                          : "text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
                      }`}
                      onClick={() => setMapSubPage(item.key)}
                    >
                      └ {item.label}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
        </nav>
      </aside>

      <main className="min-w-0 flex-1 px-3 pb-32 pt-4 sm:px-5 md:pb-12 md:pt-6">
        {/* mobile header */}
        <div className="mb-3 flex items-center gap-2 md:hidden">
          <button type="button" aria-label="回书架" className={btnCls} onClick={onBack}>← 书架</button>
          <h1 className="font-serif-cn min-w-0 flex-1 truncate text-xl font-black">《{book.title}》</h1>
        </div>

        {module === "overview" ? (
        <div className="mb-4 flex flex-wrap items-start gap-2">
        <div className="relative min-w-44 flex-1">
          <input
            aria-label="全书搜索"
            className={inputCls}
            placeholder="全书搜索：人物、设定、章节、伏笔…"
            value={globalSearch}
            onChange={(e) => setGlobalSearch(e.target.value)}
          />
          {searchResults.length ? (
            <div className="absolute inset-x-0 top-full z-30 mt-1 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl">
              {searchResults.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className="flex w-full items-center gap-2 px-4 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]"
                  onClick={() => {
                    const docModule = (["setting", "outline", "foreshadow", "timeline"] as const).find((m) => isDocOf(e, m));
                    const target = docModule
                      ? ({ setting: "settings", outline: "outline", foreshadow: "foreshadows", timeline: "timeline" } as const)[docModule]
                      : KIND_TO_MODULE[e.kind];
                    if (target) setModule(target);
                    if (docModule) setFocusDocId(e.id);
                    if (e.kind === "character") setEditingChar(e);
                    if (e.kind === "chapter") setFocusChapterId(e.id);
                    if (e.kind === "annotation") setFocusChapterId(dnum(e, "chapterId", 0) || null);
                    setGlobalSearch("");
                  }}
                >
                  <span className={chipCls}>{KIND_LABEL[e.kind] ?? e.kind}</span>
                  <span className="truncate font-medium">{e.title || "未命名"}</span>
                  <span className="truncate text-[var(--faint)]">{e.body.slice(0, 40)}</span>
                </button>
              ))}
            </div>
          ) : globalSearch.trim() ? (
            <div className="absolute inset-x-0 top-full z-30 mt-1 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--dim)] shadow-2xl">
              全书没搜到「{globalSearch.trim()}」
            </div>
          ) : null}
        </div>
          <button type="button" className={btnCls} onClick={() => setEditingBook(true)}>编辑本书信息</button>
          <button type="button" className={btnCls} disabled={exportMut.isPending} onClick={() => exportMut.mutate(undefined as never)}>
            {exportMut.isPending ? "导出中…" : "导出整本书备份"}
          </button>
          <button type="button" className={btnCls} disabled={!!packageProgress} onClick={() => void exportPackage()}>
            {packageProgress || "导出整本书包（含照片）"}
          </button>
        </div>
        ) : null}

        {module !== "read" && module !== "overview" && module !== "characters" && module !== "graph" && module !== "settings" && module !== "map" && module !== "outline" && module !== "foreshadows" && module !== "timeline" ? (
          <SectionTitle>{moduleTitle}</SectionTitle>
        ) : null}

        {module === "overview" ? (
          <Overview
            book={book}
            entities={entities}
            goModule={setModule}
            onWrite={(chapterId) => {
              if (chapterId != null) setFocusChapterId(chapterId);
              setModule("read");
            }}
          />
        ) : null}

        {module === "read" ? (
          <ReaderModule
            book={book}
            entities={entities}
            focusChapterId={focusChapterId}
            clearFocus={() => setFocusChapterId(null)}
            onEditCharacter={(c) => {
              setModule("characters");
              setEditingChar(c);
            }}
          />
        ) : null}

        {module === "settings" ? (
          <SettingsDocs bookId={bookId} entities={entities} focusId={focusDocId} clearFocus={() => setFocusDocId(null)} />
        ) : null}

        {module === "characters" ? (
          <CharactersModule
            bookId={bookId}
            characters={characters}
            charImages={byKind("char_image")}
            editing={editingChar}
            setEditing={setEditingChar}
          />
        ) : null}

        {module === "artifacts" ? (
          <AtlasModule bookId={bookId} kind="artifact_atlas" items={byKind("artifact_atlas")} />
        ) : null}

        {module === "techniques" ? (
          <AtlasModule bookId={bookId} kind="technique_atlas" items={byKind("technique_atlas")} />
        ) : null}

        {module === "plants" ? (
          <AtlasModule bookId={bookId} kind="plant_atlas" items={byKind("plant_atlas")} />
        ) : null}

        {module === "talismans" ? (
          <AtlasModule bookId={bookId} kind="talisman_atlas" items={byKind("talisman_atlas")} />
        ) : null}

        {module === "pills" ? (
          <AtlasModule bookId={bookId} kind="pill_atlas" items={byKind("pill_atlas")} />
        ) : null}

        {module === "inheritances" ? (
          <AtlasModule bookId={bookId} kind="inheritance_atlas" items={byKind("inheritance_atlas")} />
        ) : null}

        {module === "sects" ? (
          <AtlasModule bookId={bookId} kind="sect_atlas" items={byKind("sect_atlas")} />
        ) : null}

        {module === "graph" ? (
          <RelationshipGraph
            bookId={bookId}
            characters={characters}
            relationships={byKind("relationship")}
            onEditCharacter={(c) => { setModule("characters"); setEditingChar(c); }}
          />
        ) : null}

        {module === "map" ? (
          <WorldMapMerged
            bookId={bookId}
            novelMaxChapter={maxChapterNo}
            subPage={mapSubPage}
            onSubPage={setMapSubPage}
            selectedMapId={selectedMapId}
            onSelectMap={setSelectedMapId}
            onCurrentMap={setCurrentMapId}
          />
        ) : null}

        {module === "outline" ? <OutlineDocs bookId={bookId} entities={entities} focusId={focusDocId} clearFocus={() => setFocusDocId(null)} /> : null}

        {module === "foreshadows" ? (
          <ForeshadowDocs bookId={bookId} entities={entities} maxChapterNo={maxChapterNo} focusId={focusDocId} clearFocus={() => setFocusDocId(null)} />
        ) : null}

        {module === "timeline" ? (
          <TimelineDocs bookId={bookId} entities={entities} focusId={focusDocId} clearFocus={() => setFocusDocId(null)} />
        ) : null}

        {module === "materials" ? (
          <GenericModule
            bookId={bookId}
            items={byKind("material")}
            config={{
              kind: "material",
              addLabel: "存一条素材",
              emptyText: "素材库是空的。灵感片段、场景描写、对话梗、命名备选、废案都存这里，标注参考还是原创，守住不抄的底线。",
              defaults: { category: "灵感片段", data: { sourceType: "原创" } },
              fields: [
                { key: "category", label: "分类", type: "select", options: MATERIAL_CATEGORIES, required: true },
                { key: "title", label: "标题", required: true },
                { key: "data.sourceType", label: "来源标注", type: "select", options: ["原创", "参考"], hint: "参考的只学手法，不抄内容" },
                { key: "body", label: "内容", type: "textarea", rows: 6 },
                { key: "data.link", label: "参考链接（可选）", placeholder: "https://…" },
                { key: "tags", label: "标签", placeholder: "用空格分隔" },
              ],
              image: { label: "配图（可选）", orientation: "landscape", genPlaceholder: "描述素材画面", aspect: "aspect-[4/3]" },
              filterOptions: { label: "按分类筛选素材", values: MATERIAL_CATEGORIES, get: (e) => e.category },
              renderMeta: (e) => (
                <span>
                  {dstr(e, "sourceType") ? <span className={chipCls}>{dstr(e, "sourceType")}</span> : null}{" "}
                  {dstr(e, "link") ? (
                    <a href={dstr(e, "link")} target="_blank" rel="noreferrer" className="text-[var(--gold)] underline">打开参考链接</a>
                  ) : null}
                </span>
              ),
            }}
          />
        ) : null}

        {module === "reviews" ? (
          <GenericModule
            bookId={bookId}
            items={[...byKind("review")].sort((a, b) => (a.status === "待拍板" ? 0 : 1) - (b.status === "待拍板" ? 0 : 1) || b.id - a.id)}
            config={{
              kind: "review",
              addLabel: "新增待拍板事项",
              emptyText: "审稿台是空的。需要你拍板的大纲、开篇、人物、结局等关键选择集中放这里，通过/驳回/留意见，决策留痕。",
              defaults: { status: "待拍板" },
              fields: [
                { key: "title", label: "待拍板事项", required: true, placeholder: "如：开篇用倒叙还是顺叙？" },
                { key: "category", label: "类型", type: "select", options: ["大纲", "开篇", "人物", "结局", "章节", "设定", "其他"] },
                { key: "status", label: "状态", type: "select", options: REVIEW_STATUSES },
                { key: "body", label: "背景与选项", type: "textarea", rows: 5, placeholder: "把选项和利弊写清，方便拍板" },
                { key: "data.decision", label: "决策意见", type: "textarea", rows: 3, placeholder: "拍板后留一句为什么，后续写作以此为准" },
              ],
              filterOptions: { label: "按状态筛选审稿", values: REVIEW_STATUSES, get: (e) => e.status },
              renderMeta: (e) =>
                dstr(e, "decision") ? <span><b className="text-[var(--gold)]">决策：</b>{dstr(e, "decision")}</span> : null,
              quickActions: (e, act) =>
                e.status === "待拍板" ? (
                  <>
                    <button type="button" className={primaryBtnCls} onClick={() => act({ status: "已通过" })}>通过</button>
                    <button type="button" className={btnCls} onClick={() => act({ status: "已驳回" })}>驳回</button>
                  </>
                ) : null,
            }}
          />
        ) : null}

        {module === "publish" ? (
          <div>
            <p className="mb-3 text-sm text-[var(--dim)]">
              目标平台 <b className="text-[var(--text)]">{book.platform || "未填"}</b> ·
              已发布 {chapters.filter((c) => c.status === "已发布").length} 章 ·
              累计收入记录 <b className="text-[var(--gold)]">
                ¥{byKind("publish").filter((e) => e.category === "收入记录").reduce((s, e) => s + dnum(e, "amount", 0), 0).toLocaleString("zh-CN")}
              </b>
            </p>
            <GenericModule
              bookId={bookId}
              items={byKind("publish")}
              config={{
                kind: "publish",
                addLabel: "新增运营记录",
                emptyText: "发布运营是空的。签约状态、合同关键条款、发布排期、平台数据、收入、备选平台顺序都记这里。",
                defaults: { category: "平台与签约" },
                fields: [
                  { key: "category", label: "分类", type: "select", options: PUBLISH_CATEGORIES, required: true },
                  { key: "title", label: "标题", required: true, placeholder: "如：番茄签约状态 / 12月收入 / 备选平台顺序" },
                  { key: "status", label: "状态", placeholder: "如：未签约 / 已签约独家 / 连载中" },
                  { key: "data.date", label: "日期", type: "date" },
                  { key: "data.amount", label: "金额（收入记录填）", type: "number" },
                  { key: "body", label: "详情", type: "textarea", rows: 5, placeholder: "合同：授权范围、年限、分成、解约条件；数据：阅读量、书架比、追更比、完读率" },
                ],
                filterOptions: { label: "按分类筛选运营记录", values: PUBLISH_CATEGORIES, get: (e) => e.category },
                renderMeta: (e) => (
                  <span>
                    {[dstr(e, "date"), e.category === "收入记录" && dnum(e, "amount", 0) ? `¥${dnum(e, "amount").toLocaleString("zh-CN")}` : ""].filter(Boolean).join(" · ")}
                  </span>
                ),
              }}
            />
          </div>
        ) : null}

        {module === "api" ? <ApiCatalogModule bookId={bookId} /> : null}
      </main>

      {/* mobile bottom nav */}
      <nav
        aria-label="书内模块"
        className="no-scrollbar fixed inset-x-0 bottom-0 z-40 flex gap-1 overflow-x-auto border-t border-[var(--border)] bg-[var(--surface)] px-2 pb-safe pt-1.5 md:hidden"
      >
        {MODULES.map((m) => (
          <button
            key={m.key}
            type="button"
            aria-current={module === m.key ? "page" : undefined}
            className={`relative flex min-w-16 flex-col items-center gap-0.5 rounded-lg px-2 py-1.5 text-xs ${
              module === m.key ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]" : "text-[var(--dim)]"
            }`}
            onClick={() => setModule(m.key)}
          >
            <span aria-hidden className="text-lg leading-none">{m.icon}</span>
            {m.label}
            {m.key === "reviews" && book.pendingReviews > 0 ? (
              <span className="absolute right-1 top-0.5 rounded-full bg-[var(--accent)] px-1 text-[10px] font-bold text-white">{book.pendingReviews}</span>
            ) : null}
          </button>
        ))}
      </nav>

      {editingBook ? <BookEditor book={book} onClose={() => setEditingBook(false)} /> : null}
    </div>
  );
}
