import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { bytesToBase64 } from "@hatch/space-sdk/client";
import { Modal, btnCls, primaryBtnCls, useToast } from "./ui";

/**
 * 数据包面板：软件与数据分离的操作面。
 * 每本书导出为一个 JSON 数据包（manifest + 全部模块 + 地图 + 图片本体），
 * 可在任何一台干净书架上导入还原；书架层数据（灵感池、写作提示词）单独成包。
 */

const COUNT_LABEL: Record<string, string> = {
  entities: "条目总数", maps: "地图", mapFeatures: "地点", mapChapters: "地图章节",
  chapterPoints: "章节人物位置", chapterLinks: "章节连线", featureStateChanges: "三态变化",
  mapBackups: "地图备份", materialUsage: "素材使用记录", images: "图片", snapshotCells: "快照格",
};
const KIND_LABEL: Record<string, string> = {
  setting: "设定", character: "人物", relationship: "人物关系", outline: "大纲",
  chapter: "章节", chapter_version: "章节版本", annotation: "批注", foreshadow: "伏笔",
  timeline: "时间线", material: "素材", review: "审稿", publish: "发布",
  artifact_atlas: "法宝图鉴", technique_atlas: "功法图鉴", plant_atlas: "植物图鉴",
  talisman_atlas: "符箓图鉴", pill_atlas: "丹药图鉴", inheritance_atlas: "传承图鉴",
  sect_atlas: "宗门图鉴", char_image: "人物图", map_asset: "地图素材",
  inspiration: "灵感", writing_prompt: "写作提示词", progress: "阅读进度",
};

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}


interface PkgImage {
  key: string;
  contentType: string | null;
  variant: { thumbKey: string; mediumKey: string } | null;
  dataBase64: string | null;
  thumbDataBase64: string | null;
  mediumDataBase64: string | null;
}

/**
 * 服务端拿到的 blob URL 是相对路径、无法在服务端 fetch 本体；导出组装在
 * 浏览器里完成：凭 getImageUrls 逐张取本体（原图/thumb/medium/快照格）
 * 注入数据包，取不到的保留在 manifest.imagesMissing 里明示。
 */
async function injectImageBodies(pkg: Record<string, unknown>): Promise<string[]> {
  const images = (Array.isArray(pkg.images) ? pkg.images : []) as PkgImage[];
  const maps = (Array.isArray(pkg.maps) ? pkg.maps : []) as {
    snapshot: { cells: { index: number; key: string; dataBase64: string | null }[] } | null;
  }[];
  const wanted = new Map<string, (b64: string, type: string) => void>();
  for (const img of images) {
    if (!img.dataBase64) wanted.set(img.key, (b64, type) => { img.dataBase64 = b64; img.contentType = type; });
    if (img.variant && !img.thumbDataBase64) wanted.set(img.variant.thumbKey, (b64) => { img.thumbDataBase64 = b64; });
    if (img.variant && !img.mediumDataBase64) wanted.set(img.variant.mediumKey, (b64) => { img.mediumDataBase64 = b64; });
  }
  for (const m of maps) {
    for (const cell of m.snapshot?.cells ?? []) {
      if (!cell.dataBase64) wanted.set(cell.key, (b64) => { cell.dataBase64 = b64; });
    }
  }
  const missing: string[] = [];
  if (wanted.size === 0) return missing;
  const keys = [...wanted.keys()];
  const urlByKey = new Map<string, string | null>();
  for (let i = 0; i < keys.length; i += 200) {
    const res = await api.getImageUrls({ keys: keys.slice(i, i + 200) });
    for (const u of res.urls) urlByKey.set(u.key, u.url);
  }
  for (const [key, apply] of wanted) {
    const url = urlByKey.get(key);
    if (!url) { missing.push(key); continue; }
    try {
      const res = await fetch(url);
      if (!res.ok) { missing.push(key); continue; }
      const buf = new Uint8Array(await res.arrayBuffer());
      apply(bytesToBase64(buf), res.headers.get("content-type") ?? "application/octet-stream");
    } catch {
      missing.push(key);
    }
  }
  const manifest = (pkg.manifest ?? {}) as { imagesMissing?: string[] };
  manifest.imagesMissing = missing;
  pkg.manifest = manifest;
  return missing;
}

