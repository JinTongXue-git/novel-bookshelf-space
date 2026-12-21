// 整本书包导出/导入（自包含 zip）：数据 + images/ 全部照片本体 +
// images-manifest 对照表。zip 用 store（不压缩）格式手写，图片本身已是
// WebP/JPEG 压缩格式，再压收益小；导入兼容 store 与 deflate 两种条目。

import { bytesToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";

type PackageManifest = ApiResponse<typeof api, "exportBookPackage">;
type Progress = (done: number, total: number, label: string) => void;

/* ---------- CRC32 ---------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = (CRC_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ---------- zip writer (store) ---------- */
interface ZipEntryInput {
  name: string;
  blob: Blob;
}

async function buildZip(entries: ZipEntryInput[], onProgress?: Progress): Promise<Blob> {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: { nameBytes: Uint8Array; crc: number; size: number; offset: number }[] = [];
  let offset = 0;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const nameBytes = encoder.encode(entry.name);
    const bytes = new Uint8Array(await entry.blob.arrayBuffer());
    const crc = crc32(bytes);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true); // UTF-8 filenames
    header.setUint16(8, 0, true); // store
    header.setUint32(14, crc, true);
    header.setUint32(18, bytes.length, true);
    header.setUint32(22, bytes.length, true);
    header.setUint16(26, nameBytes.length, true);
    parts.push(header.buffer, nameBytes, entry.blob);
    central.push({ nameBytes, crc, size: bytes.length, offset });
    offset += 30 + nameBytes.length + bytes.length;
    onProgress?.(i + 1, entries.length, entry.name);
  }
  const centralStart = offset;
  for (const c of central) {
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 20, true);
    header.setUint16(8, 0x0800, true);
    header.setUint16(10, 0, true);
    header.setUint32(16, c.crc, true);
    header.setUint32(20, c.size, true);
    header.setUint32(24, c.size, true);
    header.setUint16(28, c.nameBytes.length, true);
    header.setUint32(42, c.offset, true);
    parts.push(header.buffer, c.nameBytes);
    offset += 46 + c.nameBytes.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, central.length, true);
  end.setUint16(10, central.length, true);
  end.setUint32(12, offset - centralStart, true);
  end.setUint32(16, centralStart, true);
  parts.push(end.buffer);
  return new Blob(parts, { type: "application/zip" });
}

/* ---------- zip reader ---------- */
async function readZip(file: File): Promise<Map<string, Blob>> {
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0 && i >= buf.length - 22 - 65536; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("这不是一个有效的书包 zip 文件");
  const count = view.getUint16(eocd + 10, true);
  let pos = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  const out = new Map<string, Blob>();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(pos, true) !== 0x02014b50) break;
    const method = view.getUint16(pos + 10, true);
    const compSize = view.getUint32(pos + 20, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);
    const name = decoder.decode(buf.subarray(pos + 46, pos + 46 + nameLen));
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const comp = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      out.set(name, new Blob([comp.slice()]));
    } else if (method === 8 && typeof DecompressionStream !== "undefined") {
      const stream = new Blob([comp.slice()]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out.set(name, await new Response(stream).blob());
    } else {
      throw new Error(`书包里有不支持的压缩条目：${name}`);
    }
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function extOfKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return /^[a-z0-9]{2,5}$/.test(ext) ? ext : "webp";
}

