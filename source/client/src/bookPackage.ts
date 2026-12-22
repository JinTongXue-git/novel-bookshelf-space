// 整本书包导出/导入（自包含 zip）：数据 + images/ 全部照片本体 +
// images-manifest 对照表。通用多线程管线（所有书共用，不针对某一本书，
// 大书小书同一套）：轻压缩不强压——照片本体已是 WebP/JPEG 压缩格式，
// zip 里 STORE 直存；只有文本 JSON 走 deflate 轻压缩。CPU 活（CRC、
// 文本压缩/解压、base64）交给 Web Worker 池按硬件线程数并行，
// 网络取本体/存本体用独立的并发上限与 CPU 线程重叠流水线推进；
// Worker 不可用（浏览器拦截等）自动退回主线程同逻辑，不崩页面。
// 进度按真实完成条目数报（节流刷新）。导入兼容 store 与 deflate。

import { bytesToBase64 } from "@hatch/space-sdk/client";
import { api, type ApiResponse } from "./api";
import { MAP_ASSET_DEFS, setBookMapAssetUrls } from "./map/sprites";

type PackageManifest = ApiResponse<typeof api, "exportBookPackage">;
type Progress = (done: number, total: number, label: string) => void;

/** 并行批量执行（保序）：limit 路同时跑，任一失败停止派新任务并抛出首个错误。
 *  打包/解包的本体抓取与存入都走这里，避免逐张串行等请求来回。 */
async function mapPool<T, R>(items: readonly T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  let failure: unknown = null;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      if (failure) return;
      const i = next++;
      if (i >= items.length) return;
      try {
        results[i] = await fn(items[i] as T, i);
      } catch (e) {
        if (!failure) failure = e;
        return;
      }
    }
  });
  await Promise.all(workers);
  if (failure) throw failure;
  return results;
}

/** 进度节流：最多约 8 次/秒通知页面（最后一张必报），免得每张图都触发整页重渲染。 */
function throttledProgress(onProgress?: Progress): Progress {
  let last = 0;
  return (done, total, label) => {
    if (!onProgress) return;
    const now = Date.now();
    if (done >= total || now - last >= 120) {
      last = now;
      onProgress(done, total, label);
    }
  };
}

/* ---------- 自适应并发：CPU 线程与网络并发分开调 ---------- */
const HARDWARE_THREADS = Math.max(1, Math.min(32, navigator.hardwareConcurrency || 4));
/** Worker 数：留一核给主线程 UI，上限 8 防内存/调度开销反噬。 */
const WORKER_COUNT = Math.max(1, Math.min(8, HARDWARE_THREADS - 1));
/** 取本体网络并发：可高于 CPU 线程数，上限 16 防打爆同源连接/网关。 */
const FETCH_LIMIT = Math.max(8, Math.min(16, HARDWARE_THREADS * 2));
/** 批量存本体并发批数（每批服务端再并行存入）。 */
const UPLOAD_BATCH_LIMIT = 3;

/* ---------- Web Worker 池：CRC / 文本轻压缩·解压 / base64 并行 ----------
 * Worker 源码内嵌 Blob 创建（不依赖打包器 worker 支持）；首次使用先
 * ping 验证，创建失败/被拦截/超时就整池退回主线程同逻辑，功能不变。 */
const WORKER_SOURCE = `
const CRC_TABLES = (() => {
  const tables = [];
  const base = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    base[n] = c >>> 0;
  }
  tables.push(base);
  for (let t = 1; t < 8; t++) {
    const prev = tables[t - 1];
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) table[n] = (prev[n] >>> 8) ^ base[prev[n] & 0xff];
    tables.push(table);
  }
  return tables;
})();
function crc32(bytes) {
  let crc = 0xffffffff;
  const len = bytes.length;
  let i = 0;
  const t = CRC_TABLES;
  for (; i + 8 <= len; i += 8) {
    const lo = (crc ^ (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24))) >>> 0;
    crc = t[7][lo & 0xff] ^ t[6][(lo >>> 8) & 0xff] ^ t[5][(lo >>> 16) & 0xff] ^ t[4][(lo >>> 24) & 0xff]
      ^ t[3][bytes[i + 4]] ^ t[2][bytes[i + 5]] ^ t[1][bytes[i + 6]] ^ t[0][bytes[i + 7]];
  }
  for (; i < len; i++) crc = t[0][(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
async function transform(buffer, stream) {
  const out = new Response(new Blob([buffer]).stream().pipeThrough(stream));
  return out.arrayBuffer();
}
self.onmessage = async (e) => {
  const { id, type, buffer, compress } = e.data;
  try {
    if (type === "ping") {
      self.postMessage({ id, ok: true });
    } else if (type === "entry") {
      const bytes = new Uint8Array(buffer);
      const crc = crc32(bytes);
      let method = 0;
      let data = buffer;
      if (compress && typeof CompressionStream !== "undefined" && bytes.length > 512) {
        try {
          const deflated = await transform(buffer, new CompressionStream("deflate-raw"));
          if (deflated.byteLength < buffer.byteLength) { method = 8; data = deflated; }
        } catch { /* 轻压缩失败就 STORE 直存，数据不丢 */ }
      }
      self.postMessage({ id, ok: true, crc, method, buffer: data }, [data]);
    } else if (type === "inflate") {
      const data = await transform(buffer, new DecompressionStream("deflate-raw"));
      self.postMessage({ id, ok: true, buffer: data }, [data]);
    } else if (type === "base64") {
      const bytes = new Uint8Array(buffer);
      let binary = "";
      const CHUNK = 0x8000;
      for (let i = 0; i < bytes.length; i += CHUNK) {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
      }
      self.postMessage({ id, ok: true, text: btoa(binary) });
    } else {
      self.postMessage({ id, ok: false, error: "unknown task " + type });
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
`;