interface Report {
  title: string;
  ok: boolean;
  lines: string[];
  missing: string[];
}

export type PackageMode =
  | { type: "importBook" }
  | { type: "exportBook"; bookId: number; title: string }
  | { type: "shelf" };

export function PackagePanel({ mode, onClose }: { mode: PackageMode; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState("");
  const [includeImages, setIncludeImages] = useState(true);
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState("");

  const refreshAll = () => {
    void qc.invalidateQueries({ queryKey: ["books"] });
    void qc.invalidateQueries({ queryKey: ["writing-prompts"] });
  };

  async function doExportBook() {
    if (mode.type !== "exportBook") return;
    setBusy("正在组装数据包（逐张取图片本体）…");
    setError("");
    try {
      const res = await api.exportBookPackage({ bookId: mode.bookId, includeImageData: includeImages });
      if (includeImages) await injectImageBodies(res.package);
      const manifest = (res.package.manifest ?? {}) as {
        counts?: Record<string, number>; entitiesByKind?: Record<string, number>; imagesMissing?: string[];
      };
      downloadJson(`《${mode.title}》数据包.json`, res.package);
      setReport({
        title: `《${mode.title}》已导出`,
        ok: (manifest.imagesMissing?.length ?? 0) === 0,
        lines: [
          ...Object.entries(manifest.counts ?? {}).map(([k, v]) => `${COUNT_LABEL[k] ?? k}：${v}`),
          ...Object.entries(manifest.entitiesByKind ?? {}).map(([k, v]) => `${KIND_LABEL[k] ?? k}：${v}`),
        ],
        missing: manifest.imagesMissing ?? [],
      });
      toast("数据包已下载");
    } catch (e) {
      setError(e instanceof Error ? e.message : "导出失败");
    } finally {
      setBusy("");
    }
  }

  async function doExportShelf() {
    setBusy("正在组装书架数据包…");
    setError("");
    try {
      const res = await api.exportShelf({ includeImageData: includeImages });
      if (includeImages) await injectImageBodies(res.package);
      const manifest = (res.package.manifest ?? {}) as {
        counts?: Record<string, number>; entitiesByKind?: Record<string, number>; imagesMissing?: string[];
      };
      downloadJson("书架层数据包.json", res.package);
      setReport({
        title: "书架层数据已导出（灵感池 + 写作提示词）",
        ok: (manifest.imagesMissing?.length ?? 0) === 0,
        lines: Object.entries(manifest.entitiesByKind ?? {}).map(([k, v]) => `${KIND_LABEL[k] ?? k}：${v}`),
        missing: manifest.imagesMissing ?? [],
      });
      toast("书架数据包已下载");
    } catch (e) {
      setError(e instanceof Error ? e.message : "导出失败");
    } finally {
      setBusy("");
    }
  }

  async function onImportFile(file: File | undefined) {
    if (!file) return;
    setBusy("正在导入并核对数量…");
    setError("");
    setReport(null);
    try {
      const pkg = JSON.parse(await file.text()) as Record<string, unknown>;
      const manifest = (pkg.manifest ?? {}) as { kind?: string };
      if (manifest.kind === "shelf" || mode.type === "shelf") {
        const res = await api.importShelf({ package: pkg });
        setReport({
          title: "书架层数据导入完成",
          ok: res.imagesMissing.length === 0,
          lines: [
            `新增 ${res.added} 条，跳过已有 ${res.skipped} 条（按 uuid 去重，不覆盖）`,
            ...Object.entries(res.entitiesByKind).map(([k, v]) => `${KIND_LABEL[k] ?? k}：新增 ${v}`),
            `图片恢复 ${res.imagesRestored} 张`,
          ],
          missing: res.imagesMissing,
        });
      } else {
        const res = await api.importBookPackage({ package: pkg });
        if (!res.ok && res.conflict) {
          setReport({
            title: `《${res.title}》导入被拒绝`,
            ok: false,
            lines: [
              `书架上已有同 uuid 的书《${res.conflict.title}》（id ${res.conflict.bookId}），不直接覆盖。`,
              "要重新导入，先导出并删除现有那本，或在数据包里换一个 book uuid。",
            ],
            missing: [],
          });
        } else {
          const mismatches = Object.entries(res.manifestCounts)
            .filter(([k, v]) => (res.counts[k] ?? 0) !== v)
            .map(([k, v]) => `${COUNT_LABEL[k] ?? k}：包内 ${v} → 导入 ${res.counts[k] ?? 0}`);
          setReport({
            title: `《${res.title}》导入完成`,
            ok: mismatches.length === 0 && res.imagesMissing.length === 0,
            lines: [
              ...Object.entries(res.counts).map(([k, v]) => `${COUNT_LABEL[k] ?? k}：${v}`),
              ...Object.entries(res.entitiesByKind).map(([k, v]) => `${KIND_LABEL[k] ?? k}：${v}`),
              `图片恢复 ${res.imagesRestored} 张`,
              ...(mismatches.length ? ["数量不一致：", ...mismatches] : ["与 manifest 数量核对一致 ✓"]),
            ],
            missing: res.imagesMissing,
          });
          toast(`《${res.title}》已导入书架`);
        }
      }
      refreshAll();
    } catch (e) {
      setError(e instanceof Error ? e.message : "导入失败：文件不是有效的数据包 JSON");
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const heading = mode.type === "exportBook" ? `导出《${mode.title}》数据包`
    : mode.type === "importBook" ? "导入一本书的数据包" : "书架层数据（灵感池 + 写作提示词）";

  return (
    <Modal title={heading} onClose={onClose} wide>
      <div className="space-y-3 text-sm">
        <p className="text-[var(--dim)]">
          {mode.type === "exportBook"
            ? "把这本书的全部数据（设定、人物、图鉴、章节、地图、图片本体）打包成一个 JSON 文件。书架软件不承载书数据——这个文件就是这本书，可存进数据仓库，在任何干净书架上导回。"
            : mode.type === "importBook"
              ? "选择一个书数据包 JSON 文件导入成一本新书：uuid 保留、内部引用自动改写、图片本体写回；同 uuid 已存在时拒绝覆盖并报告冲突。"
              : "灵感池与通用写作提示词不属于任何一本书，单独导出/导入，不混进书包。导入按 uuid 去重，已有条目跳过。"}
        </p>
        {mode.type !== "importBook" ? (
          <label className="flex items-center gap-2 text-[var(--dim)]">
            <input type="checkbox" checked={includeImages} onChange={(e) => setIncludeImages(e.target.checked)}
              className="h-4 w-4 accent-[var(--accent)]" />
            包含图片本体（base64；大书图片多时文件会很大，可先不含本体、再用 exportBookImage 逐张搬）
          </label>
        ) : null}
        <div className="flex flex-wrap gap-2">
          {mode.type === "exportBook" ? (
            <button type="button" className={primaryBtnCls} disabled={busy !== ""} onClick={() => void doExportBook()}>
              {busy || "导出数据包 JSON"}
            </button>
          ) : null}
          {mode.type === "shelf" ? (
            <button type="button" className={primaryBtnCls} disabled={busy !== ""} onClick={() => void doExportShelf()}>
              {busy || "导出书架数据包"}
            </button>
          ) : null}
          {mode.type !== "exportBook" ? (
            <>
              <input ref={fileRef} type="file" accept="application/json,.json" className="hidden"
                aria-label="选择数据包文件" onChange={(e) => void onImportFile(e.target.files?.[0])} />
              <button type="button" className={mode.type === "importBook" ? primaryBtnCls : btnCls}
                disabled={busy !== ""} onClick={() => fileRef.current?.click()}>
                {busy || (mode.type === "importBook" ? "选择书数据包文件导入" : "导入书架数据包")}
              </button>
            </>
          ) : null}
          <button type="button" className={btnCls} onClick={onClose}>关闭</button>
        </div>
        {error ? <p role="alert" className="text-[var(--accent)]">{error}</p> : null}
        {report ? (
          <section aria-label="核对结果" className="rounded-xl border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <h3 className="mb-2 font-semibold">{report.title}{report.ok ? " ✓" : ""}</h3>
            <ul className="grid gap-x-4 gap-y-1 sm:grid-cols-2">
              {report.lines.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
            {report.missing.length ? (
              <p className="mt-2 text-[var(--accent)]">
                图片本体缺失 {report.missing.length} 个（清单明示，不假装完整）：{report.missing.slice(0, 8).join("、")}
                {report.missing.length > 8 ? "…" : ""}
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </Modal>
  );
}
