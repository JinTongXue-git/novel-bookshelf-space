// Markdown 文档模块（设定/大纲/伏笔/时间线）：资源库式文档墙，
// 点开即所见即所得编辑（Tiptap，点哪改哪、自动保存），底层存 Markdown 原文。
// 卡片底部只留分类/状态标记与更新时间，不重复标题（Wong 定）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Markdown } from "tiptap-markdown";
import { api } from "./api";
import {
  FORESHADOW_STATUSES, OUTLINE_LEVELS, OUTLINE_STATUSES, SETTING_CATEGORIES,
  dnum, dstr, entityPayload,
  type Entity,
} from "./lib";
import { ConfirmModal, Empty, btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast } from "./ui";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

/* =====================================================================
   Markdown 文档库（2026-12-22 Wong 定）
   设定 / 大纲 / 伏笔 / 时间线在底层就是 Markdown 文档：
   每篇文档一条 kind="markdown_doc" 记录，category=所属模块（设定/大纲/
   伏笔/时间线），body=含标题的完整 Markdown 原文，data.module 标模块、
   data.category 标二级分类/层级。页面是资源库式文档墙：卡片预览 +
   点开看渲染好的文档。迁移前的旧条目（setting/outline/foreshadow/
   timeline）也按文档显示，保存时自动转成 markdown_doc，不丢内容。
   ===================================================================== */

export type DocModuleKey = "setting" | "outline" | "foreshadow" | "timeline";

export const DOC_MODULE_LABEL: Record<DocModuleKey, string> = {
  setting: "设定",
  outline: "大纲",
  foreshadow: "伏笔",
  timeline: "时间线",
};

const LEGACY_KINDS: Record<DocModuleKey, string[]> = {
  setting: ["setting"],
  outline: ["outline"],
  foreshadow: ["foreshadow", "foreshadowing"],
  timeline: ["timeline"],
};

export function isDocOf(e: Entity, module: DocModuleKey): boolean {
  if (e.kind === "markdown_doc") {
    return dstr(e, "module") === module || e.category === DOC_MODULE_LABEL[module];
  }
  return LEGACY_KINDS[module].includes(e.kind);
}

/** 文档二级分类/层级：新文档在 data.category，旧条目在 category 列。 */
export function docSubcategory(e: Entity): string {
  return dstr(e, "category") || (e.kind === "markdown_doc" ? "" : e.category);
}

function legacyBody(e: Entity): string {
  return e.body || e.content || dstr(e, "content");
}

/** 旧条目拼成与迁移后一致的 Markdown 文档原文。 */
export function composeDocMarkdown(e: Entity, module: DocModuleKey): string {
  if (e.kind === "markdown_doc") return e.body;
  const meta: string[] = [];
  const sub = docSubcategory(e);
  if (sub && sub !== DOC_MODULE_LABEL[module]) meta.push(`分类：${sub}`);
  if (e.status) meta.push(`状态：${e.status}`);
  if (module === "outline") {
    if (dstr(e, "hook")) meta.push(`爽点/钩子：${dstr(e, "hook")}`);
    if (dstr(e, "cliff")) meta.push(`章末悬念：${dstr(e, "cliff")}`);
  }
  if (module === "foreshadow") {
    if (dnum(e, "plantedChapter")) meta.push(`埋设：第${dnum(e, "plantedChapter")}章`);
    if (dnum(e, "recoverChapter")) meta.push(`计划回收：第${dnum(e, "recoverChapter")}章`);
  }
  if (module === "timeline") {
    if (dstr(e, "chapter")) meta.push(`章节：${dstr(e, "chapter")}`);
    if (dstr(e, "location")) meta.push(`地点：${dstr(e, "location")}`);
    if (dstr(e, "people")) meta.push(`在场人物：${dstr(e, "people")}`);
  }
  if (e.tags) meta.push(`标签：${e.tags}`);
  const parts = [`# ${e.title || "未命名"}`];
  if (meta.length) parts.push(`> ${meta.join(" · ")}`);
  const body = legacyBody(e).trim();
  if (body) parts.push(body);
  return parts.join("\n\n");
}

function ensureH1(md: string, title: string): string {
  const trimmed = md.replace(/^\s+/, "");
  if (/^#\s+/.test(trimmed)) return trimmed.replace(/^#\s+.*/, `# ${title}`);
  return trimmed ? `# ${title}\n\n${trimmed}` : `# ${title}\n`;
}

function fmtRelative(iso: string): string {
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diff = Date.now() - t;
  if (diff < 60_000) return "刚刚";
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)}分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)}小时前`;
  if (diff < 30 * 86400_000) return `${Math.floor(diff / 86400_000)}天前`;
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/* ---------- Markdown 渲染（无第三方库，解析成 React 节点） ---------- */

function mdInline(text: string, keyBase: string): ReactNode[] {
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(~~[^~]+~~)|(\*[^*\n]+\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const key = `${keyBase}-${i++}`;
    if (tok.startsWith("`")) {
      out.push(
        <code key={key} className="rounded bg-[var(--surface-2)] px-1 py-0.5 font-mono text-[0.88em] text-[var(--gold)]">
          {tok.slice(1, -1)}
        </code>,
      );
    } else if (tok.startsWith("**")) {
      out.push(<strong key={key} className="font-bold text-[var(--text)]">{mdInline(tok.slice(2, -2), key)}</strong>);
    } else if (tok.startsWith("~~")) {
      out.push(<del key={key} className="text-[var(--faint)]">{mdInline(tok.slice(2, -2), key)}</del>);
    } else if (tok.startsWith("*")) {
      out.push(<em key={key}>{mdInline(tok.slice(1, -1), key)}</em>);
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok);
      const label = link?.[1] ?? tok;
      const url = link?.[2] ?? "";
      out.push(
        /^https?:\/\//.test(url) ? (
          <a key={key} href={url} target="_blank" rel="noreferrer" className="text-[var(--gold)] underline underline-offset-2">
            {label}
          </a>
        ) : (
          label
        ),
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