type WorkerReply = { id: number; ok: boolean; crc?: number; method?: number; buffer?: ArrayBuffer; text?: string; error?: string };
interface PendingTask {
  message: Record<string, unknown>;
  transfer: ArrayBuffer[];
  resolve: (r: WorkerReply) => void;
  reject: (e: unknown) => void;
  fallback: () => Promise<WorkerReply>;
}
interface PoolWorker { worker: Worker; busy: boolean; task: PendingTask | null }

let poolInit: Promise<boolean> | null = null;
let poolWorkers: PoolWorker[] = [];
let poolQueue: PendingTask[] = [];
let poolUnavailable = false;
let nextTaskId = 1;

function pumpPool(): void {
  for (const pw of poolWorkers) {
    if (pw.busy) continue;
    const task = poolQueue.shift();
    if (!task) return;
    pw.busy = true;
    pw.task = task;
    try {
      pw.worker.postMessage(task.message, task.transfer);
    } catch (e) {
      pw.busy = false;
      pw.task = null;
      void task.fallback().then(task.resolve, task.reject);
    }
  }
}

function disablePool(): void {
  poolUnavailable = true;
  const queued = poolQueue;
  poolQueue = [];
  for (const pw of poolWorkers) {
    try { pw.worker.terminate(); } catch { /* 已终止 */ }
    if (pw.task) {
      const task = pw.task;
      pw.task = null;
      void task.fallback().then(task.resolve, task.reject);
    }
  }
  poolWorkers = [];
  for (const task of queued) void task.fallback().then(task.resolve, task.reject);
}

async function initPool(): Promise<boolean> {
  if (poolUnavailable) return false;
  if (!poolInit) {
    poolInit = (async () => {
      try {
        if (typeof Worker === "undefined") throw new Error("no Worker");
        const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: "text/javascript" }));
        const created: PoolWorker[] = [];
        for (let i = 0; i < WORKER_COUNT; i++) {
          const worker = new Worker(url);
          const pw: PoolWorker = { worker, busy: false, task: null };
          worker.onmessage = (e: MessageEvent<WorkerReply>) => {
            const task = pw.task;
            pw.busy = false;
            pw.task = null;
            if (task) {
              if (e.data.ok) task.resolve(e.data);
              else void task.fallback().then(task.resolve, task.reject);
            }
            pumpPool();
          };
          worker.onerror = () => disablePool();
          created.push(pw);
        }
        poolWorkers = created;
        // 先 ping 验证整池可用（被 CSP 拦截时 error/超时），验证前不转移任何数据。
        const first = created[0];
        if (!first) throw new Error("no worker created");
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("worker ping timeout")), 3000);
          const task: PendingTask = {
            message: { id: nextTaskId++, type: "ping" },
            transfer: [],
            resolve: () => { clearTimeout(timer); resolve(); },
            reject: (e) => { clearTimeout(timer); reject(e instanceof Error ? e : new Error(String(e))); },
            fallback: async () => { throw new Error("worker unavailable"); },
          };
          poolQueue.push(task);
          pumpPool();
        });
        return true;
      } catch {
        disablePool();
        return false;
      }
    })();
  }
  return poolInit;
}

/** 把一个 CPU 任务派给 Worker 池；池不可用时走主线程 fallback（同逻辑）。 */
async function runCpuTask(
  message: Record<string, unknown>,
  transfer: ArrayBuffer[],
  fallback: () => Promise<WorkerReply>,
): Promise<WorkerReply> {
  if (!(await initPool()) || poolUnavailable) return fallback();
  return new Promise<WorkerReply>((resolve, reject) => {
    poolQueue.push({ message: { ...message, id: nextTaskId++ }, transfer, resolve, reject, fallback });
    pumpPool();
  });
}

