// 相片前端管线：按分类压缩到保留档（封面/地图800、人物/图鉴/素材320）、
// 统一上传登记、AI 生成后压缩登记删临时原图。与服务端 imageRetention.ts 对应。
import { api } from "./api";
import type { Book, Entity } from "./lib";

/**
 * 相片保留档管线（2026-12-22 Wong 定）。
 *
 * 每张相片只保留一档：封面与地图类宽 800 WebP q80，人物/图鉴/素材
 * 宽 320 WebP q72；不保留原图与多余档位，放大查看也看保留档。
 * 透明地点图（256/128 带透明）与 SVG 是代码内置素材，不走这套管线。
 *
 * 上传统一走 uploadBookImage 接口：页面先按分类压缩到保留档，
 * 接口存本体、登记编号绑定到书。AI 生成先 generateImage 出临时原图，
 * 压缩登记后 discardTempImage 删临时原图。
 * 存量相片清理走 pruneBookImages：调用方必须先导出整书包留底。
 */

export type ImageCategory = "cover" | "character" | "atlas" | "map" | "material" | "other";

export function retainSpec(category: ImageCategory): { width: number; quality: number; label: string } {
  return category === "cover" || category === "map"
    ? { width: 800, quality: 0.8, label: "宽800 WebP q80" }
    : { width: 320, quality: 0.72, label: "宽320 WebP q72" };
}

export interface ImageSet {
  thumb: string | null;
  medium: string | null;
  original: string | null;
  blur: string | null;
  width: number;
  height: number;
}

export function entityImageSet(e: Entity, fallback?: ImageSet | null): ImageSet | null {
  if (e.imageUrl) {
    return {
      thumb: e.imageThumbUrl,
      medium: e.imageMediumUrl,
      original: e.imageUrl,
      blur: e.imageBlur,
      width: e.imageWidth,
      height: e.imageHeight,
    };
  }
  return fallback ?? null;
}

export function bookCoverSet(b: Book, fallback?: ImageSet | null): ImageSet | null {
  if (b.coverUrl) {
    return {
      thumb: b.coverThumbUrl,
      medium: b.coverMediumUrl,
      original: b.coverUrl,
      blur: b.coverBlur,
      width: 0,
      height: 0,
    };
  }
  return fallback ?? null;
}

/** 保留档就是本体：thumb/medium 槽位为空时回落到本体 URL。 */
export function pickUrl(set: ImageSet | null, tier: "thumb" | "medium"): string | null {
  if (!set) return null;
  return tier === "thumb"
    ? set.thumb ?? set.original ?? set.medium
    : set.medium ?? set.original ?? set.thumb;
}

/* ---------- 按分类压缩到保留档（canvas WebP 编码） ---------- */

async function decodeImage(source: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(source);
    } catch {
      /* fall through to <img> decode */
    }
  }
  const url = URL.createObjectURL(source);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function encodeCanvas(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.type === "image/webp") return resolve(blob);
        canvas.toBlob(
          (jpg) => (jpg ? resolve(jpg) : reject(new Error("图片压缩失败"))),
          "image/jpeg",
          quality,
        );
      },
      "image/webp",
      quality,
    );
  });
}

/** Resize with successive halving steps so downscales stay sharp. */
async function resizeTo(
  source: ImageBitmap | HTMLImageElement,
  srcW: number,
  srcH: number,
  targetWidth: number,
  quality: number,
): Promise<{ blob: Blob; width: number; height: number }> {
  const scale = Math.min(1, targetWidth / srcW);
  const outW = Math.max(1, Math.round(srcW * scale));
  const outH = Math.max(1, Math.round(srcH * scale));
  let current: CanvasImageSource = source;
  let curW = srcW;
  let curH = srcH;
  while (curW / 2 >= outW && curW > outW) {
    const stepW = Math.max(outW, Math.round(curW / 2));
    const stepH = Math.max(1, Math.round((curH * stepW) / curW));
    const step = document.createElement("canvas");
    step.width = stepW;
    step.height = stepH;
    const sctx = step.getContext("2d");
    if (!sctx) throw new Error("图片压缩失败");
    sctx.imageSmoothingEnabled = true;
    sctx.imageSmoothingQuality = "high";
    sctx.drawImage(current, 0, 0, stepW, stepH);
    current = step;
    curW = stepW;
    curH = stepH;
  }
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx2d = canvas.getContext("2d");
  if (!ctx2d) throw new Error("图片压缩失败");
  ctx2d.imageSmoothingEnabled = true;
  ctx2d.imageSmoothingQuality = "high";
  ctx2d.drawImage(current, 0, 0, outW, outH);
  const blob = await encodeCanvas(canvas, quality);
  return { blob, width: outW, height: outH };
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(blob);
  });
}

async function blobToBase64(blob: Blob): Promise<string> {
  const url = await blobToDataUrl(blob);
  return url.slice(url.indexOf(",") + 1);
}

