// 人物页：人物卡墙（定妆图/分层/势力/状态）、详情编辑、人物多图。
// 点相片进弹窗看保留档（宽320）；归档只是隐藏不删除。
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { TIERS, archiveViewMatch, dstr, entityArchived, entityPayload, type ArchiveView, type Entity } from "./lib";
import { defaultPortraitSet } from "./art";
import { entityImageSet, generateBookImage, pickUrl } from "./images";
import {
ArchiveIcon, ArchiveToggle, Avatar, ConfirmModal, Empty, Field, ImagePicker, Modal, SectionTitle, SmartImg,
btnCls, chipCls, inputCls, primaryBtnCls, useIncremental, useMut, useToast, type ImageValue,
} from "./ui";

const FIELDS = actionFields<typeof Actions>();

const CHAR_FIELDS: { key: string; label: string; placeholder: string; rows?: number }[] = [
  { key: "identity", label: "身份", placeholder: "如：青云宗外门弟子 / 亡国公主" },
  { key: "age", label: "年龄", placeholder: "如：17 岁（出场时）" },
  { key: "appearance", label: "外貌", placeholder: "长相、标志性特征、常穿什么", rows: 2 },
  { key: "personality", label: "性格", placeholder: "核心性格 + 缺陷", rows: 2 },
  { key: "desire", label: "欲望（他想要什么）", placeholder: "驱动他行动的目标" },
  { key: "fear", label: "恐惧（他怕什么）", placeholder: "最怕失去/面对的东西" },
  { key: "arc", label: "人物弧线", placeholder: "从什么样变成什么样", rows: 2 },
  { key: "voice", label: "说话方式", placeholder: "口头禅、语气、称呼习惯" },
  { key: "firstChapter", label: "首次登场章节", placeholder: "如：第 3 章" },
  { key: "location", label: "当前所在地点", placeholder: "随剧情推进更新，防穿帮" },
  { key: "state", label: "当前状态", placeholder: "伤势 / 境界 / 处境" },
  { key: "secrets", label: "他知道的秘密", placeholder: "他知道什么、不知道什么", rows: 2 },
];