interface ListItem {
  text: string;
  children: ListItem[];
  ordered: boolean;
}

function parseList(lines: string[], start: number): { items: ListItem[]; next: number } {
  const items: ListItem[] = [];
  let i = start;
  const baseIndent = (/^(\s*)/.exec(lines[start] ?? "")?.[1] ?? "").length;
  while (i < lines.length) {
    const line = lines[i] ?? "";
    const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (!m) break;
    const indent = (m[1] ?? "").length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      const sub = parseList(lines, i);
      const parent = items[items.length - 1];
      if (parent) parent.children.push(...sub.items);
      i = sub.next;
      continue;
    }
    items.push({ text: m[3] ?? "", children: [], ordered: /\d/.test(m[2] ?? "") });
    i++;
    // 列表项的续行（缩进的非列表行）并入本项
    while (i < lines.length) {
      const cont = lines[i] ?? "";
      if (!cont.trim() || /^(\s*)([-*+]|\d+[.)])\s+/.test(cont)) break;
      if (!/^\s{2,}/.test(cont)) break;
      const cur = items[items.length - 1];
      if (cur) cur.text += `\n${cont.trim()}`;
      i++;
    }
  }
  return { items, next: i };
}

function renderList(items: ListItem[], keyBase: string): ReactNode {
  const ordered = items[0]?.ordered ?? false;
  const Tag = ordered ? "ol" : "ul";
  return (
    <Tag key={keyBase} className={`my-2 space-y-1.5 pl-6 ${ordered ? "list-decimal" : "list-disc"}`}>
      {items.map((it, idx) => (
        <li key={idx} className="leading-7 marker:text-[var(--gold)]">
          {it.text.split("\n").map((seg, si) => (
            <span key={si}>
              {si > 0 ? <br /> : null}
              {mdInline(seg, `${keyBase}-${idx}-${si}`)}
            </span>
          ))}
          {it.children.length ? renderList(it.children, `${keyBase}-${idx}`) : null}
        </li>
      ))}
    </Tag>
  );
}