/** 一键导出整本书包 zip：数据 + images/ 全部照片本体（三档）+ 对照表。 */
export async function exportBookPackageZip(
  bookId: number,
  onProgress?: Progress,
): Promise<{ filename: string; blob: Blob; images: number }> {
  const manifest = await api.exportBookPackage({ bookId });
  const entries: ZipEntryInput[] = [];
  const json = (name: string, value: unknown) =>
    entries.push({ name, blob: new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }) });
  json("manifest.json", manifest);
  json("book.json", manifest.book);
  json("entities.json", manifest.entities);
  json("maps.json", manifest.maps);
  json("images-manifest.json", {
    count: manifest.images.length,
    note: "图片登记对照表：编号 id ↔ 文件名 filename ↔ 用途 purpose ↔ 主人 owner；本体在 images/（原图）、images/thumb/、images/medium/。",
    images: manifest.images.map((i) => ({
      id: i.id, filename: i.filename, purpose: i.purpose,
      ownerKind: i.ownerKind, ownerId: i.ownerId,
      width: i.width, height: i.height, bytes: i.bytes,
      thumbBytes: i.thumbBytes, mediumBytes: i.mediumBytes,
      mimeType: i.mimeType, blobKey: i.blobKey, thumbKey: i.thumbKey, mediumKey: i.mediumKey,
    })),
  });

  const fetches: { name: string; url: string }[] = [];
  for (const img of manifest.images) {
    if (img.originalUrl) fetches.push({ name: `images/${img.filename}`, url: img.originalUrl });
    if (img.thumbUrl && img.thumbKey) fetches.push({ name: `images/thumb/${img.id}.thumb.${extOfKey(img.thumbKey)}`, url: img.thumbUrl });
    if (img.mediumUrl && img.mediumKey) fetches.push({ name: `images/medium/${img.id}.medium.${extOfKey(img.mediumKey)}`, url: img.mediumUrl });
  }
  const maps = manifest.maps as { snapshotImages?: { filename: string; url: string | null }[] };
  for (const snap of maps.snapshotImages ?? []) {
    if (snap.url) fetches.push({ name: `images/snapshots/${snap.filename}`, url: snap.url });
  }
  let done = 0;
  for (const f of fetches) {
    const res = await fetch(f.url);
    if (!res.ok) throw new Error(`图片本体读取失败（${res.status}）：${f.name}`);
    entries.push({ name: f.name, blob: await res.blob() });
    done += 1;
    onProgress?.(done, fetches.length, f.name);
  }
  const blob = await buildZip(entries);
  return { filename: `${manifest.title}-整本书包.zip`, blob, images: manifest.images.length };
}

/** 导入整本书包 zip：逐张存回图片本体，再导入数据，编号不变、引用自动对上。 */
export async function importBookPackageZip(
  file: File,
  onProgress?: Progress,
): Promise<{ bookId: number; title: string; images: number; imagesPresent: number; missing: number; alreadyImported: boolean }> {
  const files = await readZip(file);
  const manifestBlob = files.get("manifest.json");
  if (!manifestBlob) throw new Error("书包里没有 manifest.json，不是整本书包");
  const manifest = JSON.parse(await manifestBlob.text()) as PackageManifest;
  const uploads: { blobKey: string; mimeType: string; blob: Blob; label: string }[] = [];
  for (const img of manifest.images) {
    const original = files.get(`images/${img.filename}`);
    if (original) uploads.push({ blobKey: img.blobKey, mimeType: img.mimeType || "image/webp", blob: original, label: img.filename });
    const thumb = img.thumbKey ? files.get(`images/thumb/${img.id}.thumb.${extOfKey(img.thumbKey)}`) : undefined;
    if (thumb && img.thumbKey) uploads.push({ blobKey: img.thumbKey, mimeType: "image/webp", blob: thumb, label: `${img.id} thumb` });
    const medium = img.mediumKey ? files.get(`images/medium/${img.id}.medium.${extOfKey(img.mediumKey)}`) : undefined;
    if (medium && img.mediumKey) uploads.push({ blobKey: img.mediumKey, mimeType: "image/webp", blob: medium, label: `${img.id} medium` });
  }
  const maps = manifest.maps as { snapshotImages?: { filename: string; blobKey: string; mimeType?: string }[] };
  for (const snap of maps.snapshotImages ?? []) {
    const blob = files.get(`images/snapshots/${snap.filename}`);
    if (blob) uploads.push({ blobKey: snap.blobKey, mimeType: snap.mimeType || "image/jpeg", blob, label: snap.filename });
  }
  let done = 0;
  for (const up of uploads) {
    await api.putImageBody({
      blobKey: up.blobKey,
      mimeType: up.mimeType,
      dataBase64: await blobToBase64(up.blob),
    });
    done += 1;
    onProgress?.(done, uploads.length, up.label);
  }
  const result = await api.importBookPackage({
    manifest: manifest as unknown as Record<string, unknown>,
  });
  return {
    bookId: result.bookId,
    title: manifest.title,
    images: result.images,
    imagesPresent: result.imagesPresent,
    missing: result.missingImages.length,
    alreadyImported: result.alreadyImported,
  };
}
