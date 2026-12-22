// 书架「写作提示词」页：怎么写修仙小说的条目库（kind=writing_prompt，跨书共用），可增删改。
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { dstr, type Entity } from "./lib";
import { ConfirmModal, Empty, btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast } from "./ui";
import { EntityEditor } from "./editor";

export const WRITING_CATEGORIES = [
"本书专用·第零条", "本书专用·开篇", "本书专用·节奏", "本书专用·章节", "本书专用·爽点与期待",
"本书专用·大纲与升级", "本书专用·人物", "本书专用·避坑", "本书专用·番茄平台要点", "本书专用·写章自检",
"开篇", "节奏", "章节", "爽点与期待", "大纲与升级", "人物", "避坑", "番茄平台要点",
];

/**
* 书架级「怎么写修仙小说 · 写作提示词」页：给 Muse 写书时查的提示词库，
* 条目化存储（kind=writing_prompt，跨书共用），Wong 可增删改，后续继续收集。
*/
export function WritingGuide({ onBack}: { onBack: () => void}) {
const query = useQuery({ queryKey: ["writing-prompts"], queryFn: () => api.listWritingPrompts({})});
const toast = useToast();
const qc = useQueryClient();
const refresh = () => void qc.invalidateQueries({ queryKey: ["writing-prompts"]});
const [search, setSearch] = useState("");
const [category, setCategory] = useState("全部");
const [editing, setEditing] = useState<Entity | null | "new">(null);
const [deleting, setDeleting] = useState<Entity | null>(null);

const seed = useMut(() => api.seedWritingPrompts({}), { success: "预置提示词已载入", onSuccess: refresh});
const del = useMut((id: number) => api.deleteEntity({ id}), {
success: "已删除",
onSuccess: () => { setDeleting(null); refresh();},
});

const prompts = useMemo(() => query.data?.prompts?? [], [query.data]);
const categories = useMemo(() => {
const present = [...new Set(prompts.map((p) => p.category || "未分类"))];
const ordered = WRITING_CATEGORIES.filter((c) => present.includes(c));
return [...ordered,...present.filter((c) =>!WRITING_CATEGORIES.includes(c))];
}, [prompts]);

const visible = useMemo(() => {
let list = prompts;
if (category!== "全部") list = list.filter((p) => (p.category || "未分类") === category);
const q = search.trim();
if (q) list = list.filter((p) => [p.title, p.body, p.tags, p.category].some((s) => s.includes(q)));
return list;
}, [prompts, category, search]);

const grouped = useMemo(() => {
const map = new Map<string, Entity[]>();
for (const p of visible) {
const key = p.category || "未分类";
map.set(key, [...(map.get(key)?? []), p]);
}
return [...map.entries()].sort((a, b) => {
const ia = WRITING_CATEGORIES.indexOf(a[0]);
const ib = WRITING_CATEGORIES.indexOf(b[0]);
return (ia === -1? 99: ia) - (ib === -1? 99: ib);
});
}, [visible]);

async function copyPrompt(p: Entity) {
const text = `\n${p.body}`;
try {
await navigator.clipboard.writeText(text);
toast("提示词已复制");
} catch {
toast("复制失败，长按选中文字手动复制");
}
}

return (
<div className="fade-in">
<div className="mb-3 flex flex-wrap items-center gap-3">
<button type="button" className={btnCls} onClick={onBack}>← 回书架</button>
<h1 className="font-serif-cn text-2xl font-black">怎么写修仙小说 · 写作提示词</h1>
<span className="text-sm text-[var(--dim)]">共 {prompts.length} 条</span>
<button type="button" className={`${primaryBtnCls} ml-auto`} onClick={() => setEditing("new")}>＋ 加一条</button>
</div>
<p className="mb-4 max-w-3xl text-sm leading-relaxed text-[var(--dim)]">
这是给 Muse 写书时查的提示词库：开篇、节奏、爽点、大纲这些「小说该怎么写」的要点都收在这里，
写章前按分类查、点「复制」就能把提示词带走。内容来自番茄官方作家课堂/作者创作指南的公开要点与各网文平台通用教学共识的整理，
每条标注了来源；平台规则（签约、推荐、活动）以番茄作家后台当期提示为准，这里不写死数字。Wong 可以随时增删改，后续收集到新的继续往里加。
</p>

<div className="mb-4 flex flex-wrap items-center gap-2">
<input
aria-label="搜索写作提示词"
className={`${inputCls} min-w-40 flex-1 sm:max-w-72`}
placeholder="搜提示词，如：钩子、开篇、爽点…"
value={search}
onChange={(e) => setSearch(e.target.value)}
/>
{["全部",...categories].map((c) => (
<button
key={c}
type="button"
aria-pressed={category === c}
className={`rounded-full border px-3 py-1.5 text-sm transition ${
category === c
? "border-[var(--gold)] bg-[var(--gold-soft)] text-[var(--gold)]"
: "border-[var(--border-2)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"
}`}
onClick={() => setCategory(c)}
>
{c}
{c!== "全部"? <span className="ml-1 text-xs opacity-70">{prompts.filter((p) => (p.category || "未分类") === c).length}</span>: null}
</button>
))}
</div>

{query.isPending? (
<p className="py-16 text-center text-[var(--dim)]">正在打开提示词库…</p>
): query.error? (
<div className="py-16 text-center">
<p className="text-[var(--dim)]">提示词库没打开：{query.error.message}</p>
<button type="button" className={`${btnCls} mt-4`} onClick={() => void query.refetch()}>重试</button>
</div>
): prompts.length === 0? (
<Empty
text="提示词库还是空的。先载入预置的一套（开篇、节奏、章节、爽点、大纲、人物、避坑、番茄平台要点），之后随时增删改。"
action={
<button type="button" className={primaryBtnCls} disabled={seed.isPending} onClick={() => seed.mutate(undefined as never)}>
{seed.isPending? "载入中…": "载入预置提示词"}
</button>
}
/>
): visible.length === 0? (
<Empty text="没有符合搜索的提示词，换个关键词或分类试试。" />
): (
grouped.map(([cat, items]) => (
<section key={cat} className="mb-6" aria-label={`${cat}提示词`}>
<h2 className="font-serif-cn mb-2.5 flex items-baseline gap-2 text-lg font-bold">
{cat}
<span className="text-sm font-normal text-[var(--faint)]">{items.length} 条</span>
</h2>
<div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
{items.map((p) => (
<article key={p.id} className="flex flex-col rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
<div className="flex items-start justify-between gap-2">
<h3 className="font-serif-cn font-bold">{p.title || "未命名提示词"}</h3>
<span className={`${chipCls} shrink-0`}>{p.category || "未分类"}</span>
</div>
<p className="mt-1.5 flex-1 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{p.body}</p>
{dstr(p, "source")? (
<p className="mt-2 text-xs text-[var(--faint)]">来源：{dstr(p, "source")}</p>
): null}
<div className="mt-3 flex flex-wrap gap-2">
<button type="button" className={btnCls} aria-label={`复制提示词「${p.title}」`} onClick={() => void copyPrompt(p)}>复制提示词</button>
<button type="button" className={btnCls} onClick={() => setEditing(p)}>编辑</button>
<button type="button" className={btnCls} onClick={() => setDeleting(p)}>删除</button>
</div>
</article>
))}
</div>
</section>
))
)}

{editing!== null? (
<EntityEditor
heading={editing === "new"? "加一条写作提示词": "编辑提示词"}
bookId={null}
kind="writing_prompt"
entity={editing === "new"? null: editing}
defaults={editing === "new"? { category: category === "全部"? "开篇": category}: undefined}
fields={[
{ key: "title", label: "提示词标题", required: true, placeholder: "一句话概括，如：章末双钩子"},
{ key: "category", label: "分类", type: "combo", options: WRITING_CATEGORIES, placeholder: "选已有分类或输入新分类"},
{ key: "body", label: "提示词内容", type: "textarea", rows: 6, placeholder: "写成可以直接照着做的指令：写什么、怎么判断好坏、避什么坑"},
{ key: "data.source", label: "来源标注", placeholder: "如：番茄官方作家课堂公开要点 / 本书约定（Wong 定）"},
{ key: "tags", label: "标签", placeholder: "用空格分隔，方便搜索"},
]}
onClose={() => { setEditing(null); refresh();}}
/>
): null}
{deleting? (
<ConfirmModal
title="删除这条提示词？"
body={`「${deleting.title}」会被删除，不能恢复。只是暂时不用可以先留着，搜索时跳过即可。`}
confirmLabel="确认删除"
pending={del.isPending}
onCancel={() => setDeleting(null)}
onConfirm={() => del.mutate(deleting.id)}
/>
): null}
</div>
);
}
