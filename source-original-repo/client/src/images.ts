import { api } from "./api";
import type { Book, Entity } from "./lib";

/**
 * Three-tier image pipeline.
 *
 * AI-generated originals are ~600KB each; a card wall of 33 characters used
 * to download ~20MB before anything looked right. Now every original gets
 * two derived tiers registered in the server-side metadata mapping
 * (image_variants): thumb ~320px WebP q72 (10–25KB, card walls / graph /
 * map avatars / list avatars) and medium ~800px WebP q80 (detail views).
 * The original is only fetched when the user taps to view it full-size.
 * A 16px LQIP blur placeholder (a few hundred bytes) paints instantly.
 *
 * Derivation happens in the browser (canvas WebP encoder) because that is
 * where the bytes are reachable: uploads start here, generated images are
 * fetched once from their own-origin blob URL, and legacy images are
 * backfilled the same way on first open.
 */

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

/** Best URL for a display slot: thumb for walls/avatars, medium for detail. */
export function pickUrl(set: ImageSet | null, tier: "thumb" | "medium"): string | null {
  if (!set) return null;
  return tier === "thumb"
    ? set.thumb ?? set.medium ?? set.original
    : set.medium ?? set.original ?? set.thumb;
}

/* ---------- derivation (canvas resize + WebP encode) ---------- */

interface DerivedTier {
  blob: Blob;
  width: number;
  height: number;
}

export interface DerivedVariants {
  width: number;
  height: number;
  thumb: DerivedTier;
  medium: DerivedTier;
  blurData: string;
}

const THUMB_WIDTH = 320;
const MEDIUM_WIDTH = 800;
export const ORIGINAL_MAX_WIDTH = 1600;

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
    // Keep the object URL alive until drawImage has run; revoke lazily.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

function encodeCanvas(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob && blob.type === "image/webp") return resolve(blob);
        // Browser without WebP encoding (older Safari): JPEG is the fallback.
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
): Promise<DerivedTier> {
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

async function makeBlurData(
  source: ImageBitmap | HTMLImageElement,
  srcW: number,
  srcH: number,
): Promise<string> {
  try {
    const w = 16;
    const h = Math.max(1, Math.round((srcH * w) / srcW));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return "";
    ctx2d.drawImage(source, 0, 0, w, h);
    const blob = await encodeCanvas(canvas, 0.5);
    return await blobToDataUrl(blob);
  } catch {
    return "";
  }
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

/** Derive thumb + medium + blur placeholder from an original image blob. */
export async function deriveVariants(source: Blob): Promise<DerivedVariants> {
  const decoded = await decodeImage(source);
  const srcW = "naturalWidth" in decoded ? decoded.naturalWidth : decoded.width;
  const srcH = "naturalHeight" in decoded ? decoded.naturalHeight : decoded.height;
  if (!srcW || !srcH) throw new Error("图片读取失败");
  const [thumb, medium, blurData] = await Promise.all([
    resizeTo(decoded, srcW, srcH, THUMB_WIDTH, 0.72),
    resizeTo(decoded, srcW, srcH, MEDIUM_WIDTH, 0.8),
    makeBlurData(decoded, srcW, srcH),
  ]);
  if ("close" in decoded) decoded.close();
  return { width: srcW, height: srcH, thumb, medium, blurData };
}

/** Cap an uploaded original at 1600px WebP q85 so storage stays sane. */
export async function capOriginal(source: Blob): Promise<Blob> {
  const decoded = await decodeImage(source);
  const srcW = "naturalWidth" in decoded ? decoded.naturalWidth : decoded.width;
  const srcH = "naturalHeight" in decoded ? decoded.naturalHeight : decoded.height;
  if (!srcW || !srcH) throw new Error("图片读取失败");
  if (srcW <= ORIGINAL_MAX_WIDTH && source.size <= 900 * 1024 && source.type !== "image/png") {
    if ("close" in decoded) decoded.close();
    return source;
  }
  const capped = await resizeTo(decoded, srcW, srcH, ORIGINAL_MAX_WIDTH, 0.85);
  if ("close" in decoded) decoded.close();
  return capped.blob;
}

/**
 * Derive + register variants for an image already stored under `key`.
 * `source` is the original blob when we have it locally (upload), otherwise
 * the original is fetched once from its own-origin URL (AI generation,
 * legacy backfill). Returns the variant URLs; throws on failure so callers
 * can fall back to the original (backfill will retry on a later open).
 */
export async function ensureVariants(
  key: string,
  source: Blob | string,
  originalBytes = 0,
): Promise<{ thumbUrl: string; mediumUrl: string; thumbBytes: number; mediumBytes: number }> {
  const blob = typeof source === "string" ? await (await fetch(source)).blob() : source;
  const derived = await deriveVariants(blob);
  const [thumb64, medium64] = await Promise.all([
    blobToBase64(derived.thumb.blob),
    blobToBase64(derived.medium.blob),
  ]);
  return api.registerImageVariants({
    originalKey: key,
    width: derived.width,
    height: derived.height,
    originalBytes: originalBytes || blob.size,
    thumb: { dataBase64: thumb64, mimeType: derived.thumb.blob.type || "image/jpeg" },
    medium: { dataBase64: medium64, mimeType: derived.medium.blob.type || "image/jpeg" },
    blurData: derived.blurData,
  });
}

/* ---------- legacy backfill ---------- */

export interface BackfillProgress {
  done: number;
  total: number;
  failed: number;
}

let backfillPromise: Promise<BackfillProgress> | null = null;

/**
 * One-time compression of legacy originals that have no variants yet.
 * Idempotent and singleton: concurrent callers share the same run, and a
 * later open only processes whatever is still missing. Runs a few images
 * at a time so the page stays usable while it works.
 */
export function backfillImageVariants(
  onProgress?: (p: BackfillProgress) => void,
): Promise<BackfillProgress> {
  if (backfillPromise) return backfillPromise;
  backfillPromise = (async () => {
    const status = await api.getImagePipeline({});
    const queue = [...status.missing];
    const progress: BackfillProgress = { done: 0, total: queue.length, failed: 0 };
    onProgress?.({ ...progress });
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      for (;;) {
        const item = queue.shift();
        if (!item) return;
        try {
          await ensureVariants(item.key, item.url, item.bytes);
        } catch {
          progress.failed += 1;
        }
        progress.done += 1;
        onProgress?.({ ...progress });
      }
    });
    await Promise.all(workers);
    return progress;
  })().finally(() => {
    backfillPromise = null;
  });
  return backfillPromise;
}

export function fmtBytes(n: number): string {
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)}MB`;
  if (n >= 1024) return `${Math.round(n / 1024)}KB`;
  return `${n}B`;
}
