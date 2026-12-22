// 书架页：全部书卡片墙 + 导入书包/导出整本书/复制一本/完整性对照/归档/删除，
// 以及灵感池、写作提示词、相片保留档面板入口。
// 导入重复不拦截（书名加递增数字）；打包走 bookPackage.ts 通用多线程管线。
import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useQuery } from "@tanstack/react-query";
import { api } from "./api";
import { BOOK_STATUSES, bookPayload, fmtDate, fmtWords, type Book, type Entity, type ModuleKey } from "./lib";
import {
ConfirmModal, Empty, Field, ImagePicker, Modal, SmartImg,
btnCls, chipCls, inputCls, primaryBtnCls, useMut, useToast, type ImageValue,
} from "./ui";
import { EntityEditor } from "./editor";
import { WritingGuide } from "./WritingGuide";
import { checkBookPackageFile, completeBookBodyCopy, duplicateBookWithBodies, exportBookPackageZip, importBookPackageZip } from "./bookPackage";
import { defaultCoverSet } from "./art";
import { bookCoverSet, entityImageSet, fmtBytes, pruneBookImages } from "./images";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();

export function BookEditor({
  book, onClose, onCreated,
}: {
  book: Book | null;
  onClose: () => void;
  onCreated?: (id: number) => void;
}) {
  const [title, setTitle] = useState(book?.title ?? "");
  const [genre, setGenre] = useState(book?.genre ?? "");
  const [status, setStatus] = useState(book?.status ?? "构思中");
  const [platform, setPlatform] = useState(book?.platform ?? "");
  const [targetWords, setTargetWords] = useState(book?.targetWords ? String(book.targetWords) : "");
  const [pitch, setPitch] = useState(book?.pitch ?? "");
  const [coreSetting, setCoreSetting] = useState(book?.coreSetting ?? "");
  const [audience, setAudience] = useState(book?.audience ?? "");
  const [ending, setEnding] = useState(book?.ending ?? "");
  const [endingLocked, setEndingLocked] = useState(book?.endingLocked ?? false);
  const [cover, setCover] = useState<ImageValue>({ key: book?.coverKey ?? null, url: book?.coverMediumUrl ?? book?.coverUrl ?? null, imageId: book?.coverImageId ?? null });
  const [error, setError] = useState("");

  const save = useMut(
    async () => {
      const payload = {
        title: title.trim(), genre, status, platform,
        targetWords: Number(targetWords) || 0,
        pitch, coreSetting, audience, ending, endingLocked,
        coverKey: cover.key, coverImageId: cover.imageId ?? null, archived: book?.archived ?? false,
      };
      if (book) return await api.updateBook({ id: book.id, ...payload });
      return await api.createBook(payload);
    },
    {
      success: book ? "已保存" : "新书已建好",
      onSuccess: (res) => {
        onClose();
        if (!book && "id" in res) onCreated?.(res.id);
      },
    },
  );

  return (
    <Modal title={book ? `编辑《${book.title}》` : "新建一本书"} onClose={onClose} wide>
      <div className="flex flex-col gap-4">
        <ImagePicker
          label="封面（番茄规格 600×800，3:4）"
          value={cover}
          onChange={setCover}
          orientation="portrait"
          genPlaceholder="描述封面画面，如：少年立于云海之巅，玄幻小说封面"
          bookId={book?.id ?? null}
          category="cover"
          purpose="cover"
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="书名（可暂定）">
            <input {...FIELDS.createBook.title} aria-label="书名" className={inputCls} placeholder="先起个暂定名也行" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="题材">
            <input {...FIELDS.createBook.genre} aria-label="题材" className={inputCls} placeholder="如：玄幻 / 都市 / 科幻 / 言情" value={genre} onChange={(e) => setGenre(e.target.value)} />
          </Field>
          <Field label="状态">
            <select aria-label="状态" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}>
              {BOOK_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
          <Field label="目标平台">
            <input {...FIELDS.createBook.platform} aria-label="目标平台" className={inputCls} placeholder="如：番茄小说" value={platform} onChange={(e) => setPlatform(e.target.value)} />
          </Field>
          <Field label="目标字数">
            <input {...FIELDS.createBook.targetWords} aria-label="目标字数" className={inputCls} type="number" placeholder="如：1000000" value={targetWords} onChange={(e) => setTargetWords(e.target.value)} />
          </Field>
          <Field label="目标读者">
            <input {...FIELDS.createBook.audience} aria-label="目标读者" className={inputCls} placeholder="写给谁看" value={audience} onChange={(e) => setAudience(e.target.value)} />
          </Field>
        </div>
        <Field label="一句话卖点">
          <textarea {...FIELDS.createBook.pitch} aria-label="一句话卖点" className={inputCls} rows={2} placeholder="这本书最抓人的一句话" value={pitch} onChange={(e) => setPitch(e.target.value)} />
        </Field>
        <Field label="核心设定">
          <textarea {...FIELDS.createBook.coreSetting} aria-label="核心设定" className={inputCls} rows={3} placeholder="没人写过的那个设定" value={coreSetting} onChange={(e) => setCoreSetting(e.target.value)} />
        </Field>
        <Field label="结局方向" hint="结局先定下来，整本书才保证写完收尾。">
          <textarea {...FIELDS.createBook.ending} aria-label="结局方向" className={inputCls} rows={3} placeholder="主角最后怎么样，故事怎么收" value={ending} onChange={(e) => setEnding(e.target.value)} />
        </Field>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={endingLocked} onChange={(e) => setEndingLocked(e.target.checked)} className="h-5 w-5 accent-[var(--accent)]" />
          结局已锁定（之后写作以此为准）
        </label>
        {error ? <p role="alert" className="text-sm text-[var(--accent)]">{error}</p> : null}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose}>取消</button>
          <button
            type="button"
            className={primaryBtnCls}
            disabled={save.isPending}
            onClick={() => {
              if (!title.trim()) { setError("先给这本书起个名字（暂定名也行）"); return; }
              setError("");
              save.mutate(undefined as never);
            }}
          >
            {save.isPending ? "保存中…" : book ? "保存修改" : "建这本书"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

function CoverArt({ book }: { book: Book }) {
  const cover = bookCoverSet(book, defaultCoverSet(book.title));
  if (cover) {
    return (
      <SmartImg
        set={cover}
        alt={`《${book.title}》封面`}
        tier="medium"
        sizes="(min-width: 1536px) 300px, (min-width: 1280px) 260px, (min-width: 640px) 30vw, 50vw"
        zoomable
        className="h-full w-full object-cover object-top"
      />
    );
  }
  return (
    <div className="flex h-full w-full flex-col items-center gap-2 bg-[linear-gradient(160deg,var(--surface-2),var(--bg-2))] px-4 pt-12 text-center">
      <span aria-hidden className="font-serif-cn text-4xl text-[var(--gold)]">❖</span>
      <span className="text-xs text-[var(--faint)]">还没有封面，编辑里可上传或生成（番茄规格 600×800）</span>
    </div>
  );
}

function BookRetentionRow({ book }: { book: Book }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [exportedAt, setExportedAt] = useState("");
  const [busy, setBusy] = useState("");
  const [confirming, setConfirming] = useState(false);
  const query = useQuery({
    queryKey: ["image-prune-plan", book.id],
    queryFn: () => api.getImagePrunePlan({ bookId: book.id }),
  });
  const d = query.data;
  if (!d || d.total === 0) return null;

  const exportBackup = async () => {
    if (busy) return;
    setBusy("正在导出整书包留底…");
    try {
      const res = await exportBookPackageZip(book.id, (done, total) =>
        setBusy(`正在打包照片本体 ${done}/${total}…`));
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      setExportedAt(new Date().toISOString());
      toast(`留底已导出：含 ${res.images} 张照片本体，确认文件无误后再清理`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "导出留底失败，请重试");
    } finally {
      setBusy("");
    }
  };

  const prune = async () => {
    if (busy || !exportedAt) return;
    setConfirming(false);
    setBusy("正在清理…");
    try {
      const res = await pruneBookImages(book.id, exportedAt, (p) =>
        setBusy(`正在清理相片 ${p.done}/${p.total}…`));
      toast(
        `清理完成：${res.pruned} 张只保留单档，释放 ${fmtBytes(res.freedBytes)}` +
          (res.keptSharedBlobs ? `；${res.keptSharedBlobs} 份本体与别的书共用，已保留` : ""),
      );
      setExportedAt("");
      await qc.invalidateQueries({ queryKey: ["image-prune-plan", book.id] });
      await qc.invalidateQueries({ queryKey: ["books"] });
      await qc.invalidateQueries({ queryKey: ["book"] });
    } catch (e) {
      toast(e instanceof Error ? e.message : "清理失败，已清理的部分保留，可重试");
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-[var(--border)] py-3 first:border-t-0">
      <span className="font-serif-cn font-bold">《{book.title}》</span>
      <span className="text-sm text-[var(--dim)]">
        {d.total} 张相片 · 现占 {fmtBytes(d.currentBytes)}
        {d.pending > 0
          ? ` · 清理后约 ${fmtBytes(d.retainedBytes)}，可释放 ${fmtBytes(d.releasableBytes)}`
          : " · 已只保留单档 ✓"}
      </span>
      {d.pending > 0 ? (
        <span className="ml-auto flex flex-wrap gap-2">
          <button type="button" className={btnCls} disabled={busy !== ""} onClick={() => void exportBackup()}>
            {busy && !exportedAt ? busy : exportedAt ? "① 留底已导出 ✓（可重新导出）" : "① 导出整书包留底（含原图）"}
          </button>
          <button
            type="button"
            className={primaryBtnCls}
            disabled={busy !== "" || !exportedAt}
            title={exportedAt ? "删除原图与多余档位，只保留单档" : "先导出整书包留底，确认无误后才能清理"}
            onClick={() => setConfirming(true)}
          >
            {busy && exportedAt ? busy : "② 清理原图与多余档"}
          </button>
        </span>
      ) : null}
      {confirming ? (
        <ConfirmModal
          title="清理相片原图？"
          body={`《${book.title}》${d.pending} 张相片将只保留一档（封面800、人物/图鉴320），原图与多余档位删除后不可恢复，可释放约 ${fmtBytes(d.releasableBytes)}。请确认刚导出的整书包留底文件完好。`}
          confirmLabel="确认清理"
          pending={busy !== ""}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void prune()}
        />
      ) : null}
    </div>
  );
}

function ImageRetentionPanel({ books }: { books: Book[] }) {
  const [open, setOpen] = useState(false);
  if (!books.length) return null;
  return (
    <section className="mt-10 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-4 py-2" aria-label="相片保留档">
      <button
        type="button"
        className="flex w-full items-center gap-2 py-2 text-left"
        aria-expanded={open}
        aria-label={open ? "收起相片保留档" : "展开相片保留档，处理存量清理"}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="font-serif-cn text-lg font-bold">相片保留档</span>
        <span className="text-sm text-[var(--dim)]">封面800 · 人物/图鉴320 · 不留原图</span>
        <span aria-hidden className="ml-auto text-[var(--dim)]">{open ? "▾" : "▸"}</span>
      </button>
      {open ? (
        <>
          <p className="mt-1 text-sm leading-relaxed text-[var(--dim)]">
            每张相片只保留一档：封面与地图类宽800，人物/图鉴/素材宽320，不留原图，点开弹窗看的也是保留档。
            存量相片清理前先导出整书包（含原图）留底，确认无误再删原图与多余档位。
          </p>
          {books.map((b) => (
            <BookRetentionRow key={b.id} book={b} />
          ))}
        </>
      ) : null}
    </section>
  );
}

export function Bookshelf({ onOpenBook }: { onOpenBook: (id: number, module?: ModuleKey) => void }) {
  const query = useQuery({ queryKey: ["books"], queryFn: () => api.listBooks({}) });
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("全部");
  const [showArchived, setShowArchived] = useState(false);
  const [sort, setSort] = useState<"updated" | "title" | "words">("updated");
  const [editing, setEditing] = useState<Book | null | "new">(null);
  const [deleting, setDeleting] = useState<Book | null>(null);
  const [menuFor, setMenuFor] = useState<number | null>(null);
  const [page, setPage] = useState<"shelf" | "inspirations" | "guide">("shelf");
  const [inspEditing, setInspEditing] = useState<Entity | null | "new">(null);
  const [moveFor, setMoveFor] = useState<Entity | null>(null);
  const toast = useToast();
  const queryClient = useQueryClient();
  const packageFileRef = useRef<HTMLInputElement>(null);
  const [importProgress, setImportProgress] = useState("");
  const [importChoice, setImportChoice] = useState<{
    file: File;
    check: Awaited<ReturnType<typeof checkBookPackageFile>>["check"];
  } | null>(null);
  const runImport = async (file: File, mode: "new" | "copy" | "overwrite") => {
    setImportChoice(null);
    setImportProgress("正在导入书包…");
    try {
      const res = await importBookPackageZip(file, (done, total) =>
        setImportProgress(`正在存回照片本体 ${done}/${total}…`), mode);
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      toast(`《${res.title}》已导入：照片 ${res.imagesPresent}/${res.images} 张本体齐全${res.missing ? `，缺 ${res.missing} 张` : ""}${res.notes.length ? `；${res.notes.join("；")}` : ""}`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "导入书包失败，请重试");
    } finally {
      setImportProgress("");
      if (packageFileRef.current) packageFileRef.current.value = "";
    }
  };
  const importPackage = async (file: File | undefined) => {
    if (!file || importProgress) return;
    setImportProgress("正在核对书包…");
    try {
      const { check } = await checkBookPackageFile(file);
      // 书架已有这本书不拦截：identical 照常重复导入，服务端给新书
      // 书名后加递增数字（2、3、4…）；只有内容不同才让用户选覆盖/另存。
      if (check.status === "different") {
        setImportProgress("");
        setImportChoice({ file, check });
        return;
      }
      await runImport(file, "new");
    } catch (e) {
      toast(e instanceof Error ? e.message : "导入书包失败，请重试");
      setImportProgress("");
      if (packageFileRef.current) packageFileRef.current.value = "";
    }
  };

  const [duplicateProgress, setDuplicateProgress] = useState("");
  const duplicateBook = async (id: number) => {
    if (duplicateProgress) return;
    setDuplicateProgress("正在复制全书（含地图）…");
    try {
      const res = await duplicateBookWithBodies(id, (done, total) =>
        setDuplicateProgress(`正在复制照片本体到副本 ${done}/${total}…`));
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      toast(`已复制成自包含副本：图片 ${res.images} 张、地图 ${res.maps} 张（地点 ${res.mapFeatures}、位置点 ${res.chapterPoints}），本体已复制 ${res.copiedBodies} 份`);
    } catch (e) {
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      toast(e instanceof Error ? `副本已建但本体复制中断：${e.message}` : "复制失败，请重试");
    } finally {
      setDuplicateProgress("");
    }
  };
  const [exportProgress, setExportProgress] = useState("");
  const exportBook = async (book: Book) => {
    if (exportProgress) return;
    setExportProgress("正在导出整本书…");
    try {
      const res = await exportBookPackageZip(book.id, (done, total) =>
        setExportProgress(`正在打包照片本体 ${done}/${total}…`));
      const url = URL.createObjectURL(res.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = res.filename;
      a.click();
      URL.revokeObjectURL(url);
      toast(`《${book.title}》整书包已导出：含 ${res.images} 张照片本体（含地图资产），可用书架「导入书包」导回对照`);
    } catch (e) {
      toast(e instanceof Error ? e.message : "导出整本书失败，请重试");
    } finally {
      setExportProgress("");
    }
  };
  const [compareFor, setCompareFor] = useState<Book | null>(null);
  const [compareResult, setCompareResult] = useState<{
    sourceTitle: string; copyTitle: string; ok: boolean; mismatches: string[];
    sharedImageIds: number; sharedBlobKeys: number;
    source: Record<string, unknown>; copy: Record<string, unknown>;
  } | null>(null);
  const runCompare = async (source: Book, copy: Book) => {
    try {
      const r = await api.compareBooks({ sourceBookId: source.id, copyBookId: copy.id });
      setCompareResult({
        sourceTitle: source.title, copyTitle: copy.title, ok: r.ok,
        mismatches: r.mismatches, sharedImageIds: r.sharedImageIds,
        sharedBlobKeys: r.sharedBlobKeys,
        source: r.source as Record<string, unknown>, copy: r.copy as Record<string, unknown>,
      });
      setCompareFor(null);
    } catch (e) {
      toast(e instanceof Error ? e.message : "对照失败，请重试");
    }
  };
  const completeBodies = async (id: number) => {
    if (duplicateProgress) return;
    setDuplicateProgress("正在补齐照片本体…");
    try {
      const res = await completeBookBodyCopy(id, (done, total) =>
        setDuplicateProgress(`正在复制照片本体到副本 ${done}/${total}…`));
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      toast(res.sharedImages
        ? `照片本体已补齐：${res.sharedImages} 张已复制到副本专属位置，不再与原书共享`
        : "这本书的照片本体已经全部独立");
    } catch (e) {
      await queryClient.invalidateQueries({ queryKey: ["books"] });
      toast(e instanceof Error ? `本体补齐中断（已复制的部分保留，可重试）：${e.message}` : "本体补齐失败，请重试");
    } finally {
      setDuplicateProgress("");
    }
  };
  const archive = useMut(
    (b: Book) => api.updateBook(bookPayload(b, { archived: !b.archived })),
    { success: "已更新" },
  );
  // 删书：成功提示带真实删除计数（服务端核对存在后整批清表），失败由 useMut 弹错误原因。
  const del = useMut((id: number) => api.deleteBook({ id }), {
    onSuccess: (res) => {
      setDeleting(null);
      toast(`《${res.title}》已删除（条目 ${res.entities}、图片登记 ${res.images}、地图 ${res.maps} 张一并清掉）`);
    },
  });
  const delInsp = useMut((id: number) => api.deleteEntity({ id }), { success: "已删除" });
  const move = useMut(
    (args: { id: number; bookId: number }) => api.moveInspiration(args),
    { success: "已挪进这本书的素材库", onSuccess: () => setMoveFor(null) },
  );

  const books = useMemo(() => {
    let list = query.data?.books ?? [];
    list = list.filter((b) => (showArchived ? true : !b.archived));
    if (statusFilter !== "全部") list = list.filter((b) => b.status === statusFilter);
    if (search.trim()) {
      const q = search.trim();
      list = list.filter((b) => [b.title, b.genre, b.platform, b.pitch].some((s) => s.includes(q)));
    }
    const sorted = [...list];
    if (sort === "title") sorted.sort((a, b) => a.title.localeCompare(b.title, "zh-CN"));
    else if (sort === "words") sorted.sort((a, b) => b.wordCount - a.wordCount);
    else sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return sorted;
  }, [query.data, search, statusFilter, showArchived, sort]);

  const inspirations = query.data?.inspirations ?? [];
  const allBooks = query.data?.books ?? [];

  if (query.isPending) return <p className="px-4 py-16 text-center text-[var(--dim)]">正在打开书架…</p>;
  if (query.error) {
    return (
      <div className="px-4 py-16 text-center">
        <p className="text-[var(--dim)]">书架没打开：{query.error.message}</p>
        <button type="button" className={`${btnCls} mt-4`} onClick={() => void query.refetch()}>重试</button>
      </div>
    );
  }

  return (
    <div className="w-full px-3 pb-44 pt-3 sm:px-5 md:pb-16">
      {page === "guide" ? (
        <WritingGuide onBack={() => setPage("shelf")} />
      ) : page === "inspirations" ? (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <button type="button" className={btnCls} onClick={() => setPage("shelf")}>← 回书架</button>
            <h1 className="font-serif-cn text-2xl font-black">灵感池</h1>
            <span className="text-sm text-[var(--dim)]">共 {inspirations.length} 条</span>
            <button type="button" className={`${primaryBtnCls} ml-auto`} onClick={() => setInspEditing("new")}>＋ 记一个点子</button>
          </div>
          <p className="mb-4 text-sm text-[var(--dim)]">还没想好归哪本书的点子、命名、场景片段先扔这里，之后一键挪进某本书的素材库。</p>
          {inspirations.length === 0 ? (
            <Empty
              text="灵感池是空的。半夜想到的点子先记下来，别让它跑了。"
              action={<button type="button" className={primaryBtnCls} onClick={() => setInspEditing("new")}>＋ 记第一个点子</button>}
            />
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
              {inspirations.map((ins) => (
                <article key={ins.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="font-serif-cn font-bold">{ins.title || "未命名点子"}</h3>
                    {ins.category ? <span className={chipCls}>{ins.category}</span> : null}
                  </div>
                  {ins.body ? <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed text-[var(--dim)]">{ins.body}</p> : null}
                  {entityImageSet(ins) ? <SmartImg set={entityImageSet(ins) as NonNullable<ReturnType<typeof entityImageSet>>} alt={ins.title} tier="medium" sizes="(min-width: 1024px) 33vw, (min-width: 640px) 50vw, 100vw" zoomable className="mt-2 max-h-48 w-full rounded-lg object-cover" /> : null}
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnCls} onClick={() => setMoveFor(ins)}>挪进一本书</button>
                    <button type="button" className={btnCls} onClick={() => setInspEditing(ins)}>编辑</button>
                    <button type="button" className={btnCls} onClick={() => delInsp.mutate(ins.id)}>删除</button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <input
              aria-label="搜索书"
              className={`${inputCls} order-1 min-w-28 flex-1 shrink sm:order-none sm:flex-none`}
              style={{ width: "clamp(8rem, 34vw, 14rem)" }}
              placeholder="搜书名、题材、平台…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select aria-label="按状态筛选" className={`${inputCls} order-3 w-auto max-w-28 px-2 text-sm sm:order-none sm:max-w-none sm:px-3 sm:text-base`} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="全部">全部状态</option>
              {BOOK_STATUSES.map((st) => <option key={st} value={st}>{st}</option>)}
            </select>
            <select aria-label="排序" className={`${inputCls} order-3 w-auto max-w-28 px-2 text-sm sm:order-none sm:max-w-none sm:px-3 sm:text-base`} value={sort} onChange={(e) => setSort(e.target.value as typeof sort)}>
              <option value="updated">最近更新</option>
              <option value="title">书名</option>
              <option value="words">字数最多</option>
            </select>
            <label
              className="order-4 flex items-center gap-1 text-xs text-[var(--faint)] sm:order-none"
              title="归档是把暂时不写的书收起来、书架上不显示，不删除；勾选这里可以把已归档的书找回来"
            >
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} className="h-4 w-4 accent-[var(--accent)]" />
              显示已归档
            </label>
            <div className="order-2 ml-auto flex items-center gap-2 sm:order-none">
              <button
                type="button"
                aria-label="写作提示词，怎么写修仙小说"
                title="写作提示词：怎么写修仙小说（开篇/节奏/爽点/大纲…）"
                className="relative flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-2)] bg-[var(--surface-2)] text-[var(--gold)] transition hover:border-[var(--gold)]"
                onClick={() => setPage("guide")}
              >
                <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
                  <path d="m15 5 4 4" />
                </svg>
              </button>
              <button
                type="button"
                aria-label="灵感池，记灵感"
                title="灵感池：记点子、命名、场景片段"
                className="relative flex h-10 w-10 items-center justify-center rounded-full border border-[var(--border-2)] bg-[var(--surface-2)] text-[var(--gold)] transition hover:border-[var(--gold)]"
                onClick={() => setPage("inspirations")}
              >
                <svg aria-hidden viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 18h6" />
                  <path d="M10 22h4" />
                  <path d="M12 2a7 7 0 0 0-4 12.7c.6.5 1 1.4 1 2.3h6c0-.9.4-1.8 1-2.3A7 7 0 0 0 12 2z" />
                </svg>
                {inspirations.length > 0 ? (
                  <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[var(--accent)] px-1 text-[11px] font-bold text-white">
                    {inspirations.length}
                  </span>
                ) : null}
              </button>
              <button type="button" className={btnCls} disabled={!!importProgress} onClick={() => packageFileRef.current?.click()}>
                {importProgress || "导入书包"}
              </button>
              <input
                ref={packageFileRef}
                type="file"
                accept=".zip,application/zip"
                aria-label="导入整本书包"
                className="hidden"
                onChange={(e) => void importPackage(e.target.files?.[0])}
              />
              <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 新建一本书</button>
            </div>
          </div>

          {duplicateProgress ? (
            <p role="status" className="mb-3 rounded-lg border border-[var(--border-2)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--gold)]">
              {duplicateProgress}（请保持页面打开；中断了再点一次补齐即可续上）
            </p>
          ) : null}
          {exportProgress ? (
            <p role="status" className="mb-3 rounded-lg border border-[var(--border-2)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--gold)]">
              {exportProgress}（请保持页面打开，打包完会自动下载整书包 zip）
            </p>
          ) : null}

          {books.length === 0 ? (
            <Empty
              text={allBooks.length === 0 ? "书架还是空的。建第一本书，填个暂定名和一句话创意就能开始，之后慢慢补。" : "没有符合筛选的书，换个关键词或状态试试。"}
              action={allBooks.length === 0 ? <button type="button" className={primaryBtnCls} onClick={() => setEditing("new")}>＋ 新建一本书</button> : undefined}
            />
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
              {books.map((book) => {
                const pct = book.targetWords > 0 ? Math.min(100, Math.round((book.wordCount / book.targetWords) * 100)) : 0;
                return (
                  <article key={book.id} className="group relative aspect-[3/4] overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-lg">
                    <div className="absolute inset-0">
                      <CoverArt book={book} />
                    </div>
                    <button
                      type="button"
                      aria-label={`打开《${book.title}》`}
                      className="absolute inset-x-0 bottom-0 block h-3/5 w-full text-left"
                      onClick={() => onOpenBook(book.id)}
                    >
                      <div
                        aria-hidden
                        className="pointer-events-none absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-black/95 via-black/60 to-transparent"
                      />
                      <div className="absolute inset-x-0 bottom-0 p-3 text-white">
                        <h2 className="font-serif-cn truncate text-lg font-bold drop-shadow">{book.title}</h2>
                        <div className="mt-1.5 flex flex-wrap gap-1.5">
                          {[book.status, book.genre, book.platform, book.archived ? "已归档" : ""].filter(Boolean).map((t) => (
                            <span key={t} className="inline-flex items-center rounded-full border border-white/25 bg-black/35 px-2 py-0.5 text-xs text-white/90 backdrop-blur-sm">
                              {t}
                            </span>
                          ))}
                        </div>
                        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/25">
                          <div className="h-full rounded-full bg-[var(--gold)]" style={{ width: `${pct}%` }} />
                        </div>
                        <p className="mt-1.5 text-xs text-white/85">
                          {fmtWords(book.wordCount)}{book.targetWords ? ` / ${fmtWords(book.targetWords)}（${pct}%）` : ""} · {book.chapterCount} 章
                        </p>
                        {(book.pendingReviews > 0 || book.openForeshadows > 0) && (
                          <p className="mt-0.5 text-xs font-medium text-[#ffb59d]">
                            {book.pendingReviews > 0 ? `待审稿 ${book.pendingReviews} ` : ""}
                            {book.openForeshadows > 0 ? `未回收伏笔 ${book.openForeshadows}` : ""}
                          </p>
                        )}
                        {book.sharedBodyImages > 0 && (
                          <p className="mt-0.5 text-xs font-medium text-[#ffd28a]">
                            照片本体与原书共享 {book.sharedBodyImages} 张，点 ⋯ 补齐复制
                          </p>
                        )}
                        <p className="mt-0.5 text-xs text-white/60">最近更新 {fmtDate(book.updatedAt)}</p>
                      </div>
                    </button>
                    <button
                      type="button"
                      aria-label={`《${book.title}》更多操作`}
                      className="absolute right-2 top-2 z-10 flex h-9 w-9 items-center justify-center rounded-full bg-black/55 text-lg text-white backdrop-blur-sm"
                      onClick={() => setMenuFor(menuFor === book.id ? null : book.id)}
                    >
                      ⋯
                    </button>
                    {menuFor === book.id ? (
                      <div className="absolute right-2 top-12 z-20 flex w-44 flex-col overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] shadow-xl">
                        {[
                          { label: "编辑信息", fn: () => { setEditing(book); setMenuFor(null); } },
                          { label: exportProgress || "导出整本书", fn: () => { void exportBook(book); setMenuFor(null); } },
                          { label: duplicateProgress || "复制一本", fn: () => { void duplicateBook(book.id); setMenuFor(null); } },
                          ...(allBooks.length > 1
                            ? [{ label: "完整性对照…", fn: () => { setCompareFor(book); setMenuFor(null); } }]
                            : []),
                          ...(book.sharedBodyImages > 0
                            ? [{ label: `补齐照片本体（${book.sharedBodyImages}张）`, fn: () => { void completeBodies(book.id); setMenuFor(null); } }]
                            : []),
                          { label: book.archived ? "取消归档" : "归档", fn: () => { archive.mutate(book); setMenuFor(null); } },
                          { label: "删除这本书", fn: () => { setDeleting(book); setMenuFor(null); } },
                        ].map((item) => (
                          <button key={item.label} type="button" className="px-3 py-2.5 text-left text-sm hover:bg-[var(--surface-2)]" onClick={item.fn}>
                            {item.label}
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}

      {page === "shelf" ? <ImageRetentionPanel books={allBooks} /> : null}

      {editing !== null ? (
        <BookEditor
          book={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onCreated={(id) => onOpenBook(id)}
        />
      ) : null}
      {compareFor ? (
        <Modal title={`《${compareFor.title}》与哪本书对照？`} onClose={() => setCompareFor(null)}>
          <p className="text-sm text-[var(--dim)]">选一本书逐项对照：条目/章节字数摘要/地图/沙盒/图片分类与本体/共用编号与共享本体，只列不一致项。</p>
          <div className="mt-3 flex flex-col gap-2">
            {allBooks.filter((b) => b.id !== compareFor.id).map((b) => (
              <button key={b.id} type="button" className={btnCls}
                onClick={() => void runCompare(compareFor, b)}>
                与《{b.title}》对照
              </button>
            ))}
          </div>
        </Modal>
      ) : null}
      {compareResult ? (
        <Modal title="完整性对照报告" onClose={() => setCompareResult(null)}>
          <p className={`text-base font-semibold ${compareResult.ok ? "text-[var(--green)]" : "text-[#ffd28a]"}`}>
            {compareResult.ok
              ? `完全一致：《${compareResult.sourceTitle}》与《${compareResult.copyTitle}》逐项对上`
              : `有 ${compareResult.mismatches.length} 项不一致`}
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="text-left text-[var(--dim)]">
                <th className="py-1 pr-3 font-medium">项目</th>
                <th className="py-1 pr-3 font-medium">{compareResult.sourceTitle}</th>
                <th className="py-1 font-medium">{compareResult.copyTitle}</th>
              </tr></thead>
              <tbody>
                {([
                  ["章节 / 正文字数", "chapters", "words"],
                  ["条目总数", "entities", null],
                  ["Markdown 文档", "markdownDocs", null],
                  ["地图 / 地点", "maps", "mapFeatures"],
                  ["位置点 / 连线", "chapterPoints", "chapterLinks"],
                  ["沙盒散布 / 锚点", "compositionScatter", "compositionAnchors"],
                  ["图片登记 / 本体存在", "imagesRegistered", "imagesPresent"],
                ] as const).map(([label, k1, k2]) => (
                  <tr key={label} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-3">{label}</td>
                    <td className="py-1.5 pr-3">{String(compareResult.source[k1] ?? "-")}{k2 ? ` / ${String(compareResult.source[k2] ?? "-")}` : ""}</td>
                    <td className="py-1.5">{String(compareResult.copy[k1] ?? "-")}{k2 ? ` / ${String(compareResult.copy[k2] ?? "-")}` : ""}</td>
                  </tr>
                ))}
                <tr className="border-t border-[var(--border)]">
                  <td className="py-1.5 pr-3">共用图片编号 / 共享本体</td>
                  <td className="py-1.5 pr-3" colSpan={2}>{compareResult.sharedImageIds} / {compareResult.sharedBlobKeys}（应为 0 / 0）</td>
                </tr>
              </tbody>
            </table>
          </div>
          {compareResult.mismatches.length ? (
            <ul className="mt-3 list-disc pl-5 text-sm leading-relaxed text-[#ffd28a]">
              {compareResult.mismatches.map((m) => <li key={m}>{m}</li>)}
            </ul>
          ) : null}
        </Modal>
      ) : null}
      {importChoice ? (
        <Modal title="书架里已有这本书，内容不同" onClose={() => setImportChoice(null)}>
          <p className="text-sm leading-relaxed text-[var(--dim)]">
            《{importChoice.check.incomingTitle}》与书架里的《{importChoice.check.existingTitle}》是同一本书（bookUuid 相同）但内容有差异，不会静默覆盖。选一种处理：
          </p>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[var(--dim)]">
                  <th className="py-1 pr-3 font-medium">项目</th>
                  <th className="py-1 pr-3 font-medium">书架现有</th>
                  <th className="py-1 font-medium">书包里</th>
                </tr>
              </thead>
              <tbody>
                {([
                  ["章节", importChoice.check.existing?.chapters, importChoice.check.incoming.chapters],
                  ["正文字数", importChoice.check.existing?.words, importChoice.check.incoming.words],
                  ["条目", importChoice.check.existing?.entities, importChoice.check.incoming.entities],
                  ["图片", importChoice.check.existing?.images, importChoice.check.incoming.images],
                  ["地图 / 地点", `${importChoice.check.existing?.maps ?? "-"} / ${importChoice.check.existing?.mapFeatures ?? "-"}`,
                    `${importChoice.check.incoming.maps} / ${importChoice.check.incoming.mapFeatures}`],
                  ["沙盒", importChoice.check.existing?.sandboxes, importChoice.check.incoming.sandboxes],
                ] as const).map(([label, oldV, newV]) => (
                  <tr key={label} className="border-t border-[var(--border)]">
                    <td className="py-1.5 pr-3">{label}</td>
                    <td className="py-1.5 pr-3">{oldV ?? "-"}</td>
                    <td className="py-1.5">{newV}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex flex-col gap-2">
            <button type="button" className={primaryBtnCls}
              onClick={() => void runImport(importChoice.file, "overwrite")}>
              覆盖更新（保留书架位置，覆盖前自动留可恢复备份）
            </button>
            <button type="button" className={btnCls}
              onClick={() => void runImport(importChoice.file, "copy")}>
              另存为新的一本（书名后加递增数字，图片本体独立）
            </button>
            <button type="button" className={btnCls} onClick={() => setImportChoice(null)}>
              取消，不导入
            </button>
          </div>
        </Modal>
      ) : null}
      {deleting ? (
        <ConfirmModal
          title="删除这本书？"
          body={`《${deleting.title}》及其全部设定、人物、大纲、章节都会被删除，不能恢复。想留档的话先归档，或者进书里导出备份。`}
          confirmLabel="确认删除"
          pending={del.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => del.mutate(deleting.id)}
        />
      ) : null}
      {inspEditing !== null ? (
        <EntityEditor
          heading={inspEditing === "new" ? "记一个点子" : "编辑点子"}
          bookId={null}
          kind="inspiration"
          entity={inspEditing === "new" ? null : inspEditing}
          fields={[
            { key: "title", label: "点子标题", required: true, placeholder: "一句话概括" },
            { key: "category", label: "类型", type: "select", options: ["创意", "命名", "场景片段", "对话梗", "参考链接", "其他"] },
            { key: "body", label: "内容", type: "textarea", rows: 5 },
            { key: "tags", label: "标签", placeholder: "用空格分隔" },
          ]}
          image={{ label: "配图（可选）", orientation: "landscape", genPlaceholder: "描述这个点子的画面", aspect: "aspect-[4/3]" }}
          onClose={() => setInspEditing(null)}
        />
      ) : null}
      {moveFor ? (
        <Modal title="挪进哪本书？" onClose={() => setMoveFor(null)}>
          {allBooks.length === 0 ? (
            <p className="text-[var(--dim)]">还没有书，先建一本书再挪。</p>
          ) : (
            <div className="flex flex-col gap-2">
              {allBooks.map((b) => (
                <button key={b.id} type="button" className={`${btnCls} justify-start`} disabled={move.isPending} onClick={() => move.mutate({ id: moveFor.id, bookId: b.id })}>
                  《{b.title}》<span className="text-[var(--faint)]">{b.status}</span>
                </button>
              ))}
            </div>
          )}
        </Modal>
      ) : null}
    </div>
  );
}
