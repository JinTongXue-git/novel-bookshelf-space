import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import {
FORESHADOW_STATUSES, MATERIAL_CATEGORIES, MODULES, OUTLINE_LEVELS,
OUTLINE_STATUSES, PUBLISH_CATEGORIES, REVIEW_STATUSES, SETTING_CATEGORIES,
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
import { WorldMapMerged, type MapFloatKind, type MapSubPage } from "./map/WorldMapMerged";
import { RelationshipGraph } from "./RelationshipGraph";
import { AtlasModule } from "./Atlas";
import { ApiCatalogModule } from "./ApiCatalog";
import { defaultCoverSet } from "./art";
import { bookCoverSet, entityImageSet } from "./images";
import { ReaderModule } from "./Reader";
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

/* ---------- settings with secondary categories ---------- */

const ALL_SETTINGS = "全部设定";

function SettingsModule({
  bookId, items, categoryEntities,
}: {
  bookId: number;
  items: Entity[];
  categoryEntities: Entity[];
}) {
  const [selected, setSelected] = useState<string>(() => {
    try {
      return localStorage.getItem(`novel-space-setting-cat-${bookId}`) || ALL_SETTINGS;
    } catch {
      return ALL_SETTINGS;
    }
  });
  const [newCat, setNewCat] = useState("");
  const [catError, setCatError] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  useEffect(() => {
    try {
      localStorage.setItem(`novel-space-setting-cat-${bookId}`, selected);
    } catch {
      /* storage unavailable */
    }
  }, [bookId, selected]);

  // Preset categories + custom ones (registered via setting_category rows so
  // an empty category survives, or simply used by an existing setting).
  // A preset that was renamed away is hidden by a registry row.
  const hidden = new Set(
    categoryEntities.filter((e) => e.data.hidden === true).map((e) => e.title),
  );
  const custom = [
    ...new Set([
      ...categoryEntities.filter((e) => e.data.hidden !== true).map((e) => e.title),
      ...items.map((e) => e.category).filter(Boolean),
    ]),
  ].filter((c) => !SETTING_CATEGORIES.includes(c));
  const categories = [
    ...SETTING_CATEGORIES.filter((c) => c !== "其他" && !hidden.has(c)),
    ...custom,
    ...(hidden.has("其他") ? [] : ["其他"]),
  ];
  const active = selected === ALL_SETTINGS || categories.includes(selected) ? selected : ALL_SETTINGS;
  const countOf = (cat: string) =>
    cat === ALL_SETTINGS ? items.length : items.filter((e) => e.category === cat).length;

  const catIndex = (cat: string) => {
    const i = categories.indexOf(cat);
    return i === -1 ? categories.length : i;
  };
  const visibleItems = (active === ALL_SETTINGS ? [...items] : items.filter((e) => e.category === active)).sort(
    (a, b) => catIndex(a.category) - catIndex(b.category) || a.sortOrder - b.sortOrder || a.id - b.id,
  );

  const createCat = useMut(
    async (name: string) => {
      const hiddenRow = categoryEntities.find((e) => e.title === name && e.data.hidden === true);
      if (hiddenRow) return await api.deleteEntity({ id: hiddenRow.id });
      return await api.createEntity({
        bookId,
        kind: "setting_category",
        title: name,
        category: "",
        status: "",
        body: "",
        tags: "",
        sortOrder: 0,
        data: {},
        imageKey: null,
      });
    },
    {
      success: "分类已建好",
      onSuccess: (_res, name) => {
        setSelected(name);
        setNewCat("");
        setCatError("");
      },
    },
  );
  const renameCat = useMut(
    (args: { from: string; to: string }) => api.renameSettingCategory({ bookId, from: args.from, to: args.to }),
    {
      success: "分类名已改，该类设定已一起搬过去",
      onSuccess: (_res, args) => {
        setSelected(args.to);
        setRenaming(null);
        setCatError("");
      },
    },
  );

  function submitNewCat() {
    const name = newCat.trim();
    if (!name) {
      setCatError("先写分类名");
      return;
    }
    if (name === ALL_SETTINGS || categories.includes(name)) {
      setCatError("这个分类已经有了");
      return;
    }
    setCatError("");
    createCat.mutate(name);
  }

  function submitRename(from: string) {
    const to = renameValue.trim();
    if (!to || to === from) {
      setRenaming(null);
      return;
    }
    if (to === ALL_SETTINGS) {
      setCatError("不能改成「全部设定」");
      return;
    }
    setCatError("");
    renameCat.mutate({ from, to });
  }

  const rowCls = (cat: string) =>
    `flex shrink-0 items-center gap-1 rounded-full border py-1 pl-3 pr-1.5 transition lg:w-full lg:rounded-lg lg:py-1.5 ${
      active === cat
        ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
        : "border-[var(--border)] text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)] lg:border-transparent"
    }`;

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <aside aria-label="设定二级分类" className="shrink-0 lg:sticky lg:top-6 lg:w-52">
        <nav aria-label="设定分类" className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible lg:pb-0">
          {[ALL_SETTINGS, ...categories].map((cat) =>
            renaming === cat ? (
              <div key={cat} className="flex shrink-0 items-center gap-1 lg:w-full">
                <input
                  aria-label={`新的分类名（原「${cat}」）`}
                  className={`${inputCls} min-w-28 flex-1 px-2 py-1.5`}
                  value={renameValue}
                  autoFocus
                  onChange={(e) => setRenameValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") submitRename(cat);
                    if (e.key === "Escape") setRenaming(null);
                  }}
                />
                <button type="button" className={btnCls} disabled={renameCat.isPending} onClick={() => submitRename(cat)}>保存</button>
                <button type="button" className={btnCls} onClick={() => setRenaming(null)}>取消</button>
              </div>
            ) : (
              <div key={cat} className={rowCls(cat)}>
                <button
                  type="button"
                  aria-current={active === cat ? "page" : undefined}
                  aria-label={`只看「${cat}」分类的设定，共 ${countOf(cat)} 条`}
                  className="flex min-w-0 flex-1 items-center gap-2 whitespace-nowrap text-left text-[15px]"
                  onClick={() => setSelected(cat)}
                >
                  <span className="truncate">{cat}</span>
                  <span className={`ml-auto rounded-full px-1.5 text-xs ${active === cat ? "bg-[var(--accent)] font-bold text-white" : "bg-[var(--surface-2)] text-[var(--faint)]"}`}>
                    {countOf(cat)}
                  </span>
                </button>
                {cat !== ALL_SETTINGS ? (
                  <button
                    type="button"
                    aria-label={`改分类名：${cat}`}
                    title="改分类名（该类设定一起搬）"
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-sm text-[var(--faint)] hover:bg-[var(--surface-2)] hover:text-[var(--gold)]"
                    onClick={() => {
                      setRenaming(cat);
                      setRenameValue(cat);
                    }}
                  >
                    ✎
                  </button>
                ) : null}
              </div>
            ),
          )}
        </nav>
        <div className="mt-2.5 flex items-center gap-1.5">
          <input
            aria-label="新分类名"
            className={`${inputCls} min-w-0 flex-1 px-2.5 py-1.5`}
            placeholder="新建分类名"
            value={newCat}
            onChange={(e) => setNewCat(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submitNewCat();
            }}
          />
          <button type="button" className={btnCls} disabled={createCat.isPending} onClick={submitNewCat}>
            ＋ 分类
          </button>
        </div>
        {catError ? <p role="alert" className="mt-1.5 text-sm text-[var(--accent)]">{catError}</p> : null}
        <p className="mt-2 hidden text-xs leading-relaxed text-[var(--faint)] lg:block">
          点分类只看该类设定；每条设定的分类在编辑里改，也可直接输入新分类名。
        </p>
      </aside>

      <div className="min-w-0 flex-1">
        <GenericModule
          key={active}
          layout="masonry"
          bookId={bookId}
          items={visibleItems}
          config={{
            kind: "setting",
            addLabel: "新增设定",
            searchPlaceholder: active === ALL_SETTINGS ? "搜索设定：名称、分类、内容、标签…" : `在「${active}」里搜索设定…`,
            searchKeys: (e) => [e.title, e.category, e.status, e.body, e.tags].join(" "),
            emptyText:
              active === ALL_SETTINGS
                ? "设定圣经还是空的。修炼体系、世界尺度、势力宗门、地理秘境——写下来并锁定，写作时不自相矛盾。"
                : `「${active}」分类下还没有设定。点「新增设定」，第一条就归到这一类。`,
            defaults: { category: active === ALL_SETTINGS ? "修炼体系" : active, status: "草案" },
            fields: [
              {
                key: "category",
                label: "分类（二级栏目）",
                type: "combo",
                options: categories,
                required: true,
                hint: "选已有分类，或直接输入新分类名，保存后左边会自动出现",
              },
              { key: "title", label: "设定名称", required: true, placeholder: "如：境界体系 / 小地方的修炼体系" },
              { key: "status", label: "状态", type: "select", options: ["草案", "已锁定"], hint: "锁定的设定之后改动会留版本记录" },
              { key: "body", label: "设定内容", type: "textarea", rows: 8, placeholder: "规则写具体：能做什么、不能做什么、代价是什么、谁知道谁不知道" },
              { key: "tags", label: "标签", placeholder: "用空格分隔" },
            ],
            quickActions: (e, act) =>
              e.status !== "已锁定" ? (
                <button type="button" className={btnCls} onClick={() => act({ status: "已锁定" })}>锁定这条设定</button>
              ) : (
                <button type="button" className={btnCls} onClick={() => act({ status: "草案" })}>解锁</button>
              ),
          }}
        />
      </div>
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
  const maxChapterNo = chapters.reduce((m, c) => Math.max(m, dnum(c, "no", 0)), 0);
  const buffer = chapters.filter((c) => c.status === "已通过").length;
  const published = chapters.filter((c) => c.status === "已发布").length;
  const overdue = entities.filter(
    (e) => e.kind === "foreshadow" && e.status === "未回收" && dnum(e, "recoverChapter", Infinity) <= maxChapterNo && maxChapterNo > 0,
  );
  const risks: string[] = [];
  if (!book.ending) risks.push("结局方向还没定——先定结局，整本书才保证写完收尾");
  else if (!book.endingLocked) risks.push("结局还没锁定，写作中容易跑偏");
  for (const f of overdue) risks.push(`伏笔「${f.title}」计划第 ${dnum(f, "recoverChapter")} 章回收，已经超期`);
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

/* ---------- outline tree ---------- */

function OutlineModule({ bookId, items }: { bookId: number; items: Entity[] }) {
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>({});
  const [editing, setEditing] = useState<Entity | null | "new">(null);
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const del = useMut((id: number) => api.deleteEntity({ id }), { success: "已删除", onSuccess: () => setDeleting(null) });

  const generals = items.filter((e) => e.category === "总纲");
  const volumes = items.filter((e) => e.category === "卷纲");
  const chapters = items.filter((e) => e.category === "章纲");
  const orphanChapters = chapters.filter((c) => !volumes.some((v) => v.id === dnum(c, "parentId", -1)));

  const fields: FieldSpec[] = [
    { key: "category", label: "层级", type: "select", options: OUTLINE_LEVELS, required: true },
    { key: "title", label: "标题", required: true, placeholder: "如：第一卷 · 青云初入 / 第1章 退婚" },
    { key: "status", label: "状态", type: "select", options: OUTLINE_STATUSES },
    { key: "data.parentId", label: "所属卷（章纲填卷纲的编号，见下方提示）", type: "number", hint: volumes.length ? `卷纲编号：${volumes.map((v) => `${v.id}=${v.title}`).join("；")}` : "还没有卷纲，先建卷纲再挂章纲" },
    { key: "body", label: "内容", type: "textarea", rows: 5, placeholder: "总纲：全书主线+结局；卷纲：本卷目标、主要冲突、卷末高潮；章纲：一句话剧情" },
    { key: "data.hook", label: "爽点 / 钩子", placeholder: "这一章读者爽在哪" },
    { key: "data.cliff", label: "章末悬念", placeholder: "章末留什么钩子让读者追更" },
  ];

  const row = (e: Entity, indent: boolean) => (
    <article key={e.id} className={`rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 ${indent ? "ml-5 sm:ml-10" : ""}`}>
      <div className="flex flex-wrap items-center gap-2">
        {e.category === "卷纲" ? (
          <button type="button" aria-label={collapsed[e.id] ? "展开本卷章纲" : "折叠本卷章纲"} className="text-[var(--gold)]" onClick={() => setCollapsed((c) => ({ ...c, [e.id]: !c[e.id] }))}>
            {collapsed[e.id] ? "▸" : "▾"}
          </button>
        ) : null}
        <h3 className="font-serif-cn flex-1 font-bold">{e.title}</h3>
        <span className={chipCls}>{e.category}</span>
        {e.status ? <span className={chipCls}>{e.status}</span> : null}
      </div>
      {e.body ? <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{e.body}</p> : null}
      {dstr(e, "hook") ? <p className="mt-1 text-sm"><b className="text-[var(--gold)]">爽点：</b>{dstr(e, "hook")}</p> : null}
      {dstr(e, "cliff") ? <p className="mt-0.5 text-sm"><b className="text-[var(--accent)]">章末悬念：</b>{dstr(e, "cliff")}</p> : null}
      <div className="mt-2.5 flex gap-2">
        <button type="button" className={btnCls} onClick={() => setEditing(e)}>编辑</button>
        <button type="button" className={btnCls} onClick={() => setDeleting(e)}>删除</button>
      </div>
    </article>
  );

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <p className="flex-1 text-sm text-[var(--dim)]">总纲锁结局 → 卷纲定冲突 → 章纲排爽点和钩子。</p>
        <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 新增大纲节点</button>
      </div>
      {items.length === 0 ? (
        <Empty text="还没有大纲。先写总纲（主线+锁定结局），再拆卷纲和章纲。" action={<button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 写总纲</button>} />
      ) : (
        <div className="flex flex-col gap-3">
          {generals.map((e) => row(e, false))}
          {volumes.map((v) => (
            <div key={v.id} className="flex flex-col gap-3">
              {row(v, false)}
              {!collapsed[v.id] ? chapters.filter((c) => dnum(c, "parentId", -1) === v.id).map((c) => row(c, true)) : null}
            </div>
          ))}
          {orphanChapters.length ? (
            <>
              <h3 className="font-serif-cn mt-2 font-bold text-[var(--dim)]">未挂卷的章纲</h3>
              {orphanChapters.map((c) => row(c, true))}
            </>
          ) : null}
        </div>
      )}
      {editing !== null ? (
        <EntityEditor
          heading={editing === "new" ? "新增大纲节点" : `编辑大纲 · ${editing.title}`}
          bookId={bookId}
          kind="outline"
          entity={editing === "new" ? null : editing}
          defaults={{ category: generals.length === 0 ? "总纲" : "章纲", status: "未写" }}
          fields={fields}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {deleting ? (
        <ConfirmModal
          title="删除这个大纲节点？"
          body={`「${deleting.title}」会被删除。`}
          confirmLabel="确认删除"
          pending={del.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.id)}
        />
      ) : null}
    </div>
  );
}

/* ---------- book shell ---------- */

const KIND_TO_MODULE: Record<string, ModuleKey> = {
  setting: "settings", character: "characters", artifact_atlas: "artifacts",
  technique_atlas: "techniques", plant_atlas: "plants", talisman_atlas: "talismans",
  pill_atlas: "pills", inheritance_atlas: "inheritances", sect_atlas: "sects", relationship: "graph",
  outline: "outline", chapter: "read", annotation: "read", foreshadow: "foreshadows",
  timeline: "timeline", material: "materials", review: "reviews",
  publish: "publish",
};
const KIND_LABEL: Record<string, string> = {
  setting: "设定", character: "人物", artifact_atlas: "法宝图鉴", technique_atlas: "功法图鉴",
  plant_atlas: "植物图鉴", talisman_atlas: "符箓图鉴", pill_atlas: "丹药图鉴", inheritance_atlas: "传承图鉴", sect_atlas: "宗门图鉴",
  relationship: "关系", outline: "大纲",
  chapter: "章节", annotation: "批注", foreshadow: "伏笔", timeline: "时间线", material: "素材",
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
  // 世界地图二级菜单归在一级菜单「世界地图」下缩进显示；地点图/人物图是浮窗（不跳页）。
  const [mapSubPage, setMapSubPage] = useState<MapSubPage>("photo");
  const [mapFloat, setMapFloat] = useState<{ kind: MapFloatKind; nonce: number } | null>(null);
  const openMapFloat = (kind: MapFloatKind) => {
    setModule("map");
    setMapSubPage("photo");
    setMapFloat({ kind, nonce: Date.now() });
  };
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
      .filter((e) => KIND_TO_MODULE[e.kind] && !entityArchived(e) && [e.title, e.category, e.body, e.tags].some((s) => s.includes(q)))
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
                  {([
                    { label: "地点图", float: "places" as MapFloatKind },
                    { label: "人物图", float: "figures" as MapFloatKind },
                  ]).map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      className="rounded-lg px-2.5 py-1.5 text-left text-sm text-[var(--dim)] transition hover:bg-[var(--surface)] hover:text-[var(--gold)]"
                      onClick={() => openMapFloat(item.float)}
                    >
                      └ {item.label}（浮窗）
                    </button>
                  ))}
                  {([
                    { key: "backup", label: "备份" },
                    { key: "svgmap", label: "SVG世界地图快照" },
                    { key: "svg", label: "SVG构图素材" },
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
                    const target = KIND_TO_MODULE[e.kind];
                    if (target) setModule(target);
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

        {module !== "read" && module !== "overview" && module !== "characters" && module !== "graph" && module !== "settings" && module !== "map" ? (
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
          <SettingsModule bookId={bookId} items={byKind("setting")} categoryEntities={byKind("setting_category")} />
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
            floatRequest={mapFloat}
          />
        ) : null}

        {module === "outline" ? <OutlineModule bookId={bookId} items={byKind("outline")} /> : null}

        {module === "foreshadows" ? (
          <GenericModule
            bookId={bookId}
            items={byKind("foreshadow")}
            config={{
              kind: "foreshadow",
              addLabel: "埋一条伏笔",
              emptyText: "伏笔台账是空的。埋了什么坑、计划哪章填，都记在这里，超期会自动标红，防挖坑不填。",
              defaults: { status: "未回收" },
              fields: [
                { key: "title", label: "伏笔内容", required: true, placeholder: "如：主角玉佩里封着老祖残魂" },
                { key: "data.plantedChapter", label: "埋设章节", type: "number" },
                { key: "data.recoverChapter", label: "计划回收章节", type: "number" },
                { key: "status", label: "状态", type: "select", options: FORESHADOW_STATUSES },
                { key: "body", label: "回收方式 / 备注", type: "textarea", rows: 3, placeholder: "打算怎么回收，回收时要揭开什么" },
              ],
              filterOptions: { label: "按状态筛选伏笔", values: FORESHADOW_STATUSES, get: (e) => e.status },
              renderMeta: (e) => (
                <span>埋于第 {dnum(e, "plantedChapter") || "?"} 章 · 计划第 {dnum(e, "recoverChapter") || "?"} 章回收</span>
              ),
              alert: (e) =>
                e.status === "未回收" && maxChapterNo > 0 && dnum(e, "recoverChapter", Infinity) <= maxChapterNo
                  ? `已写到第 ${maxChapterNo} 章，这条伏笔超期未回收`
                  : null,
              quickActions: (e, act) =>
                e.status === "未回收" ? (
                  <button type="button" className={btnCls} onClick={() => act({ status: "已回收" })}>标记已回收</button>
                ) : null,
            }}
          />
        ) : null}

        {module === "timeline" ? (
          <GenericModule
            bookId={bookId}
            items={[...byKind("timeline")].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id)}
            config={{
              kind: "timeline",
              addLabel: "记一个时间点",
              emptyText: "时间线是空的。故事内哪天发生了什么、人物当时在哪，记下来防时间错乱。",
              fields: [
                { key: "category", label: "故事内时间", required: true, placeholder: "如：天启三年春 / 入学第 7 天" },
                { key: "title", label: "事件", required: true },
                { key: "data.chapter", label: "对应章节", placeholder: "如：第 12 章" },
                { key: "data.location", label: "地点", placeholder: "发生在哪里" },
                { key: "data.people", label: "在场人物", placeholder: "谁在场" },
                { key: "sortOrder", label: "排序序号", type: "number", hint: "数字越小越靠前" },
                { key: "body", label: "详情", type: "textarea", rows: 3 },
              ],
              renderMeta: (e) => (
                <span>
                  {[dstr(e, "chapter"), dstr(e, "location"), dstr(e, "people")].filter(Boolean).join(" · ")}
                </span>
              ),
            }}
          />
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