export function MarkdownView({ source }: { source: string }) {
  const blocks = useMemo(() => {
    const lines = source.replace(/\r\n/g, "\n").split("\n");
    const out: ReactNode[] = [];
    let i = 0;
    const key = () => `b${out.length}`;
    while (i < lines.length) {
      const line = lines[i] ?? "";
      if (!line.trim()) {
        i++;
        continue;
      }
      if (/^```/.test(line.trim())) {
        const buf: string[] = [];
        i++;
        while (i < lines.length && !/^```/.test((lines[i] ?? "").trim())) {
          buf.push(lines[i] ?? "");
          i++;
        }
        i++;
        out.push(
          <pre key={key()} className="my-3 overflow-x-auto rounded-lg bg-[var(--bg-2)] p-3.5 font-mono text-sm leading-6 text-[var(--dim)]">
            {buf.join("\n")}
          </pre>,
        );
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const level = (heading[1] ?? "#").length;
        const text = heading[2] ?? "";
        const cls =
          level === 1
            ? "font-serif-cn mb-3 mt-1 text-[26px] font-black leading-snug"
            : level === 2
              ? "font-serif-cn mb-2 mt-7 text-xl font-bold leading-snug"
              : level === 3
                ? "font-serif-cn mb-1.5 mt-5 text-lg font-bold"
                : "mb-1 mt-4 font-bold text-[var(--gold)]";
        const Tag = (`h${Math.min(level, 4)}`) as "h1" | "h2" | "h3" | "h4";
        out.push(<Tag key={key()} className={cls}>{mdInline(text, key())}</Tag>);
        i++;
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        out.push(<hr key={key()} className="my-5 border-[var(--border-2)]" />);
        i++;
        continue;
      }
      if (/^\s*\|/.test(line) && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1] ?? "") && (lines[i + 1] ?? "").includes("-")) {
        const rows: string[][] = [];
        while (i < lines.length && /^\s*\|/.test(lines[i] ?? "")) {
          const cells = (lines[i] ?? "").trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
          i++;
        }
        const [head, ...body] = rows;
        out.push(
          <div key={key()} className="my-3 overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full border-collapse text-sm leading-6">
              {head ? (
                <thead>
                  <tr className="bg-[var(--surface-2)]">
                    {head.map((c, j) => (
                      <th key={j} className="border-b border-[var(--border)] px-3 py-1.5 text-left font-bold">
                        {mdInline(c, `${key()}-h${j}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
              ) : null}
              <tbody>
                {body.map((r, ri) => (
                  <tr key={ri} className={ri % 2 ? "bg-[var(--bg-2)]" : ""}>
                    {r.map((c, j) => (
                      <td key={j} className="border-b border-[var(--border)] px-3 py-1.5 align-top">
                        {mdInline(c, `${key()}-${ri}-${j}`)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>,
        );
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        const buf: string[] = [];
        while (i < lines.length && /^\s*>\s?/.test(lines[i] ?? "")) {
          buf.push((lines[i] ?? "").replace(/^\s*>\s?/, ""));
          i++;
        }
        out.push(
          <blockquote key={key()} className="my-3 rounded-r-lg border-l-[3px] border-[var(--gold)] bg-[var(--gold-soft)] py-1 pl-4 pr-3 text-[var(--dim)]">
            <MarkdownView source={buf.join("\n")} />
          </blockquote>,
        );
        continue;
      }
      if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
        const { items, next } = parseList(lines, i);
        out.push(renderList(items, key()));
        i = next;
        continue;
      }
      const para: string[] = [line.trim()];
      i++;
      while (i < lines.length) {
        const l = lines[i] ?? "";
        if (!l.trim()) break;
        if (/^(#{1,6})\s+/.test(l) || /^\s*>\s?/.test(l) || /^\s*([-*+]|\d+[.)])\s+/.test(l) || /^```/.test(l.trim()) || /^\s*\|/.test(l)) break;
        para.push(l.trim());
        i++;
      }
      out.push(
        <p key={key()} className="my-2.5 leading-8">
          {para.map((seg, si) => (
            <span key={si}>
              {si > 0 ? <br /> : null}
              {mdInline(seg, `${key()}-${si}`)}
            </span>
          ))}
        </p>,
      );
    }
    return out;
  }, [source]);
  return <div className="text-[15px] text-[var(--text)]">{blocks}</div>;
}

/* ---------- 文档卡片（资源库式预览） ---------- */

function previewLines(md: string): string[] {
  return md
    .split("\n")
    .map((l) =>
      l
        .replace(/^#{1,6}\s+/, "")
        .replace(/^\s*>\s?/, "")
        .replace(/^\s*[-*+]\s+/, "• ")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .slice(0, 18);
}

interface DocField {
  key: string; // category | status | tags | sortOrder | data.xxx
  label: string;
  type?: "text" | "number" | "select" | "combo";
  options?: string[];
  placeholder?: string;
  hint?: string;
}

interface DocLibraryProps {
  bookId: number;
  module: DocModuleKey;
  items: Entity[];
  addLabel: string;
  emptyText: string;
  searchPlaceholder: string;
  filters: { value: string; label: string; count: number }[];
  filterMatch: (e: Entity, filter: string) => boolean;
  fields: (items: Entity[]) => DocField[];
  defaults: (filter: string) => { title?: string; values?: Record<string, string> };
  sections?: (visible: Entity[], filter: string, searching: boolean) => { title: string; items: Entity[] }[];
  recent?: boolean;
  alertFor?: (e: Entity) => string | null;
  quickActions?: (e: Entity, act: (patch: Partial<Entity> & { data?: Record<string, unknown> }) => void) => ReactNode;
  extraToolbar?: (filter: string, setFilter: (f: string) => void) => ReactNode;
  focusId?: number | null;
  clearFocus?: () => void;
}

function fieldValue(e: Entity, key: string): string {
  if (key === "category") return docSubcategory(e);
  if (key === "status") return e.status;
  if (key === "tags") return e.tags;
  if (key === "sortOrder") return String(e.sortOrder);
  if (key.startsWith("data.")) return dstr(e, key.slice(5)) || (dnum(e, key.slice(5)) ? String(dnum(e, key.slice(5))) : "");
  return "";
}

function DocLibrary(props: DocLibraryProps) {
  const { bookId, module, items } = props;
  const label = DOC_MODULE_LABEL[module];
  const toast = useToast();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("全部");
  const [openId, setOpenId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState<Entity | null>(null);
  const [pendingOpenId, setPendingOpenId] = useState<number | null>(null);

  const del = useMut((id: number) => api.deleteEntity({ id }), {
    success: "文档已删除",
    onSuccess: () => {
      setDeleting(null);
      setOpenId(null);
    },
  });
  const quick = useMut((args: { e: Entity; patch: Partial<Entity> & { data?: Record<string, unknown> } }) => {
    const { e, patch } = args;
    const data: Record<string, unknown> = { ...e.data, ...(patch.data ?? {}), module, category: docSubcategory(e) };
    delete data.content;
    return api.updateEntity(
      entityPayload(e, {
        ...patch,
        kind: "markdown_doc",
        category: label,
        body: patch.body ?? composeDocMarkdown(e, module),
        data,
      }),
    );
  });

  const createDoc = useMut(async () => {
    const defaults = props.defaults(filter);
    const title = defaults.title?.trim() || `未命名${label}文档`;
    const data: Record<string, unknown> = { module };
    let status = "";
    let tags = "";
    let sortOrder = 0;
    let subcategory = "";
    for (const f of props.fields(items)) {
      const raw = (defaults.values?.[f.key] ?? "").trim();
      if (!raw) continue;
      if (f.key === "category") subcategory = raw;
      else if (f.key === "status") status = raw;
      else if (f.key === "tags") tags = raw;
      else if (f.key === "sortOrder") sortOrder = Number(raw) || 0;
      else if (f.key.startsWith("data.")) data[f.key.slice(5)] = f.type === "number" ? Number(raw) || 0 : raw;
    }
    data.category = subcategory;
    const res = await api.createEntity({
      bookId, kind: "markdown_doc", title, category: label, status,
      body: `# ${title}\n\n`, tags, sortOrder, data, imageKey: null,
    });
    return res.id;
  }, {
    success: "文档已建好，直接在页面上写就行",
    onSuccess: (id) => setPendingOpenId(id),
  });

  useEffect(() => {
    if (props.focusId != null && items.some((e) => e.id === props.focusId)) {
      setOpenId(props.focusId);
      props.clearFocus?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.focusId, items]);

  useEffect(() => {
    if (pendingOpenId != null && items.some((e) => e.id === pendingOpenId)) {
      setOpenId(pendingOpenId);
      setPendingOpenId(null);
    }
  }, [pendingOpenId, items]);

  const searching = search.trim().length > 0;
  const visible = items.filter((e) => {
    if (!props.filterMatch(e, filter)) return false;
    if (!searching) return true;
    const hay = [e.title, docSubcategory(e), e.status, e.tags, composeDocMarkdown(e, module)].join(" ").toLowerCase();
    return search.trim().toLowerCase().split(/\s+/).every((t) => hay.includes(t));
  });

  const openDoc = openId != null ? items.find((e) => e.id === openId) ?? null : null;

  const download = (e: Entity) => {
    const blob = new Blob([composeDocMarkdown(e, module)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(e.title || "未命名").replace(/[\\/:*?"<>|]/g, "_")}.md`;
    a.click();
    URL.revokeObjectURL(url);
    toast("Markdown 文档已下载");
  };

  /* ----- 文档页：打开即所见即所得直接编辑，自动保存 ----- */
  if (openDoc) {
    return (
      <>
        <DocPage
          key={openDoc.id}
          module={module}
          doc={openDoc}
          fields={props.fields(items)}
          alert={props.alertFor?.(openDoc) ?? null}
          quickActions={props.quickActions}
          onBack={() => setOpenId(null)}
          onDownload={() => download(openDoc)}
          onDelete={() => setDeleting(openDoc)}
          onQuick={(patch) => quick.mutate({ e: openDoc, patch })}
        />
        {deleting ? (
          <ConfirmModal
            title="删除这篇文档？"
            body={`「${deleting.title || "未命名"}.md」会被删除，不能恢复。`}
            confirmLabel="确认删除"
            pending={del.isPending}
            onCancel={() => setDeleting(null)}
            onConfirm={() => del.mutate(deleting.id)}
          />
        ) : null}
      </>
    );
  }

  /* ----- 文档墙 ----- */
  let sections: { title: string; items: Entity[] }[];
  if (props.sections) {
    sections = props.sections(visible, filter, searching);
  } else if (props.recent && !searching && filter === "全部" && visible.length >= 7) {
    const recent = [...visible].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 3);
    sections = [
      { title: "最近更新", items: recent },
      { title: "全部文档", items: visible },
    ];
  } else {
    sections = [{ title: "", items: visible }];
  }

  const card = (e: Entity) => {
    const alert = props.alertFor?.(e);
    const sub = docSubcategory(e);
    const lines = previewLines(composeDocMarkdown(e, module));
    return (
      <button
        key={e.id}
        type="button"
        aria-label={`打开文档「${e.title || "未命名"}」`}
        className={`group flex flex-col overflow-hidden rounded-2xl border bg-[var(--surface)] text-left shadow-sm transition hover:border-[var(--gold)] ${alert ? "border-[var(--accent)]" : "border-[var(--border)]"}`}
        onClick={() => setOpenId(e.id)}
      >
        <div className="relative h-36 overflow-hidden px-3.5 pt-3 sm:h-44">
          <p className="font-serif-cn mb-1 line-clamp-2 text-[13px] font-bold leading-snug text-[var(--text)]">{e.title || "未命名"}</p>
          {lines.slice(1).map((l, idx) => (
            <p key={idx} className="truncate text-[11px] leading-[1.55] text-[var(--dim)]">{l}</p>
          ))}
          {lines.length <= 1 ? <p className="text-[11px] text-[var(--faint)]">（空文档）</p> : null}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-[var(--surface)] to-transparent" />
        </div>
        <div className="flex items-center gap-1.5 border-t border-[var(--border)] px-3.5 py-2.5">
          {sub && sub !== label ? (
            <span className="shrink-0 whitespace-nowrap rounded-full border border-[var(--gold)] px-2 py-0.5 text-xs font-semibold text-[var(--gold)]">{sub}</span>
          ) : null}
          {e.status ? (
            <span className={`shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium ${e.status === "已锁定" || e.status === "已回收" ? "border-[var(--green)] text-[var(--green)]" : e.status === "未回收" ? "border-[var(--accent)] text-[var(--accent)]" : "border-[var(--border-2)] text-[var(--dim)]"}`}>
              {e.status}
            </span>
          ) : null}
          {alert ? <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs font-bold text-white">超期</span> : null}
          <span className="ml-auto shrink-0 whitespace-nowrap text-xs text-[var(--faint)]">{fmtRelative(e.updatedAt)}</span>
        </div>
      </button>
    );
  };

  return (
    <div className="fade-in">
      <div className="mb-4 flex flex-wrap items-end gap-x-3 gap-y-2">
        <h2 className="font-serif-cn text-[28px] font-black leading-none">{label}文档</h2>
        <span className="pb-0.5 text-sm text-[var(--faint)]">{items.length} 篇 Markdown</span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <input
            aria-label={props.searchPlaceholder}
            className={`${inputCls} w-44 sm:w-56`}
            placeholder={props.searchPlaceholder}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <button type="button" className={primaryBtnCls} onClick={() => createDoc.mutate(undefined as never)} disabled={createDoc.isPending}>
            ＋ {props.addLabel}
          </button>
        </div>
      </div>

      {props.filters.length > 1 || props.extraToolbar ? (
        <div className="mb-5 flex flex-wrap items-center gap-1.5">
          {props.filters.map((f) => (
            <button
              key={f.value}
              type="button"
              aria-pressed={filter === f.value}
              aria-label={`只看「${f.label}」，共 ${f.count} 篇`}
              className={`rounded-full border px-3 py-1.5 text-sm transition ${
                filter === f.value
                  ? "border-[var(--accent)] bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                  : "border-[var(--border)] text-[var(--dim)] hover:bg-[var(--surface)] hover:text-[var(--text)]"
              }`}
              onClick={() => setFilter(f.value)}
            >
              {f.label} <span className="text-xs opacity-70">{f.count}</span>
            </button>
          ))}
          {props.extraToolbar?.(filter, setFilter)}
        </div>
      ) : null}

      {visible.length === 0 ? (
        <Empty
          text={items.length === 0 ? props.emptyText : "没有符合筛选的文档。"}
          action={
            items.length === 0 ? (
              <button type="button" className={primaryBtnCls} onClick={() => createDoc.mutate(undefined as never)} disabled={createDoc.isPending}>＋ {props.addLabel}</button>
            ) : undefined
          }
        />
      ) : (
        sections
          .filter((s) => s.items.length > 0)
          .map((s) => (
            <section key={s.title || "all"} className="mb-7">
              {s.title ? <h3 className="font-serif-cn mb-3 text-lg font-bold">{s.title}</h3> : null}
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 xl:grid-cols-4">
                {s.items.map(card)}
              </div>
            </section>
          ))
      )}
    </div>
  );
}

/* ---------- 文档页：所见即所得直接编辑（Tiptap + tiptap-markdown） ----------
   打开就是排版好的文档，点哪改哪，工具栏排版，自动保存；
   底层存的仍是 Markdown 原文（body），标题取正文第一个一级标题。 */

function ToolbarBtn({
  label, title, active, disabled, onClick, children,
}: {
  label: string; title: string; active?: boolean; disabled?: boolean;
  onClick: () => void; children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active ?? undefined}
      title={title}
      disabled={disabled}
      className={`flex h-9 min-w-9 items-center justify-center rounded-lg px-2 text-[15px] transition disabled:opacity-35 ${
        active ? "bg-[var(--gold-soft)] font-bold text-[var(--gold)]" : "text-[var(--dim)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
      }`}
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function getEditorMarkdown(editor: Editor): string {
  return (editor.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
}

function DocToolbar({ editor }: { editor: Editor }) {
  const chain = () => editor.chain().focus();
  const sep = <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-[var(--border-2)]" />;
  return (
    <div className="flex flex-wrap items-center gap-0.5" role="toolbar" aria-label="排版工具栏">
      <ToolbarBtn label="加粗" title="加粗" active={editor.isActive("bold")} onClick={() => chain().toggleBold().run()}>
        <span className="font-black">B</span>
      </ToolbarBtn>
      <ToolbarBtn label="斜体" title="斜体" active={editor.isActive("italic")} onClick={() => chain().toggleItalic().run()}>
        <span className="font-serif-cn italic">I</span>
      </ToolbarBtn>
      <ToolbarBtn label="删除线" title="删除线" active={editor.isActive("strike")} onClick={() => chain().toggleStrike().run()}>
        <span className="line-through">S</span>
      </ToolbarBtn>
      {sep}
      {([1, 2, 3] as const).map((level) => (
        <ToolbarBtn
          key={level}
          label={`${level}级标题`}
          title={`${level}级标题`}
          active={editor.isActive("heading", { level })}
          onClick={() => chain().toggleHeading({ level }).run()}
        >
          <span className="text-sm font-bold">H{level}</span>
        </ToolbarBtn>
      ))}
      {sep}
      <ToolbarBtn label="无序列表" title="无序列表" active={editor.isActive("bulletList")} onClick={() => chain().toggleBulletList().run()}>
        <span aria-hidden>☰</span>
      </ToolbarBtn>
      <ToolbarBtn label="有序列表" title="有序列表" active={editor.isActive("orderedList")} onClick={() => chain().toggleOrderedList().run()}>
        <span aria-hidden className="text-sm">1.</span>
      </ToolbarBtn>
      <ToolbarBtn label="引用" title="引用" active={editor.isActive("blockquote")} onClick={() => chain().toggleBlockquote().run()}>
        <span aria-hidden className="font-serif-cn text-lg leading-none">”</span>
      </ToolbarBtn>
      <ToolbarBtn label="行内代码" title="行内代码" active={editor.isActive("code")} onClick={() => chain().toggleCode().run()}>
        <span aria-hidden className="font-mono text-sm">&lt;/&gt;</span>
      </ToolbarBtn>
      <ToolbarBtn label="分隔线" title="分隔线" onClick={() => chain().setHorizontalRule().run()}>
        <span aria-hidden>―</span>
      </ToolbarBtn>
      {sep}
      <ToolbarBtn label="撤销" title="撤销" disabled={!editor.can().undo()} onClick={() => chain().undo().run()}>
        <span aria-hidden>↩</span>
      </ToolbarBtn>
      <ToolbarBtn label="重做" title="重做" disabled={!editor.can().redo()} onClick={() => chain().redo().run()}>
        <span aria-hidden>↪</span>
      </ToolbarBtn>
    </div>
  );
}


function MetaTextInput({
  fieldKey, label, type, list, placeholder, value, onChange, onBlur,
}: {
  fieldKey: string; label: string; type: string; list?: string; placeholder?: string;
  value: string; onChange: (v: string) => void; onBlur: (v: string) => void;
}) {
  const common = {
    "aria-label": label,
    className: "w-32 rounded-lg border border-[var(--border-2)] bg-[var(--surface-2)] px-2 py-1 text-sm text-[var(--text)]",
    type, list, placeholder, value,
    onChange: (e: { target: { value: string } }) => onChange(e.target.value),
    onBlur: (e: { target: { value: string } }) => onBlur(e.target.value),
    onKeyDown: (e: { key: string; target: EventTarget }) => {
      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
    },
  };
  if (fieldKey === "status") return <input {...FIELDS.updateEntity.status} {...common} />;
  if (fieldKey === "tags") return <input {...FIELDS.updateEntity.tags} {...common} />;
  return <input {...FIELDS.updateEntity.category} {...common} />;
}

function DocPage({
  module, doc, fields, alert, quickActions, onBack, onDownload, onDelete, onQuick,
}: {
  module: DocModuleKey;
  doc: Entity;
  fields: DocField[];
  alert: string | null;
  quickActions?: DocLibraryProps["quickActions"];
  onBack: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onQuick: (patch: Partial<Entity> & { data?: Record<string, unknown> }) => void;
}) {
  const label = DOC_MODULE_LABEL[module];
  const toast = useToast();
  const [saveState, setSaveState] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [metaValues, setMetaValues] = useState<Record<string, string>>(() => {
    const v: Record<string, string> = {};
    for (const f of fields) v[f.key] = fieldValue(doc, f.key);
    return v;
  });
  const docRef = useRef(doc);
  docRef.current = doc;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedMd = useRef<string | null>(null);

  const saveNow = async (md: string) => {
    if (md === lastSavedMd.current) {
      setSaveState("saved");
      return;
    }
    const current = docRef.current;
    const h1 = md.match(/^#\s+(.+)$/m)?.[1]?.trim();
    const title = h1 || current.title || "未命名";
    const body = ensureH1(md, title);
    const data: Record<string, unknown> = { ...current.data, module, category: docSubcategory(current) };
    delete data.content;
    setSaveState("saving");
    try {
      await api.updateEntity(
        entityPayload(current, { kind: "markdown_doc", title, category: label, body, data }),
      );
      lastSavedMd.current = md;
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      toast(e instanceof Error ? `保存失败：${e.message}` : "保存失败，请检查后继续编辑会自动重试");
    }
  };
  const saveRef = useRef(saveNow);
  saveRef.current = saveNow;

  const editor = useEditor({
    extensions: [
      StarterKit,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Markdown.configure({
        html: false,
        tightLists: true,
        bulletListMarker: "-",
        linkify: false,
        breaks: true,
        transformPastedText: true,
        transformCopiedText: true,
      }),
    ],
    content: composeDocMarkdown(doc, module),
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: "doc-editor-body",
        "aria-label": `${doc.title || "未命名"}文档正文，可直接编辑`,
      },
    },
    onUpdate: ({ editor: ed }) => {
      setSaveState("dirty");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        void saveRef.current(getEditorMarkdown(ed));
      }, 900);
    },
  });

  // 离开页面时把还没保存的修改落盘
  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
      const ed = editor;
      if (ed && !ed.isDestroyed) {
        const md = getEditorMarkdown(ed);
        if (md !== lastSavedMd.current && lastSavedMd.current !== null) void saveRef.current(md);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    if (editor && lastSavedMd.current === null) {
      lastSavedMd.current = getEditorMarkdown(editor);
    }
  }, [editor]);

  const commitMeta = (f: DocField, raw: string) => {
    const value = raw.trim();
    if (value === fieldValue(docRef.current, f.key)) return;
    if (f.key === "category") onQuick({ data: { category: value } });
    else if (f.key === "status") onQuick({ status: value });
    else if (f.key === "tags") onQuick({ tags: value });
    else if (f.key === "sortOrder") onQuick({ sortOrder: Number(value) || 0 });
    else if (f.key.startsWith("data.")) {
      onQuick({ data: { [f.key.slice(5)]: f.type === "number" ? Number(value) || 0 : value } });
    }
  };

  const sub = docSubcategory(doc);
  return (
    <div className="fade-in mx-auto max-w-3xl">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <button type="button" className={btnCls} onClick={onBack}>
          ← {label}文档
        </button>
        <span className="min-w-0 flex-1 truncate text-sm text-[var(--faint)]">{doc.title}.md</span>
        <span aria-live="polite" className={`text-xs ${saveState === "error" ? "font-semibold text-[var(--accent)]" : "text-[var(--faint)]"}`}>
          {saveState === "saved" ? "已自动保存" : saveState === "saving" ? "保存中…" : saveState === "error" ? "保存失败" : "编辑中…"}
        </span>
        {quickActions?.(doc, onQuick)}
        <button type="button" className={btnCls} onClick={onDownload}>下载 .md</button>
        <button type="button" className={btnCls} onClick={onDelete}>删除</button>
      </div>

      <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg">
        <div className="sticky top-0 z-10 border-b border-[var(--border)] bg-[var(--surface)]/95 px-3 py-1.5 backdrop-blur sm:px-5">
          {editor ? <DocToolbar editor={editor} /> : <span className="text-sm text-[var(--dim)]">正在打开文档…</span>}
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-[var(--border)] px-5 py-3 sm:px-10">
          <span className={chipCls}>{label}文档</span>
          {fields.map((f) =>
            f.type === "select" ? (
              <label key={f.key} className="flex items-center gap-1.5 text-sm text-[var(--dim)]">
                {f.label}
                <select
                  aria-label={f.label}
                  className="rounded-lg border border-[var(--border-2)] bg-[var(--surface-2)] px-2 py-1 text-sm text-[var(--text)]"
                  value={metaValues[f.key] ?? ""}
                  onChange={(e) => {
                    setMetaValues((v) => ({ ...v, [f.key]: e.target.value }));
                    commitMeta(f, e.target.value);
                  }}
                >
                  <option value="">（不填）</option>
                  {[...new Set([...(f.options ?? []), metaValues[f.key] ?? ""])].filter(Boolean).map((o) => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>
            ) : (
              <label key={f.key} className="flex items-center gap-1.5 text-sm text-[var(--dim)]">
                {f.label}
                <MetaTextInput
                  fieldKey={f.key}
                  label={f.label}
                  type={f.type === "number" ? "number" : "text"}
                  list={f.type === "combo" ? `doc-meta-${f.key}` : undefined}
                  placeholder={f.placeholder}
                  value={metaValues[f.key] ?? ""}
                  onChange={(v) => setMetaValues((prev) => ({ ...prev, [f.key]: v }))}
                  onBlur={(v) => commitMeta(f, v)}
                />
                {f.type === "combo" ? (
                  <datalist id={`doc-meta-${f.key}`}>
                    {(f.options ?? []).map((o) => <option key={o} value={o} />)}
                  </datalist>
                ) : null}
              </label>
            ),
          )}
          <span className="ml-auto text-xs text-[var(--faint)]">{fmtRelative(doc.updatedAt)}更新 · 点正文直接改</span>
        </div>

        {alert ? (
          <p className="mx-5 mt-4 rounded-lg bg-[var(--accent-soft)] px-3.5 py-2.5 text-sm font-medium text-[var(--accent)] sm:mx-10">⚠ {alert}</p>
        ) : null}

        <div className="px-5 py-6 sm:px-10 sm:py-8">
          <EditorContent editor={editor} />
        </div>
      </div>
      <p className="mt-3 text-center text-xs text-[var(--faint)]">
        {sub && sub !== label ? `${sub} · ` : ""}正文就是 Markdown 文档，改动自动保存；标题改第一行大标题即可。
      </p>
    </div>
  );
}

/* ---------- 四个模块 ---------- */

interface ModuleProps {
  bookId: number;
  entities: Entity[];
  focusId?: number | null;
  clearFocus?: () => void;
}

export function SettingsDocs({ bookId, entities, focusId, clearFocus }: ModuleProps) {
  const items = entities.filter((e) => isDocOf(e, "setting"));
  const categoryEntities = entities.filter((e) => e.kind === "setting_category");
  const [newCat, setNewCat] = useState("");
  const [catError, setCatError] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState("");

  const hidden = new Set(categoryEntities.filter((e) => e.data.hidden === true).map((e) => e.title));
  const custom = [
    ...new Set([
      ...categoryEntities.filter((e) => e.data.hidden !== true).map((e) => e.title),
      ...items.map((e) => docSubcategory(e)).filter(Boolean),
    ]),
  ].filter((c) => !SETTING_CATEGORIES.includes(c));
  const categories = [
    ...SETTING_CATEGORIES.filter((c) => c !== "其他" && !hidden.has(c)),
    ...custom,
    ...(hidden.has("其他") ? [] : ["其他"]),
  ];
  const catIndex = (cat: string) => {
    const i = categories.indexOf(cat);
    return i === -1 ? categories.length : i;
  };
  const sorted = [...items].sort(
    (a, b) => catIndex(docSubcategory(a)) - catIndex(docSubcategory(b)) || a.sortOrder - b.sortOrder || a.id - b.id,
  );

  const createCat = useMut(
    async (name: string) => {
      const hiddenRow = categoryEntities.find((e) => e.title === name && e.data.hidden === true);
      if (hiddenRow) return await api.deleteEntity({ id: hiddenRow.id });
      return await api.createEntity({
        bookId, kind: "setting_category", title: name, category: "", status: "",
        body: "", tags: "", sortOrder: 0, data: {}, imageKey: null,
      });
    },
    {
      success: "分类已建好",
      onSuccess: () => {
        setNewCat("");
        setCatError("");
      },
    },
  );
  const renameCat = useMut(
    (args: { from: string; to: string }) => api.renameSettingCategory({ bookId, from: args.from, to: args.to }),
    {
      success: "分类名已改，该类文档已一起搬过去",
      onSuccess: () => {
        setRenaming(false);
        setCatError("");
      },
    },
  );

  return (
    <DocLibrary
      bookId={bookId}
      module="setting"
      items={sorted}
      addLabel="新建设定文档"
      emptyText="还没有设定文档。修炼体系、世界尺度、势力宗门、地理秘境——每篇写成一篇 Markdown 文档并锁定，写作时不自相矛盾。"
      searchPlaceholder="搜索设定文档…"
      recent
      filters={[
        { value: "全部", label: "全部设定", count: items.length },
        ...categories.map((c) => ({
          value: c,
          label: c,
          count: items.filter((e) => docSubcategory(e) === c).length,
        })),
      ]}
      filterMatch={(e, f) => f === "全部" || docSubcategory(e) === f}
      fields={() => [
        {
          key: "category", label: "分类（二级栏目）", type: "combo", options: categories,
          hint: "选已有分类，或直接输入新分类名",
        },
        { key: "status", label: "状态", type: "select", options: ["草案", "已锁定"], hint: "锁定的设定之后改动会留版本记录" },
        { key: "tags", label: "标签", placeholder: "用空格分隔" },
      ]}
      defaults={(filter) => ({
        values: { category: filter === "全部" ? "修炼体系" : filter, status: "草案" },
      })}
      quickActions={(e, act) =>
        e.status !== "已锁定" ? (
          <button type="button" className={btnCls} onClick={() => act({ status: "已锁定" })}>锁定这篇设定</button>
        ) : (
          <button type="button" className={btnCls} onClick={() => act({ status: "草案" })}>解锁</button>
        )
      }
      extraToolbar={(filter, setFilter) => (
        <>
          {filter !== "全部" && !renaming ? (
            <button
              type="button"
              className={btnCls}
              aria-label={`改分类名：${filter}`}
              onClick={() => {
                setRenaming(true);
                setRenameValue(filter);
              }}
            >
              ✎ 改分类名
            </button>
          ) : null}
          {renaming && filter !== "全部" ? (
            <span className="flex items-center gap-1.5">
              <input
                aria-label={`新的分类名（原「${filter}」）`}
                className={`${inputCls} w-36 px-2.5 py-1.5`}
                value={renameValue}
                autoFocus
                onChange={(e) => setRenameValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    const to = renameValue.trim();
                    if (!to) {
                      setCatError("分类名不能为空");
                      return;
                    }
                    if (to === filter) {
                      setRenaming(false);
                      return;
                    }
                    setCatError("");
                    renameCat.mutate({ from: filter, to }, { onSuccess: () => setFilter(to) });
                  }
                  if (e.key === "Escape") setRenaming(false);
                }}
              />
              <button
                type="button"
                className={btnCls}
                disabled={renameCat.isPending}
                onClick={() => {
                  const to = renameValue.trim();
                  if (!to || to === filter) {
                    setRenaming(false);
                    return;
                  }
                  renameCat.mutate({ from: filter, to }, { onSuccess: () => setFilter(to) });
                }}
              >
                保存
              </button>
              <button type="button" className={btnCls} onClick={() => setRenaming(false)}>取消</button>
            </span>
          ) : null}
          <span className="flex items-center gap-1.5">
            <input
              aria-label="新分类名"
              className={`${inputCls} w-32 px-2.5 py-1.5`}
              placeholder="新建分类名"
              value={newCat}
              onChange={(e) => setNewCat(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const name = newCat.trim();
                  if (!name) setCatError("先写分类名");
                  else if (categories.includes(name)) setCatError("这个分类已经有了");
                  else {
                    setCatError("");
                    createCat.mutate(name, { onSuccess: () => setFilter(name) });
                  }
                }
              }}
            />
            <button
              type="button"
              className={btnCls}
              disabled={createCat.isPending}
              onClick={() => {
                const name = newCat.trim();
                if (!name) {
                  setCatError("先写分类名");
                  return;
                }
                if (categories.includes(name)) {
                  setCatError("这个分类已经有了");
                  return;
                }
                setCatError("");
                createCat.mutate(name, { onSuccess: () => setFilter(name) });
              }}
            >
              ＋ 分类
            </button>
          </span>
          {catError ? <span role="alert" className="text-sm text-[var(--accent)]">{catError}</span> : null}
        </>
      )}
      focusId={focusId}
      clearFocus={clearFocus}
    />
  );
}

export function OutlineDocs({ bookId, entities, focusId, clearFocus }: ModuleProps) {
  const items = entities.filter((e) => isDocOf(e, "outline"));
  const levelIndex = (e: Entity) => {
    const i = OUTLINE_LEVELS.indexOf(docSubcategory(e));
    return i === -1 ? OUTLINE_LEVELS.length : i;
  };
  const sorted = [...items].sort((a, b) => levelIndex(a) - levelIndex(b) || a.sortOrder - b.sortOrder || a.id - b.id);
  return (
    <DocLibrary
      bookId={bookId}
      module="outline"
      items={sorted}
      addLabel="新建大纲文档"
      emptyText="还没有大纲文档。先写总纲（主线+锁定结局），再按卷写卷纲，每篇一篇 Markdown。"
      searchPlaceholder="搜索大纲文档…"
      filters={[
        { value: "全部", label: "全部大纲", count: items.length },
        ...OUTLINE_LEVELS.map((l) => ({
          value: l,
          label: l,
          count: items.filter((e) => docSubcategory(e) === l).length,
        })),
      ]}
      filterMatch={(e, f) => f === "全部" || docSubcategory(e) === f}
      sections={(visible, filter, searching) =>
        filter === "全部" && !searching
          ? OUTLINE_LEVELS.map((l) => ({ title: l, items: visible.filter((e) => docSubcategory(e) === l) })).concat(
              visible.some((e) => !OUTLINE_LEVELS.includes(docSubcategory(e)))
                ? [{ title: "其他", items: visible.filter((e) => !OUTLINE_LEVELS.includes(docSubcategory(e))) }]
                : [],
            )
          : [{ title: "", items: visible }]
      }
      fields={() => [
        { key: "category", label: "层级", type: "select", options: OUTLINE_LEVELS },
        { key: "status", label: "状态", type: "select", options: OUTLINE_STATUSES },
        { key: "sortOrder", label: "排序序号", type: "number", hint: "数字越小越靠前" },
      ]}
      defaults={(filter) => ({
        values: { category: filter === "全部" ? (items.some((e) => docSubcategory(e) === "总纲") ? "卷纲" : "总纲") : filter, status: "未写" },
      })}
      focusId={focusId}
      clearFocus={clearFocus}
    />
  );
}

export function ForeshadowDocs({ bookId, entities, focusId, clearFocus }: ModuleProps & { maxChapterNo: number }) {
  const items = entities.filter((e) => isDocOf(e, "foreshadow"));
  const sorted = [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const statusCount = (s: string) =>
    items.filter((e) => e.status === s || composeDocMarkdown(e, "foreshadow").includes(`状态：${s}`)).length;
  return (
    <DocLibrary
      bookId={bookId}
      module="foreshadow"
      items={sorted}
      addLabel="新建伏笔文档"
      emptyText="伏笔台账是空的。埋了什么坑、计划哪章填，都写进《伏笔台账》这篇 Markdown 文档，防挖坑不填。"
      searchPlaceholder="搜索伏笔…"
      filters={[
        { value: "全部", label: "全部伏笔", count: items.length },
        ...FORESHADOW_STATUSES.map((s) => ({ value: s, label: s, count: statusCount(s) })),
      ]}
      filterMatch={(e, f) =>
        f === "全部" || e.status === f || composeDocMarkdown(e, "foreshadow").includes(`状态：${f}`)
      }
      fields={() => [{ key: "tags", label: "标签", placeholder: "用空格分隔" }]}
      defaults={() => ({ title: items.length === 0 ? "伏笔台账" : "" })}
      focusId={focusId}
      clearFocus={clearFocus}
    />
  );
}

export function TimelineDocs({ bookId, entities, focusId, clearFocus }: ModuleProps) {
  const items = entities.filter((e) => isDocOf(e, "timeline"));
  const sorted = [...items].sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);
  return (
    <DocLibrary
      bookId={bookId}
      module="timeline"
      items={sorted}
      addLabel="新建时间线文档"
      emptyText="时间线是空的。故事内哪天发生了什么、人物当时在哪，写成 Markdown 文档记下来，防时间错乱。"
      searchPlaceholder="搜索时间线…"
      filters={[{ value: "全部", label: "全部", count: items.length }]}
      filterMatch={() => true}
      fields={() => [
        { key: "category", label: "故事内时间", placeholder: "如：天启三年春 / 入学第 7 天" },
        { key: "status", label: "状态", placeholder: "如：进行中" },
        { key: "sortOrder", label: "排序序号", type: "number", hint: "数字越小越靠前" },
        { key: "tags", label: "标签", placeholder: "用空格分隔" },
      ]}
      defaults={() => ({ values: { category: "时间线" } })}
      focusId={focusId}
      clearFocus={clearFocus}
    />
  );
}