export interface CompressedImage {
  blob: Blob;
  width: number;
  height: number;
  blurData: string;
}

/** 把一张相片压到分类保留档（封面/地图 800 q80，其余 320 q72）+ 模糊占位。 */
export async function compressForCategory(source: Blob, category: ImageCategory): Promise<CompressedImage> {
  const spec = retainSpec(category);
  const decoded = await decodeImage(source);
  const srcW = "naturalWidth" in decoded ? decoded.naturalWidth : decoded.width;
  const srcH = "naturalHeight" in decoded ? decoded.naturalHeight : decoded.height;
  if (!srcW || !srcH) throw new Error("图片读取失败");
  const [retained, blur] = await Promise.all([
    resizeTo(decoded, srcW, srcH, spec.width, spec.quality),
    resizeTo(decoded, srcW, srcH, 16, 0.5).catch(() => null),
  ]);
  if ("close" in decoded) decoded.close();
  return {
    blob: retained.blob,
    width: retained.width,
    height: retained.height,
    blurData: blur ? await blobToDataUrl(blur.blob).catch(() => "") : "",
  };
}

/* ---------- 统一上传：手动与 AI 生成同一套 ---------- */

export interface UploadedImage {
  key: string;
  url: string;
  imageId: string;
}

export async function uploadBookImageFile(
  bookId: number | null,
  category: ImageCategory,
  source: Blob,
  purpose = "",
): Promise<UploadedImage> {
  const compressed = await compressForCategory(source, category);
  const res = await api.uploadBookImage({
    bookId,
    category,
    purpose: purpose || category,
    image: {
      dataBase64: await blobToBase64(compressed.blob),
      mimeType: compressed.blob.type || "image/webp",
      width: compressed.width,
      height: compressed.height,
    },
    blurData: compressed.blurData,
  });
  return { key: res.key, url: res.url, imageId: res.imageId };
}

/** AI 生成 → 按分类压缩 → 统一接口登记 → 删临时原图。 */
export async function generateBookImage(
  bookId: number | null,
  category: ImageCategory,
  prompt: string,
  orientation: "square" | "landscape" | "portrait",
  purpose = "",
): Promise<UploadedImage> {
  const temp = await api.generateImage({ prompt, orientation, bookId, purpose: purpose || category });
  try {
    const blob = await (await fetch(temp.url)).blob();
    return await uploadBookImageFile(bookId, category, blob, purpose);
  } finally {
    await api.discardTempImage({ key: temp.key, imageId: temp.imageId }).catch(() => undefined);
  }
}

/* ---------- 存量清理：先导出留底，再删原图与多余档 ---------- */

export interface PruneProgress {
  done: number;
  total: number;
  pruned: number;
  freedBytes: number;
}

/**
 * 执行一本书的保留档清理。backupExportedAt 是整书包留底导出的时间，
 * 没有留底不许调用（服务端也会校验并记录留底清单）。
 * 已有保留档的相片服务端直接提升删除；缺保留档的先在页面压缩再传入。
 */
export async function pruneBookImages(
  bookId: number,
  backupExportedAt: string,
  onProgress?: (p: PruneProgress) => void,
): Promise<PruneProgress & { skipped: number; keptSharedBlobs: number }> {
  const plan = await api.getImagePrunePlan({ bookId });
  const pending = plan.items.filter((i) => !i.alreadyPruned);
  const progress: PruneProgress = { done: 0, total: pending.length, pruned: 0, freedBytes: 0 };
  let skipped = 0;
  let keptSharedBlobs = 0;
  onProgress?.({ ...progress });

  const chunkSize = 20;
  for (let at = 0; at < pending.length; at += chunkSize) {
    const chunk = pending.slice(at, at + chunkSize);
    const retainedUploads = [];
    for (const item of chunk) {
      if (item.needsUpload && item.sourceUrl) {
        const blob = await (await fetch(item.sourceUrl)).blob();
        const category = (["cover", "character", "atlas", "map", "material", "other"].includes(item.category)
          ? item.category
          : "other") as ImageCategory;
        const compressed = await compressForCategory(blob, category);
        retainedUploads.push({
          imageId: item.imageId,
          image: {
            dataBase64: await blobToBase64(compressed.blob),
            mimeType: compressed.blob.type || "image/webp",
            width: compressed.width,
            height: compressed.height,
          },
          blurData: compressed.blurData,
        });
      }
    }
    const res = await api.pruneImageTiers({
      bookId,
      backupExportedAt,
      imageIds: chunk.map((i) => i.imageId),
      retainedUploads,
    });
    progress.pruned += res.pruned;
    progress.freedBytes += res.freedBytes;
    skipped += res.skipped;
    keptSharedBlobs += res.keptSharedBlobs;
    progress.done += chunk.length;
    onProgress?.({ ...progress });
  }
  return { ...progress, skipped, keptSharedBlobs };
}

export function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}