export function CharacterEditor({
  bookId, character, charImages, onClose,
}: {
  bookId: number;
  character: Entity | null;
  charImages: Entity[];
  onClose: () => void;
}) {
  const toast = useToast();
  const [name, setName] = useState(character?.title ?? "");
  const [tier, setTier] = useState(character?.status ?? "次要");
  const [faction, setFaction] = useState(character?.category ?? "");
  const [bio, setBio] = useState(character?.body ?? "");
  const [tags, setTags] = useState(character?.tags ?? "");
  const [data, setData] = useState<Record<string, unknown>>({ ...(character?.data ?? {}) });
  const [img, setImg] = useState<ImageValue>({ key: character?.imageKey ?? null, url: character?.imageMediumUrl ?? character?.imageUrl ?? (character ? pickUrl(defaultPortraitSet(character.title), "medium") : null), imageId: character?.imageId ?? null });
  const [error, setError] = useState("");
  const [newImgLabel, setNewImgLabel] = useState("");

  const save = useMut(
    async () => {
      const payload = {
        bookId, kind: "character", title: name.trim(), category: faction.trim(),
        status: tier, body: bio, tags, sortOrder: character?.sortOrder ?? 9999,
        data, imageKey: img.key, imageId: img.imageId ?? null,
      };
      if (character) return await api.updateEntity({ id: character.id, ...payload });
      return await api.createEntity(payload);
    },
    { success: character ? "人物已保存" : "人物已创建", onSuccess: onClose },
  );

  const addImage = useMut(
    (args: { key: string; label: string; imageId?: string | null }) =>
      api.createEntity({
        bookId, kind: "char_image", title: args.label, category: "", status: "",
        body: "", tags: "", sortOrder: 0,
        data: { characterId: character?.id }, imageKey: args.key, imageId: args.imageId ?? null,
      }),
    { success: "人物图已添加" },
  );
  const delImage = useMut((id: number) => api.deleteEntity({ id }), { success: "图片已删除" });
  const setMain = useMut(
    (key: string) => {
      if (!character) throw new Error("先保存人物");
      const found = charImages.find((i) => i.imageKey === key);
      return api.updateEntity(entityPayload(character, { imageKey: key, imageId: found?.imageId ?? null }));
    },
    {
      success: "已设为主图",
      onSuccess: (_res, key) => {
        const found = charImages.find((i) => i.imageKey === key);
        setImg({ key, url: found?.imageMediumUrl ?? found?.imageUrl ?? img.url, imageId: found?.imageId ?? null });
      },
    },
  );

  return (
    <Modal title={character ? `人物 · ${character.title}` : "新建人物"} onClose={onClose} wide>
      <div className="flex flex-col gap-4">
        <ImagePicker
          label="主图（头像/立绘）"
          value={img}
          onChange={setImg}
          orientation="portrait"
          genPlaceholder="描述人物形象，如：17岁少年剑客，青衫束发，玄幻立绘"
          bookId={bookId}
          category="character"
          purpose="character"
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="姓名">
            <input {...FIELDS.createEntity.title} aria-label="姓名" className={inputCls} placeholder="人物名字" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="分层">
            <select aria-label="分层" className={inputCls} value={tier} onChange={(e) => setTier(e.target.value)}>
              {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </Field>
          <Field label="势力 / 阵营">
            <input {...FIELDS.createEntity.category} aria-label="势力" className={inputCls} placeholder="如：青云宗" value={faction} onChange={(e) => setFaction(e.target.value)} />
          </Field>
        </div>
        <Field label="人物小传">
          <textarea {...FIELDS.createEntity.body} aria-label="人物小传" className={inputCls} rows={3} placeholder="一句话说清这个人是谁、为什么重要" value={bio} onChange={(e) => setBio(e.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          {CHAR_FIELDS.map((f) => (
            <Field key={f.key} label={f.label}>
              {f.rows ? (
                <textarea
                  aria-label={f.label}
                  className={inputCls}
                  rows={f.rows}
                  placeholder={f.placeholder}
                  value={typeof data[f.key] === "string" ? (data[f.key] as string) : ""}
                  onChange={(e) => setData((d) => ({ ...d, [f.key]: e.target.value }))}
                />
              ) : (
                <input
                  aria-label={f.label}
                  className={inputCls}
                  placeholder={f.placeholder}
                  value={typeof data[f.key] === "string" ? (data[f.key] as string) : ""}
                  onChange={(e) => setData((d) => ({ ...d, [f.key]: e.target.value }))}
                />
              )}
            </Field>
          ))}
        </div>
        <Field label="标签">
          <input {...FIELDS.createEntity.tags} aria-label="标签" className={inputCls} placeholder="用空格分隔，如：天才 扮猪吃虎" value={tags} onChange={(e) => setTags(e.target.value)} />
        </Field>

        {character ? (
          <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-2)] p-4">
            <h3 className="font-serif-cn mb-1 font-bold">人物图册（{charImages.length} 张）</h3>
            <p className="mb-3 text-xs text-[var(--dim)]">定妆图、不同服装、不同时期都可以存这里，点「设为主图」换头像。</p>
            {charImages.length ? (
              <div className="mb-4 grid grid-cols-3 gap-3 sm:grid-cols-4">
                {charImages.map((ci) => (
                  <figure key={ci.id} className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                    {entityImageSet(ci) ? <SmartImg set={entityImageSet(ci) as NonNullable<ReturnType<typeof entityImageSet>>} alt={ci.title || name} tier="thumb" sizes="(min-width: 640px) 160px, 33vw" zoomable className="aspect-[3/4] w-full object-cover" /> : null}
                    <figcaption className="p-2">
                      <div className="truncate text-xs text-[var(--dim)]">{ci.title || "未标注"}</div>
                      <div className="mt-1 flex gap-2 text-xs">
                        <button type="button" className="text-[var(--gold)] underline" onClick={() => ci.imageKey && setMain.mutate(ci.imageKey)}>设为主图</button>
                        <button type="button" className="text-[var(--accent)] underline" onClick={() => delImage.mutate(ci.id)}>删除</button>
                      </div>
                    </figcaption>
                  </figure>
                ))}
              </div>
            ) : null}
            <Field label="新图说明">
              <input {...FIELDS.createEntity.title} aria-label="新图说明" className={inputCls} placeholder="如：黑化后造型 / 少年时期" value={newImgLabel} onChange={(e) => setNewImgLabel(e.target.value)} />
            </Field>
            <div className="mt-3">
              <ImagePicker
                label="添加一张人物图"
                value={{ key: null, url: null }}
                onChange={(v) => {
                  if (v.key) {
                    addImage.mutate({ key: v.key, label: newImgLabel.trim(), imageId: v.imageId ?? null });
                    setNewImgLabel("");
                  }
                }}
                orientation="portrait"
                genPlaceholder={`描述${name || "这个人物"}的新造型`}
                bookId={bookId}
                category="character"
                purpose="char_image"
              />
            </div>
          </div>
        ) : (
          <p className="text-sm text-[var(--dim)]">保存人物后，可以在图册里存多张人物图（不同服装、不同时期）。</p>
        )}

        {error ? <p role="alert" className="text-sm text-[var(--accent)]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>取消</button>
          <button
            type="button"
            className={primaryBtnCls}
            disabled={save.isPending}
            onClick={() => {
              if (!name.trim()) { setError("先填人物姓名"); toast("先填人物姓名"); return; }
              setError("");
              save.mutate(undefined as never);
            }}
          >
            {save.isPending ? "保存中…" : character ? "保存修改" : "创建人物"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function CharactersModule({
  bookId, characters, charImages, editing, setEditing,
}: {
  bookId: number;
  characters: Entity[];
  charImages: Entity[];
  editing: Entity | null | "new";
  setEditing: (v: Entity | null | "new") => void;
}) {
  const toast = useToast();
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [tierFilter, setTierFilter] = useState("全部");
  const [factionFilter, setFactionFilter] = useState("全部");
  const [view, setView] = useState<"wall" | "list">("wall");
  const [archiveView, setArchiveView] = useState<ArchiveView>("active");
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkText, setBulkText] = useState("");
  const [bulkTier, setBulkTier] = useState("次要");
  const [bulkFaction, setBulkFaction] = useState("");
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const [genProgress, setGenProgress] = useState("");

  const factions = useMemo(() => [...new Set(characters.map((c) => c.category).filter(Boolean))], [characters]);
  const archivedCount = characters.filter(entityArchived).length;
  const activeCount = characters.length - archivedCount;
  const visible = characters.filter(
    (c) =>
      archiveViewMatch(archiveView, c) &&
      (tierFilter === "全部" || c.status === tierFilter) &&
      (factionFilter === "全部" || c.category === factionFilter) &&
      (!search.trim() ||
        [c.title, c.category, c.body, c.tags, dstr(c, "identity"), dstr(c, "location")].some((s) => s.includes(search.trim()))),
  );
  const tierOrder = (t: string) => TIERS.indexOf(t);
  const orderOf = (c: Entity) => (c.sortOrder > 0 ? c.sortOrder : 9999);
  const sorted = [...visible].sort((a, b) => orderOf(a) - orderOf(b) || tierOrder(a.status) - tierOrder(b.status) || a.id - b.id);
  const wall = useIncremental(sorted.length, `${search}|${tierFilter}|${factionFilter}|${view}|${archiveView}`);
  const shown = sorted.slice(0, wall.count);
  const noImage = characters.filter((c) => !c.imageKey && !defaultPortraitSet(c.title));

  const bulk = useMut(
    () =>
      api.bulkCreateCharacters({
        bookId,
        names: bulkText.split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean),
        tier: bulkTier,
        faction: bulkFaction.trim(),
      }),
    {
      success: "人物已批量创建",
      onSuccess: () => { setBulkOpen(false); setBulkText(""); },
    },
  );
  const del = useMut((id: number) => api.deleteEntity({ id }), {
    success: "人物已删除",
    onSuccess: () => setDeleting(null),
  });
  const archiveMut = useMut(
    (args: { id: number; archived: boolean }) => api.setArchived(args),
    {
      onSuccess: (_res, args) =>
        toast(args.archived ? "人物已归档，默认不再显示（切「归档」可找回）" : "已取消归档"),
    },
  );

  async function batchGenerate() {
    if (!noImage.length) return;
    let done = 0;
    for (const c of noImage) {
      setGenProgress(`正在生成头像 ${done + 1}/${noImage.length}：${c.title}`);
      try {
        const desc = [dstr(c, "appearance"), dstr(c, "identity"), c.category].filter(Boolean).join("，");
        const res = await generateBookImage(
          bookId, "character",
          `小说人物立绘：${c.title}${desc ? `，${desc}` : ""}，半身像，精致插画风`,
          "portrait", "character",
        );
        await api.updateEntity(entityPayload(c, { imageKey: res.key, imageId: res.imageId }));
        done += 1;
      } catch {
        toast(`${c.title} 的头像生成失败，跳过`);
      }
    }
    setGenProgress("");
    toast(`批量生成完成：${done}/${noImage.length} 张头像`);
    void qc.invalidateQueries({ queryKey: ["book"] });
    void qc.invalidateQueries({ queryKey: ["books"] });
  }

  return (
    <div>
      <SectionTitle
        right={
          <>
            <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 新建人物</button>
            <button type="button" className={btnCls} onClick={() => setBulkOpen(true)}>批量新建</button>
          </>
        }
      >
        人物
        <span className="ml-2 text-sm font-normal text-[var(--dim)]">共 {characters.length} 人 · 未归档 {activeCount} · 已归档 {archivedCount}</span>
      </SectionTitle>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <ArchiveToggle view={archiveView} onChange={setArchiveView} activeCount={activeCount} archivedCount={archivedCount} />
        <input aria-label="搜索人物" className={`${inputCls} min-w-36 flex-1`} placeholder="搜姓名、势力、身份、所在地…" value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label="按分层筛选人物" className={`${inputCls} w-auto`} value={tierFilter} onChange={(e) => setTierFilter(e.target.value)}>
          <option value="全部">全部分层</option>
          {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
        </select>
        <select aria-label="按势力筛选人物" className={`${inputCls} w-auto`} value={factionFilter} onChange={(e) => setFactionFilter(e.target.value)}>
          <option value="全部">全部势力</option>
          {factions.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <div className="flex gap-1.5">
          <button type="button" aria-pressed={view === "wall"} className={`${btnCls} ${view === "wall" ? "border-[var(--gold)] text-[var(--gold)]" : ""}`} onClick={() => setView("wall")}>卡片墙</button>
          <button type="button" aria-pressed={view === "list"} className={`${btnCls} ${view === "list" ? "border-[var(--gold)] text-[var(--gold)]" : ""}`} onClick={() => setView("list")}>列表</button>
        </div>
      </div>
      {noImage.length ? (
        <div className="mb-4 flex flex-wrap gap-2">
          <button type="button" className={btnCls} disabled={genProgress !== ""} onClick={() => void batchGenerate()}>
            {genProgress || `为 ${noImage.length} 个无图人物批量生成头像`}
          </button>
        </div>
      ) : null}

      {sorted.length === 0 ? (
        <Empty
          text={
            characters.length === 0
              ? "还没有人物。主角、配角、龙套都建进来，配上人物图，写新章前看一眼防穿帮。"
              : archiveView === "archived" && archivedCount === 0
                ? "还没有归档人物。卡片左下角的归档图标可以把暂时用不上的人物收起来，默认不再显示。"
                : archiveView === "active" && activeCount === 0
                  ? "未归档人物是空的，人物都在归档里——切到「归档」或「全部显示」查看。"
                  : "没有符合筛选的人物。"
          }
          action={characters.length === 0 ? <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 新建第一个人物</button> : undefined}
        />
      ) : view === "wall" ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
          {shown.map((c) => {
            const identity = dstr(c, "identity");
            const state = dstr(c, "state");
            const location = dstr(c, "location");
            const statusText = state || c.status;
            const dead = /已死亡|死亡|已死|身亡|殒命|战死/.test(state);
            const bio = c.body.trim();
            const bioText =
              (identity && bio && !bio.includes(identity) ? `${identity}。${bio}` : bio) ||
              [identity, dstr(c, "personality"), dstr(c, "arc"), dstr(c, "desire")].filter(Boolean).join("；") ||
              "暂无小传，点图片编辑补充。";
            return (
              <article key={c.id} className="flex flex-col overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
                <div className="relative shrink-0">
                  <div className="aspect-[4/3] w-full bg-[var(--bg-2)]">
                    {entityImageSet(c, defaultPortraitSet(c.title)) ? (
                      <SmartImg
                        set={entityImageSet(c, defaultPortraitSet(c.title)) as NonNullable<ReturnType<typeof entityImageSet>>}
                        alt={`${c.title}人物图`}
                        tier="thumb"
                        sizes="(min-width: 1024px) 280px, (min-width: 640px) 33vw, 50vw"
                        zoomable
                        className="h-full w-full object-cover object-[center_18%]"
                      />
                    ) : (
                      <div className="flex h-full flex-col items-center justify-center gap-1">
                        <span aria-hidden className="font-serif-cn text-5xl font-black text-[var(--gold)]">{c.title.slice(0, 1)}</span>
                        <span className="text-xs text-[var(--faint)]">暂无人物图</span>
                      </div>
                    )}
                  </div>
                  <span className="font-serif-cn pointer-events-none absolute left-2 top-2 max-w-[calc(100%-3.5rem)] truncate rounded-md bg-black/55 px-2 py-0.5 text-base font-bold leading-6 text-[#fff7ee] backdrop-blur-sm">
                    {c.title}
                  </span>
                  <button
                    type="button"
                    aria-label={`编辑人物 ${c.title}`}
                    title="编辑人物"
                    className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-[#fff7ee] backdrop-blur-sm transition hover:bg-[var(--gold)] hover:text-black"
                    onClick={() => setEditing(c)}
                  >
                    <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    aria-label={`${entityArchived(c) ? "取消归档" : "归档"}人物 ${c.title}`}
                    title={entityArchived(c) ? "取消归档" : "归档（隐藏不删除）"}
                    className="absolute bottom-2 left-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-[#fff7ee] backdrop-blur-sm transition hover:bg-[var(--gold)] hover:text-black"
                    onClick={() => archiveMut.mutate({ id: c.id, archived: !entityArchived(c) })}
                  >
                    <ArchiveIcon />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除人物 ${c.title}`}
                    title="删除人物"
                    className="absolute right-2 top-2 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-[#fff7ee] backdrop-blur-sm transition hover:bg-[var(--accent)]"
                    onClick={() => setDeleting(c)}
                  >
                    <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M3 6h18" />
                      <path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" />
                      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
                      <path d="M10 11v6M14 11v6" />
                    </svg>
                  </button>
                </div>
                <div className="flex h-[10.75rem] flex-col gap-1 px-2.5 py-2">
                  <div className="flex min-w-0 items-center gap-1.5 text-xs leading-5">
                    <span
                      title={statusText || undefined}
                      className={`min-w-0 flex-1 truncate font-medium ${dead ? "text-[#e07a63]" : "text-[var(--gold)]"}`}
                    >
                      {statusText || "未分层"}
                    </span>
                    {entityArchived(c) ? (
                      <span className="shrink-0 rounded-full border border-[var(--gold)] px-1.5 py-px text-[11px] leading-4 text-[var(--gold)]">
                        已归档
                      </span>
                    ) : null}
                    {c.category ? (
                      <span className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-px text-[11px] leading-4 text-[var(--dim)]">
                        {c.category}
                      </span>
                    ) : null}
                  </div>
                  {location ? (
                    <p title={location} className="truncate text-[11px] leading-4 text-[var(--faint)]">
                      现在在：{location}
                    </p>
                  ) : null}
                  <p title={bioText} className={`${location ? "line-clamp-6" : "line-clamp-7"} text-[13px] leading-[1.45] text-[var(--dim)]`}>
                    {bioText}
                  </p>
                </div>
              </article>
            );
          })}
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {shown.map((c) => (
            <li key={c.id} className="flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5">
              <Avatar name={c.title} url={pickUrl(entityImageSet(c, defaultPortraitSet(c.title)), "thumb")} size={48} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <b className="font-serif-cn">{c.title}</b>
                  <span className={chipCls}>{c.status || "未分层"}</span>
                  {c.category ? <span className={chipCls}>{c.category}</span> : null}
                </div>
                <p className="truncate text-sm text-[var(--dim)]">
                  {[dstr(c, "identity"), dstr(c, "location") ? `在${dstr(c, "location")}` : "", dstr(c, "state")].filter(Boolean).join(" · ") || c.body || "暂无说明"}
                </p>
              </div>
              <button type="button" className={btnCls} onClick={() => setEditing(c)}>编辑</button>
              <button type="button" className={btnCls} onClick={() => archiveMut.mutate({ id: c.id, archived: !entityArchived(c) })}>
                {entityArchived(c) ? "取消归档" : "归档"}
              </button>
              <button type="button" className={btnCls} onClick={() => setDeleting(c)}>删除</button>
            </li>
          ))}
        </ul>
      )}

      {wall.hasMore ? (
        <div ref={wall.sentinelRef} className="mt-5 flex justify-center">
          <button type="button" className={btnCls} onClick={wall.showMore}>
            显示更多人物（已显示 {wall.count} / {sorted.length}）
          </button>
        </div>
      ) : null}

      {editing !== null ? (
        <CharacterEditor
          bookId={bookId}
          character={editing === "new" ? null : editing}
          charImages={editing === "new" ? [] : charImages.filter((i) => i.data.characterId === editing.id)}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {bulkOpen ? (
        <Modal title="批量新建人物" onClose={() => setBulkOpen(false)}>
          <div className="flex flex-col gap-4">
            <Field label="人物名字（一行一个，也可用逗号分隔）">
              <textarea aria-label="批量人物名字" className={inputCls} rows={8} placeholder={"张三\n李四\n王五"} value={bulkText} onChange={(e) => setBulkText(e.target.value)} />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="统一分层">
                <select aria-label="批量分层" className={inputCls} value={bulkTier} onChange={(e) => setBulkTier(e.target.value)}>
                  {TIERS.map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </Field>
              <Field label="统一势力（可选）">
                <input {...FIELDS.bulkCreateCharacters.faction} aria-label="批量势力" className={inputCls} placeholder="如：青云宗" value={bulkFaction} onChange={(e) => setBulkFaction(e.target.value)} />
              </Field>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnCls} onClick={() => setBulkOpen(false)}>取消</button>
              <button
                type="button"
                className={primaryBtnCls}
                disabled={bulk.isPending || !bulkText.trim()}
                onClick={() => bulk.mutate(undefined as never)}
              >
                {bulk.isPending ? "创建中…" : "批量创建"}
              </button>
            </div>
          </div>
        </Modal>
      ) : null}
      {deleting ? (
        <ConfirmModal
          title="删除这个人物？"
          body={`「${deleting.title}」的人物卡会被删除，关系图和地图上涉及他的连线/标记会失去指向。确定吗？`}
          confirmLabel="确认删除"
          pending={del.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.id)}
        />
      ) : null}
    </div>
  );
}