/* ---------- CRC32（slicing-by-8，一次处理 8 字节） ---------- */
const CRC_TABLES = (() => {
  const tables: Uint32Array[] = [];
  const base = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    base[n] = c >>> 0;
  }
  tables.push(base);
  for (let t = 1; t < 8; t++) {
    const prev = tables[t - 1] as Uint32Array;
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) table[n] = ((prev[n] as number) >>> 8) ^ (base[(prev[n] as number) & 0xff] as number);
    tables.push(table);
  }
  return tables;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  const len = bytes.length;
  let i = 0;
  const t = CRC_TABLES;
  for (; i + 8 <= len; i += 8) {
    const lo = (crc ^ ((bytes[i] as number) | ((bytes[i + 1] as number) << 8) | ((bytes[i + 2] as number) << 16) | ((bytes[i + 3] as number) << 24))) >>> 0;
    crc = ((t[7] as Uint32Array)[lo & 0xff] as number)
      ^ ((t[6] as Uint32Array)[(lo >>> 8) & 0xff] as number)
      ^ ((t[5] as Uint32Array)[(lo >>> 16) & 0xff] as number)
      ^ ((t[4] as Uint32Array)[(lo >>> 24) & 0xff] as number)
      ^ ((t[3] as Uint32Array)[bytes[i + 4] as number] as number)
      ^ ((t[2] as Uint32Array)[bytes[i + 5] as number] as number)
      ^ ((t[1] as Uint32Array)[bytes[i + 6] as number] as number)
      ^ ((t[0] as Uint32Array)[bytes[i + 7] as number] as number);
  }
  for (; i < len; i++) {
    crc = ((t[0] as Uint32Array)[(crc ^ (bytes[i] as number)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/* ---------- zip 组装：条目已在 Worker 池算好 CRC/轻压缩，这里只拼头 ---------- */
interface ProcessedEntry {
  name: string;
  method: number; // 0=STORE 直存（已压缩的照片） 8=deflate 轻压缩（文本 JSON）
  crc: number;
  data: Uint8Array; // 入包字节（STORE=本体，deflate=压缩后）
  originalSize: number;
}

/** 处理一个条目：CRC +（文本才）deflate 轻压缩，派 Worker 池并行；
 *  照片本体 STORE 直存不强压。bytes 的 buffer 会被转移给 Worker。 */
async function processEntry(name: string, bytes: Uint8Array, compress: boolean): Promise<ProcessedEntry> {
  const standalone = bytes.byteOffset === 0 && bytes.buffer.byteLength === bytes.byteLength
    ? bytes
    : bytes.slice();
  const originalSize = standalone.byteLength;
  const reply = await runCpuTask(
    { type: "entry", buffer: standalone.buffer, compress },
    [standalone.buffer as ArrayBuffer],
    async () => {
      // 主线程同逻辑：CRC 必算，文本轻压缩失败/不划算就 STORE。
      const crc = crc32(standalone);
      if (compress && typeof CompressionStream !== "undefined" && originalSize > 512) {
        try {
          const stream = new Blob([standalone as BlobPart]).stream()
            .pipeThrough(new CompressionStream("deflate-raw"));
          const deflated = await new Response(stream).arrayBuffer();
          if (deflated.byteLength < originalSize) {
            return { id: 0, ok: true, crc, method: 8, buffer: deflated };
          }
        } catch { /* STORE 直存 */ }
      }
      return { id: 0, ok: true, crc, method: 0, buffer: standalone.buffer as ArrayBuffer };
    },
  );
  return {
    name,
    method: reply.method ?? 0,
    crc: reply.crc ?? 0,
    data: new Uint8Array(reply.buffer as ArrayBuffer),
    originalSize,
  };
}

function assembleZip(entries: ProcessedEntry[]): Blob {
  const encoder = new TextEncoder();
  const parts: BlobPart[] = [];
  const central: { nameBytes: Uint8Array; method: number; crc: number; compSize: number; size: number; offset: number }[] = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 0x0800, true); // UTF-8 filenames
    header.setUint16(8, entry.method, true);
    header.setUint32(14, entry.crc, true);
    header.setUint32(18, entry.data.length, true);
    header.setUint32(22, entry.originalSize, true);
    header.setUint16(26, nameBytes.length, true);
    parts.push(header.buffer, nameBytes, entry.data as BlobPart);
    central.push({
      nameBytes, method: entry.method, crc: entry.crc,
      compSize: entry.data.length, size: entry.originalSize, offset,
    });
    offset += 30 + nameBytes.length + entry.data.length;
  }
  const centralStart = offset;
  for (const c of central) {
    const header = new DataView(new ArrayBuffer(46));
    header.setUint32(0, 0x02014b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(6, 20, true);
    header.setUint16(8, 0x0800, true);
    header.setUint16(10, c.method, true);
    header.setUint32(16, c.crc, true);
    header.setUint32(20, c.compSize, true);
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

/** 流水线打包：网络抓取（FETCH_LIMIT 路）与 Worker 入包（WORKER_COUNT 线程）
 *  重叠推进——抓到一张立刻派给 Worker 算 CRC/轻压缩，不等全部抓完。
 *  进度按真实处理完成的照片条目数报。 */
interface PackJob {
  name: string;
  compress: boolean;
  isPhoto: boolean;
  load: () => Promise<Uint8Array>;
}

async function packJobs(jobs: PackJob[], onProgress?: Progress): Promise<Blob> {
  const report = throttledProgress(onProgress);
  const photoTotal = jobs.filter((j) => j.isPhoto).length;
  let photoDone = 0;
  let fetchSlots = FETCH_LIMIT;
  const fetchWaiters: (() => void)[] = [];
  const acquireFetch = async () => {
    if (fetchSlots > 0) { fetchSlots -= 1; return; }
    await new Promise<void>((resolve) => fetchWaiters.push(resolve));
  };
  const releaseFetch = () => {
    const next = fetchWaiters.shift();
    if (next) next();
    else fetchSlots += 1;
  };
  const processed = await Promise.all(jobs.map(async (job) => {
    await acquireFetch();
    let bytes: Uint8Array;
    try {
      bytes = await job.load();
    } finally {
      releaseFetch();
    }
    const entry = await processEntry(job.name, bytes, job.compress);
    if (job.isPhoto) {
      photoDone += 1;
      report(photoDone, photoTotal, job.name);
    }
    return entry;
  }));
  return assembleZip(processed);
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
  const raw: { name: string; method: number; comp: Uint8Array }[] = [];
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
    raw.push({ name, method, comp: buf.subarray(dataStart, dataStart + compSize) });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  // 解压派 Worker 池多线程并行（文本 deflate 条目），STORE 条目直接切出。
  const blobs = await Promise.all(raw.map(async (entry) => {
    if (entry.method === 0) return new Blob([entry.comp.slice() as BlobPart]);
    if (entry.method === 8 && typeof DecompressionStream !== "undefined") {
      const copy = entry.comp.slice();
      const reply = await runCpuTask(
        { type: "inflate", buffer: copy.buffer },
        [copy.buffer as ArrayBuffer],
        async () => {
          const stream = new Blob([entry.comp.slice() as BlobPart]).stream()
            .pipeThrough(new DecompressionStream("deflate-raw"));
          return { id: 0, ok: true, buffer: await new Response(stream).arrayBuffer() };
        },
      );
      return new Blob([reply.buffer as ArrayBuffer]);
    }
    throw new Error(`书包里有不支持的压缩条目：${entry.name}`);
  }));
  const out = new Map<string, Blob>();
  raw.forEach((entry, i) => out.set(entry.name, blobs[i] as Blob));
  return out;
}

async function blobToBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function extOfKey(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() ?? "";
  return /^[a-z0-9]{2,5}$/.test(ext) ? ext : "webp";
}


/** 存入一份本体：大图切块逐块传（单次大 base64 会确认超时），小图一次存。 */
async function putBody(
  blobKey: string,
  mimeType: string,
  blob: Blob,
  allowOverwrite: boolean,
): Promise<{ blobKey: string; remapped: boolean }> {
  const dataBase64 = await blobToBase64(blob);
  const CHUNK = 400_000;
  if (dataBase64.length <= CHUNK) {
    const stored = await api.putImageBody({ blobKey, mimeType, dataBase64, allowOverwrite });
    return { blobKey: stored.blobKey, remapped: stored.remapped };
  }
  const uploadId = crypto.randomUUID();
  const totalChunks = Math.ceil(dataBase64.length / CHUNK);
  let result: { blobKey: string; remapped: boolean } | null = null;
  for (let i = 0; i < totalChunks; i++) {
    const r = await api.putImageBodyChunk({
      uploadId,
      chunkIndex: i,
      totalChunks,
      blobKey,
      mimeType,
      allowOverwrite,
      dataBase64: dataBase64.slice(i * CHUNK, (i + 1) * CHUNK),
    });
    if (r.complete) result = { blobKey: r.blobKey, remapped: r.remapped };
  }
  if (!result) throw new Error(`图片本体分块存入未完成：${blobKey}`);
  return result;
}


/** 批量存入本体（通用管线）：base64 编码派 Worker 池多线程并行，
 *  按份数与总字节分组走 putImageBodiesBatch，几百张本体从几百次请求
 *  来回压成十来次；超大单份仍走分块 putBody。分波处理（每波 60 份）
 *  限内存，大书也不会把全部 base64 一次堆在内存里。
 *  返回每份实际存入 key（与入参同序），key 冲突换新 key 的规则在服务端。 */
async function putBodies(
  uploads: { blobKey: string; mimeType: string; blob: Blob; label: string }[],
  allowOverwrite: boolean,
  onProgress?: Progress,
): Promise<{ blobKey: string; remapped: boolean }[]> {
  const report = throttledProgress(onProgress);
  let done = 0;
  const tick = (label: string) => { done += 1; report(done, uploads.length, label); };
  const results = new Array<{ blobKey: string; remapped: boolean }>(uploads.length);
  const WAVE = 60;
  for (let waveStart = 0; waveStart < uploads.length; waveStart += WAVE) {
    const wave = uploads.slice(waveStart, waveStart + WAVE);
    const prepared = await Promise.all(wave.map(async (up, j) => {
      const buffer = await up.blob.arrayBuffer();
      const reply = await runCpuTask(
        { type: "base64", buffer },
        [buffer],
        async () => ({ id: 0, ok: true, text: bytesToBase64(new Uint8Array(await up.blob.arrayBuffer())) }),
      );
      return { ...up, index: waveStart + j, dataBase64: reply.text ?? "" };
    }));
    const singles: typeof prepared = [];
    const groups: (typeof prepared)[] = [];
    let group: typeof prepared = [];
    let groupChars = 0;
    for (const up of prepared) {
      if (up.dataBase64.length > 1_500_000) { singles.push(up); continue; }
      // 单批载荷压小：大批 base64 会触发动作确认超时（实测 20 份/240 万字符必挂）。
      if (group.length >= 6 || (group.length && groupChars + up.dataBase64.length > 600_000)) {
        groups.push(group); group = []; groupChars = 0;
      }
      group.push(up); groupChars += up.dataBase64.length;
    }
    if (group.length) groups.push(group);
    await Promise.all([
      mapPool(groups, UPLOAD_BATCH_LIMIT, async (g) => {
        const { results: stored } = await api.putImageBodiesBatch({
          items: g.map((up) => ({
            blobKey: up.blobKey, mimeType: up.mimeType,
            dataBase64: up.dataBase64, allowOverwrite,
          })),
        });
        g.forEach((up, j) => {
          const r = stored[j] as (typeof stored)[number];
          results[up.index] = { blobKey: r.blobKey, remapped: r.remapped };
          tick(up.label);
        });
      }),
      mapPool(singles, 3, async (up) => {
        results[up.index] = await putBody(up.blobKey, up.mimeType, up.blob, allowOverwrite);
        tick(up.label);
      }),
    ]);
  }
  return results;
}

/** 地图相片绑书：缺的资产从软件默认库存入书专属位置并登记（幂等）。
 *  之后地图显示与书包导出都用书自己的图，不依赖软件自带素材。 */
export async function ensureBookMapAssets(
  bookId: number,
  onProgress?: Progress,
): Promise<{ total: number; seeded: number }> {
  const { assets } = await api.getMapAssets({ bookId });
  const have = new Set(assets.map((a) => a.assetKey));
  const missing = MAP_ASSET_DEFS.filter((d) => !have.has(d.assetKey));
  if (!missing.length) {
    setBookMapAssetUrls(assets);
    return { total: assets.length, seeded: 0 };
  }
  const report = throttledProgress(onProgress);
  let seeded = 0;
  await mapPool(missing, 6, async (def) => {
    const res = await fetch(def.url);
    if (!res.ok) throw new Error(`地图素材读取失败：${def.assetKey}`);
    const blob = await res.blob();
    const blobKey = `books/${bookId}/map-assets/${def.assetKey}.webp`;
    await putBody(blobKey, "image/webp", blob, true);
    await api.registerMapAsset({
      bookId, assetKey: def.assetKey, purpose: def.purpose,
      mapName: def.mapName, blobKey, mimeType: "image/webp",
    });
    seeded += 1;
    report(seeded, missing.length, def.assetKey);
  });
  const fresh = await api.getMapAssets({ bookId });
  setBookMapAssetUrls(fresh.assets);
  return { total: fresh.assets.length, seeded };
}

/** 一键导出整本书包 zip（格式 v2 分层）：manifest.json 在根，
 *  data/ 数据，images/ 按分类注册表分层（cover/characters/atlas/{七图鉴}/
 *  map/{地图名}/{底图,沙盒构图}/materials/{人物素材,SVG构图素材,地点图素材,其他素材}）。 */
export async function exportBookPackageZip(
  bookId: number,
  onProgress?: Progress,
): Promise<{ filename: string; blob: Blob; images: number }> {
  await ensureBookMapAssets(bookId);
  const manifest = await api.exportBookPackage({ bookId });
  const jobs: PackJob[] = [];
  const encoder = new TextEncoder();
  // 紧凑 JSON + deflate 轻压缩（文本才压，照片 STORE 直存）。
  const json = (name: string, value: unknown) => {
    const bytes = encoder.encode(JSON.stringify(value));
    jobs.push({ name, compress: true, isPhoto: false, load: async () => bytes });
  };
  json("manifest.json", manifest);
  json("data/book.json", manifest.book);
  json("data/entities.json", manifest.entities);
  json("data/maps.json", manifest.maps);
  json("data/images-manifest.json", {
    count: manifest.images.length,
    note: "资产登记对照表：assetId ↔ category ↔ materialKind/scope ↔ 分层路径 path/files ↔ hash/字节/尺寸/透明 ↔ 被谁引用 referencedBy。导入按 manifest 读，不靠猜文件夹。",
    categoryRegistry: manifest.categoryRegistry,
    images: manifest.images.map((i) => ({
      assetId: i.assetId || i.id, category: i.category, materialKind: i.materialKind,
      scope: i.scope, path: i.path, files: i.files, referencedBy: i.referencedBy,
      hash: i.hash || i.contentHash, bytes: i.bytes, width: i.width, height: i.height,
      transparent: i.transparent, purpose: i.purpose, ownerKind: i.ownerKind, ownerId: i.ownerId,
      filename: i.filename, mimeType: i.mimeType,
      blobKey: i.blobKey, thumbKey: i.thumbKey, mediumKey: i.mediumKey,
    })),
  });

  const fetches: { name: string; url: string }[] = [];
  for (const img of manifest.images) {
    if (img.originalUrl && img.files.original) fetches.push({ name: img.files.original, url: img.originalUrl });
    if (img.thumbUrl && img.files.thumb) fetches.push({ name: img.files.thumb, url: img.thumbUrl });
    if (img.mediumUrl && img.files.medium) fetches.push({ name: img.files.medium, url: img.mediumUrl });
  }
  const maps = manifest.maps as {
    snapshotImages?: { filename: string; url: string | null; mapName?: string }[];
    compositionImages?: { filename: string; url: string | null; sandboxName?: string }[];
  };
  for (const snap of maps.snapshotImages ?? []) {
    if (snap.url) fetches.push({ name: `images/map/${snap.mapName || "主世界"}/沙盒构图/${snap.filename}`, url: snap.url });
  }
  for (const comp of maps.compositionImages ?? []) {
    if (comp.url) fetches.push({ name: `images/map/${comp.sandboxName || "沙盒"}/沙盒构图/${comp.filename}`, url: comp.url });
  }
  // 流水线：网络抓取与 Worker 入包重叠推进，照片 STORE 直存不强压。
  for (const f of fetches) {
    jobs.push({
      name: f.name, compress: false, isPhoto: true,
      load: async () => {
        const res = await fetch(f.url);
        if (!res.ok) throw new Error(`图片本体读取失败（${res.status}）：${f.name}`);
        return new Uint8Array(await res.arrayBuffer());
      },
    });
  }
  const blob = await packJobs(jobs, onProgress);
  return { filename: `${manifest.title}-整本书包-${new Date().toISOString().slice(0, 10)}.zip`, blob, images: manifest.images.length };
}

/** 读书包 manifest 并判重（导入前先问清：相同/不同/同名/全新）。 */
export async function checkBookPackageFile(file: File) {
  const files = await readZip(file);
  const manifestBlob = files.get("manifest.json");
  if (!manifestBlob) throw new Error("书包里没有 manifest.json，不是整本书包");
  const manifest = JSON.parse(await manifestBlob.text()) as PackageManifest;
  const check = await api.checkBookPackageImport({
    manifest: manifest as unknown as Record<string, unknown>,
  });
  return { manifest, check };
}

/** 导入整本书包 zip（v2 分层与 v1 平铺都认）：先整包预检缺文件（缺就整包不落库），
 *  本体逐张存入（key 冲突自动换新 key，绝不覆盖原书），再按 mode 导入数据。 */
export async function importBookPackageZip(
  file: File,
  onProgress?: Progress,
  mode: "new" | "copy" | "overwrite" = "new",
): Promise<{ bookId: number; title: string; images: number; imagesPresent: number; missing: number; alreadyImported: boolean; sharedBlobKeys: number; notes: string[]; backupTitle: string; maps: number; mapFeatures: number; chapterPoints: number }> {
  const files = await readZip(file);
  const manifestBlob = files.get("manifest.json");
  if (!manifestBlob) throw new Error("书包里没有 manifest.json，不是整本书包");
  const manifest = JSON.parse(await manifestBlob.text()) as PackageManifest;
  const uploads: { blobKey: string; mimeType: string; blob: Blob; label: string }[] = [];
  const missingFiles: string[] = [];
  for (const img of manifest.images) {
    // v2 按 manifest 的 files 路径读；v1 平铺按旧规则读。
    const original = (img.files?.original ? files.get(img.files.original) : undefined)
      ?? files.get(`images/${img.filename}`);
    if (original) uploads.push({ blobKey: img.blobKey, mimeType: img.mimeType || "image/webp", blob: original, label: img.path || img.filename });
    else missingFiles.push(img.files?.original || `images/${img.filename}`);
    const thumb = (img.files?.thumb ? files.get(img.files.thumb) : undefined)
      ?? (img.thumbKey ? files.get(`images/thumb/${img.id}.thumb.${extOfKey(img.thumbKey)}`) : undefined);
    if (thumb && img.thumbKey) uploads.push({ blobKey: img.thumbKey, mimeType: "image/webp", blob: thumb, label: `${img.id} thumb` });
    const medium = (img.files?.medium ? files.get(img.files.medium) : undefined)
      ?? (img.mediumKey ? files.get(`images/medium/${img.id}.medium.${extOfKey(img.mediumKey)}`) : undefined);
    if (medium && img.mediumKey) uploads.push({ blobKey: img.mediumKey, mimeType: "image/webp", blob: medium, label: `${img.id} medium` });
  }
  const maps = manifest.maps as {
    snapshotImages?: { filename: string; blobKey: string; mimeType?: string; mapName?: string }[];
    compositionImages?: { filename: string; blobKey: string; mimeType?: string; sandboxName?: string }[];
  };
  const snapBlobOf = (snap: { filename: string; mapName?: string }) =>
    files.get(`images/map/${snap.mapName || "主世界"}/沙盒构图/${snap.filename}`)
    ?? files.get(`images/snapshots/${snap.filename}`);
  const compBlobOf = (comp: { filename: string; sandboxName?: string }) =>
    files.get(`images/map/${comp.sandboxName || "沙盒"}/沙盒构图/${comp.filename}`)
    ?? files.get(`images/sandbox-composition/${comp.filename}`);
  for (const snap of maps.snapshotImages ?? []) {
    const blob = snapBlobOf(snap);
    if (blob) uploads.push({ blobKey: snap.blobKey, mimeType: snap.mimeType || "image/jpeg", blob, label: snap.filename });
  }
  for (const comp of maps.compositionImages ?? []) {
    const blob = compBlobOf(comp);
    if (blob) uploads.push({ blobKey: comp.blobKey, mimeType: comp.mimeType || "image/jpeg", blob, label: comp.filename });
  }
  if (missingFiles.length) {
    throw new Error(`书包缺 ${missingFiles.length} 个图片文件，整包未导入：${missingFiles.slice(0, 5).join("、")}${missingFiles.length > 5 ? "…" : ""}`);
  }
  const imageKeyMap: Record<string, string> = {};
  // 本体批量存入：一次请求一批，请求来回从几百次压到十来次。
  const storedAll = await putBodies(uploads, false, onProgress);
  uploads.forEach((up, i) => {
    const stored = storedAll[i] as (typeof storedAll)[number];
    if (stored.blobKey !== up.blobKey) imageKeyMap[up.blobKey] = stored.blobKey;
  });
  // 导入请求瘦身：URL/模糊占位/注册表快照不进服务端（本体已逐张存入），避免大请求被拦。
  const slimManifest = {
    ...manifest,
    categoryRegistry: undefined,
    materialLibrary: undefined,
    images: manifest.images.map((i) => ({
      ...i, originalUrl: undefined, thumbUrl: undefined, mediumUrl: undefined, blurData: "",
    })),
    maps: {
      ...(manifest.maps as Record<string, unknown>),
      snapshotImages: ((manifest.maps as { snapshotImages?: Record<string, unknown>[] }).snapshotImages ?? [])
        .map((x) => ({ ...x, url: undefined })),
      compositionImages: ((manifest.maps as { compositionImages?: Record<string, unknown>[] }).compositionImages ?? [])
        .map((x) => ({ ...x, url: undefined })),
    },
  };
  const manifestText = JSON.stringify(slimManifest);
  let manifestArg: Record<string, unknown> | undefined =
    slimManifest as unknown as Record<string, unknown>;
  let manifestUploadId: string | undefined;
  if (manifestText.length > 250000) {
    const uploadId = `manifest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    manifestUploadId = uploadId;
    const size = 300000;
    const total = Math.ceil(manifestText.length / size);
    await mapPool(Array.from({ length: total }, (_, i) => i), 4, async (i) => {
      await api.putManifestChunk({
        uploadId, chunkIndex: i, totalChunks: total,
        data: manifestText.slice(i * size, (i + 1) * size),
      });
    });
    manifestArg = undefined;
  }
  const result = await api.importBookPackage({
    manifest: manifestArg,
    manifestUploadId,
    imageKeyMap,
    forceCopy: mode === "copy",
    mode,
  });
  const targetUploads = [
    ...result.snapshotTargets.flatMap((target) => {
      const snap = (maps.snapshotImages ?? []).find((x) => x.filename === target.filename);
      const blob = snap ? snapBlobOf(snap) : undefined;
      return blob ? [{ blobKey: target.toKey, mimeType: "image/jpeg", blob, label: target.filename }] : [];
    }),
    ...result.compositionTargets.flatMap((target) => {
      const comp = (maps.compositionImages ?? []).find((x) => x.filename === target.filename);
      const blob = comp ? compBlobOf(comp) : undefined;
      return blob ? [{ blobKey: target.toKey, mimeType: "image/jpeg", blob, label: target.filename }] : [];
    }),
  ];
  if (targetUploads.length) await putBodies(targetUploads, true);
  return {
    bookId: result.bookId,
    title: result.title,
    images: result.images,
    imagesPresent: result.imagesPresent,
    missing: result.missingImages.length,
    alreadyImported: result.alreadyImported,
    sharedBlobKeys: result.sharedBlobKeys,
    notes: result.notes,
    backupTitle: result.backupTitle,
    maps: result.maps,
    mapFeatures: result.mapFeatures,
    chapterPoints: result.chapterPoints,
  };
}

type BodyCopyPlan = ApiResponse<typeof api, "duplicateBook">["bodyCopyPlan"];
type SnapshotTargets = ApiResponse<typeof api, "duplicateBook">["snapshotTargets"];
type CompositionTargets = ApiResponse<typeof api, "duplicateBook">["compositionTargets"];

/** 按计划把图片本体逐张复制到新书专属 key 并换绑登记。
 *  抗中断：单张超时重试一次、失败跳过继续、分批换绑落盘，
 *  已复制到目标 key 的跳过；中断后重跑只补剩下的。 */
async function executeBodyCopyPlan(
  bookId: number,
  plan: BodyCopyPlan,
  snapshotTargets: SnapshotTargets,
  onProgress?: Progress,
  compositionTargets: CompositionTargets = [],
): Promise<{ copied: number; rebound: number; snapshots: number }> {
  const total = plan.length + snapshotTargets.length + compositionTargets.length;
  let done = 0;
  let copied = 0;
  let rebound = 0;
  const failures: string[] = [];
  let firstFailureReason = "";
  const bindings = new Map<string, { imageId: string; blobKey?: string; thumbKey?: string; mediumKey?: string }>();
  let flushing: Promise<void> | null = null;
  const flushBindings = async (force = false) => {
    if (flushing) return flushing;
    if (!force && bindings.size < 40) return;
    const batch = [...bindings.values()];
    if (!batch.length) return;
    bindings.clear();
    flushing = (async () => {
      for (let i = 0; i < batch.length; i += 100) {
        const r = await api.rebindImageBodies({ bookId, bindings: batch.slice(i, i + 100) });
        rebound += r.rebound;
        failures.push(...r.missing);
      }
    })().finally(() => { flushing = null; });
    return flushing;
  };
  const copyOne = async (entry: BodyCopyPlan[number]) => {
    if (!entry.alreadyCopied) {
      if (!entry.fromUrl) throw new Error(`图片本体取不到：${entry.fromKey}`);
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(entry.fromUrl, { signal: AbortSignal.timeout(30_000) });
          if (!res.ok) throw new Error(`图片本体读取失败（${res.status}）：${entry.fromKey}`);
          const blob = await res.blob();
          await putBody(entry.toKey, entry.mimeType, blob, true);
          lastError = null;
          break;
        } catch (e) {
          lastError = e;
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
        }
      }
      if (lastError) throw lastError;
    }
    copied += 1;
    const binding = bindings.get(entry.imageId) ?? { imageId: entry.imageId };
    if (entry.tier === "original") binding.blobKey = entry.toKey;
    else if (entry.tier === "thumb") binding.thumbKey = entry.toKey;
    else binding.mediumKey = entry.toKey;
    bindings.set(entry.imageId, binding);
    done += 1;
    onProgress?.(done, total, entry.toKey);
    await flushBindings();
  };
  const queue = [...plan];
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (;;) {
      const entry = queue.shift();
      if (!entry) return;
      try {
        await copyOne(entry);
      } catch (e) {
        if (!firstFailureReason) firstFailureReason = e instanceof Error ? e.message : String(e);
        failures.push(entry.imageId);
        done += 1;
        onProgress?.(done, total, entry.toKey);
      }
    }
  });
  await Promise.all(workers);
  let snapshots = 0;
  for (const target of snapshotTargets) {
    done += 1;
    onProgress?.(done, total, target.toKey);
    if (!target.fromUrl) continue;
    try {
      const res = await fetch(target.fromUrl, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      await putBody(target.toKey, "image/jpeg", await res.blob(), true);
      snapshots += 1;
    } catch {
      /* 快照本体失败不阻断，沙盒里可刷新构图重新保存 */
    }
  }
  for (const target of compositionTargets) {
    done += 1;
    onProgress?.(done, total, target.toKey);
    if (!target.fromUrl) continue;
    try {
      const res = await fetch(target.fromUrl, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      await putBody(target.toKey, "image/jpeg", await res.blob(), true);
      snapshots += 1;
    } catch {
      /* 构图图本体失败不阻断，沙盒里点「刷新构图」可重新保存 */
    }
  }
  await flushBindings(true);
  if (failures.length) {
    throw new Error(`有 ${new Set(failures).size} 张图本体没复制成功（首个失败：${firstFailureReason || "换绑核对未通过"}），已复制的部分已换绑保留，再点一次补齐即可续上`);
  }
  return { copied, rebound, snapshots };
}

/** 复制一本书 = 导出整书包 → 直接转导入（mode=copy），与「导出再导入」同一条管线，
 *  不落下载文件；照片本体逐张存到副本专属位置、编号重映射、地图/沙盒整套。 */
export async function duplicateBookWithBodies(
  bookId: number,
  onProgress?: Progress,
): Promise<{ id: number; images: number; maps: number; mapFeatures: number; chapterPoints: number; copiedBodies: number; snapshots: number }> {
  const exported = await exportBookPackageZip(bookId, (done, total, label) =>
    onProgress?.(done, total * 2, `导出书包 ${label}`));
  const file = new File([exported.blob], exported.filename, { type: "application/zip" });
  const imported = await importBookPackageZip(file, (done, total, label) =>
    onProgress?.(total + done, total * 2, `导入副本 ${label}`), "copy");
  if (imported.missing > 0) {
    throw new Error(`副本已建但缺 ${imported.missing} 张照片本体，可在副本菜单补齐`);
  }
  return {
    id: imported.bookId,
    images: imported.images,
    maps: imported.maps,
    mapFeatures: imported.mapFeatures,
    chapterPoints: imported.chapterPoints,
    copiedBodies: imported.imagesPresent,
    snapshots: 0,
  };
}

/** 补齐一本书仍与别的书共享的本体（纯 action 复制/导入后用）。 */
export async function completeBookBodyCopy(
  bookId: number,
  onProgress?: Progress,
): Promise<{ sharedImages: number; copiedBodies: number; rebound: number }> {
  const { sharedImages, plan } = await api.planBookBodyCopy({ bookId });
  if (!plan.length) return { sharedImages, copiedBodies: 0, rebound: 0 };
  const r = await executeBodyCopyPlan(bookId, plan, [], onProgress);
  return { sharedImages, copiedBodies: r.copied, rebound: r.rebound };
}
