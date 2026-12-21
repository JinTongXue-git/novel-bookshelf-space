// 数据包动作：软件与数据分离的核心。
// 书架软件本身不承载任何一本书的数据；每本书是一个可导出、可导入的数据包
// （manifest + book + entities + maps + images），书架层数据（灵感池、通用
// 写作提示词）单独成包，不混进书包。
//
// 身份规则：每条记录带稳定 uuid，导出/导入时 uuid 原样保留；数字 id 只在本
// 空间内有效，导入时重新分配并做旧→新映射，人物关系（fromId/toId）、章节
// 批注/版本（chapterId）、人物图（characterId）、大纲父级（parentId）、地点
// 引用（locationId）、地图引用（mapId）以及地图内的地点连线/位置/三态引用
// 全部按映射改写。图片以 imageKey 引用，包内带三级映射（thumb/medium/
// original）与 blur 占位，图片本体以 base64 随包；取不到本体的 key 明确列入
// manifest.imagesMissing，绝不假装完整。服务端 getUrl 返回相对路径、无法
// 直接 fetch 本体时，客户端凭 getImageUrls 在浏览器里取本体注入包内。
import { defineAction, z, type Ctx } from "@hatch/space-sdk";
import { asc, eq, inArray, isNull } from "drizzle-orm";
import * as schema from "./schema";

export const PACKAGE_SCHEMA_VERSION = 1;

/** entity.data 里指向其他 entity / map 数字 id 的引用字段。 */
const ENTITY_REF_FIELDS = ["fromId", "toId", "characterId", "parentId", "locationId", "chapterId"];
const MAP_REF_FIELDS = ["mapId"];

type Json = Record<string, unknown>;

function parseData(raw: string): Json {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
  } catch {
    return {};
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** 取一个 blob 的本体字节；取不到返回 null（调用方记入缺失清单）。 */
async function fetchBlobBytes(
  ctx: Ctx,
  key: string,
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  try {
    const head = await ctx.blobs.head(key);
    if (!head) return null;
    const url = await ctx.blobs.getUrl(key);
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength === 0) return null;
    return { bytes: new Uint8Array(buf), contentType: head.contentType || "application/octet-stream" };
  } catch {
    return null;
  }
}

interface ImageEntry {
  key: string;
  contentType: string | null;
  variant: {
    thumbKey: string;
    mediumKey: string;
    width: number;
    height: number;
    originalBytes: number;
    thumbBytes: number;
    mediumBytes: number;
    blurData: string;
  } | null;
  dataBase64: string | null;
  thumbDataBase64: string | null;
  mediumDataBase64: string | null;
}

/**
 * 组装图片清单：每个被引用的 imageKey 一条，带三级映射与 blur；
 * includeData 时附本体 base64（原图 + thumb + medium），取不到的进 missing。
 */
async function collectImages(
  ctx: Ctx,
  keys: (string | null | undefined)[],
  includeData: boolean,
): Promise<{ images: ImageEntry[]; missing: string[] }> {
  const db = ctx.db<typeof schema>();
  const unique = [...new Set(keys.filter((k): k is string => !!k))];
  const variantRows = unique.length
    ? await db.select().from(schema.imageVariants).where(inArray(schema.imageVariants.originalKey, unique))
    : [];
  const variantByKey = new Map(variantRows.map((v) => [v.originalKey, v]));
  const images: ImageEntry[] = [];
  const missing: string[] = [];
  for (const key of unique) {
    const v = variantByKey.get(key);
    const entry: ImageEntry = {
      key,
      contentType: null,
      variant: v
        ? {
            thumbKey: v.thumbKey,
            mediumKey: v.mediumKey,
            width: v.width,
            height: v.height,
            originalBytes: v.originalBytes,
            thumbBytes: v.thumbBytes,
            mediumBytes: v.mediumBytes,
            blurData: v.blurData,
          }
        : null,
      dataBase64: null,
      thumbDataBase64: null,
      mediumDataBase64: null,
    };
    if (includeData) {
      const main = await fetchBlobBytes(ctx, key);
      if (main) {
        entry.dataBase64 = bytesToBase64(main.bytes);
        entry.contentType = main.contentType;
      } else {
        missing.push(key);
      }
      if (v) {
        const thumb = await fetchBlobBytes(ctx, v.thumbKey);
        if (thumb) entry.thumbDataBase64 = bytesToBase64(thumb.bytes);
        else missing.push(v.thumbKey);
        const medium = await fetchBlobBytes(ctx, v.mediumKey);
        if (medium) entry.mediumDataBase64 = bytesToBase64(medium.bytes);
        else missing.push(v.mediumKey);
      }
    } else {
      missing.push(key);
      if (v) missing.push(v.thumbKey, v.mediumKey);
    }
    images.push(entry);
  }
  return { images, missing };
}

/** 把包内图片本体写回 blobs 并恢复三级映射；返回恢复数与缺失 key。 */
async function restoreImages(
  ctx: Ctx,
  images: ImageEntry[],
): Promise<{ restored: number; missing: string[] }> {
  const db = ctx.db<typeof schema>();
  let restored = 0;
  const missing: string[] = [];
  for (const img of images) {
    if (img.dataBase64) {
      await ctx.blobs.put(img.key, base64ToBytes(img.dataBase64), {
        contentType: img.contentType ?? "application/octet-stream",
      });
      restored++;
    } else {
      // 本空间若已有同 key 本体（同空间往返）仍可显示，不算缺失。
      const head = await ctx.blobs.head(img.key).catch(() => null);
      if (head) restored++;
      else missing.push(img.key);
    }
    if (img.variant) {
      if (img.thumbDataBase64) {
        await ctx.blobs.put(img.variant.thumbKey, base64ToBytes(img.thumbDataBase64), {
          contentType: "image/webp",
        });
      }
      if (img.mediumDataBase64) {
        await ctx.blobs.put(img.variant.mediumKey, base64ToBytes(img.mediumDataBase64), {
          contentType: "image/webp",
        });
      }
      const existing = await db
        .select()
        .from(schema.imageVariants)
        .where(eq(schema.imageVariants.originalKey, img.key))
        .limit(1);
      const values = {
        originalKey: img.key,
        thumbKey: img.variant.thumbKey,
        mediumKey: img.variant.mediumKey,
        width: img.variant.width,
        height: img.variant.height,
        originalBytes: img.variant.originalBytes,
        thumbBytes: img.variant.thumbBytes,
        mediumBytes: img.variant.mediumBytes,
        blurData: img.variant.blurData,
      };
      if (existing[0]) {
        await db.update(schema.imageVariants).set(values).where(eq(schema.imageVariants.originalKey, img.key));
      } else {
        await db.insert(schema.imageVariants).values(values);
      }
    }
  }
  return { restored, missing };
}

function countByKind(rows: { kind: string }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const r of rows) out[r.kind] = (out[r.kind] ?? 0) + 1;
  return out;
}

const countsSchema = z.record(z.string(), z.number());

export const packageActions = {
  exportBookPackage: defineAction({
    description:
      "导出一本书的完整数据包 JSON（manifest 含 schemaVersion/bookUuid/导出时间/各类数量/图片缺失清单，book、entities 全部模块记录、maps 地图与地点/章节位置/连线/三态/快照、images 清单与 base64 本体）。includeImageData=false 时只导清单，缺失本体在 manifest 里明示。参数：bookId、includeImageData。",
    request: z.object({
      bookId: z.number().int().positive(),
      includeImageData: z.boolean().default(true),
    }),
    response: z.object({ package: z.record(z.string(), z.unknown()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId)).limit(1);
      if (!book) throw new Error("这本书不存在");
      const entities = await db
        .select()
        .from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.id));
      const maps = await db
        .select()
        .from(schema.maps)
        .where(eq(schema.maps.bookId, args.bookId))
        .orderBy(asc(schema.maps.id));
      const mapIds = maps.map((m) => m.id);
      const byMap = async <T extends { mapId: number }>(rows: T[]) =>
        new Map(mapIds.map((id) => [id, rows.filter((r) => r.mapId === id)]));
      const features = mapIds.length
        ? await db.select().from(schema.mapFeatures).where(inArray(schema.mapFeatures.mapId, mapIds)).orderBy(asc(schema.mapFeatures.id))
        : [];
      const mapChapters = mapIds.length
        ? await db.select().from(schema.mapChapters).where(inArray(schema.mapChapters.mapId, mapIds)).orderBy(asc(schema.mapChapters.id))
        : [];
      const points = mapIds.length
        ? await db.select().from(schema.chapterPoints).where(inArray(schema.chapterPoints.mapId, mapIds)).orderBy(asc(schema.chapterPoints.id))
        : [];
      const links = mapIds.length
        ? await db.select().from(schema.chapterLinks).where(inArray(schema.chapterLinks.mapId, mapIds)).orderBy(asc(schema.chapterLinks.id))
        : [];
      const stateChanges = mapIds.length
        ? await db.select().from(schema.featureStateChanges).where(inArray(schema.featureStateChanges.mapId, mapIds)).orderBy(asc(schema.featureStateChanges.id))
        : [];
      const snapshots = mapIds.length
        ? await db.select().from(schema.mapSnapshot).where(inArray(schema.mapSnapshot.mapId, mapIds))
        : [];
      const materialUsage = await db
        .select()
        .from(schema.mapMaterialUsage)
        .where(eq(schema.mapMaterialUsage.bookId, args.bookId))
        .orderBy(asc(schema.mapMaterialUsage.id));
      const mapBackups = await db
        .select()
        .from(schema.mapBackups)
        .where(eq(schema.mapBackups.bookId, args.bookId))
        .orderBy(asc(schema.mapBackups.id));

      const featuresByMap = await byMap(features);
      const chaptersByMap = await byMap(mapChapters);
      const pointsByMap = await byMap(points);
      const linksByMap = await byMap(links);
      const changesByMap = await byMap(stateChanges);
      const snapshotByMap = new Map(snapshots.map((s) => [s.mapId, s]));

      // 快照格：world 图九格、其余单张；逐格探本体，存在的才进包。
      const snapshotCells: { mapOldId: number; index: number; key: string; dataBase64: string | null }[] = [];
      const snapshotMissing: string[] = [];
      for (const m of maps) {
        if (!snapshotByMap.has(m.id)) continue;
        const cellCount = m.kind === "world" ? 9 : 1;
        for (let i = 0; i < cellCount; i++) {
          const key = `snapshot-${m.id}-cell-${i}`;
          if (!args.includeImageData) {
            snapshotCells.push({ mapOldId: m.id, index: i, key, dataBase64: null });
            snapshotMissing.push(key);
            continue;
          }
          const blob = await fetchBlobBytes(ctx, key);
          if (blob) {
            snapshotCells.push({ mapOldId: m.id, index: i, key, dataBase64: bytesToBase64(blob.bytes) });
          } else {
            snapshotMissing.push(key);
          }
        }
      }

      // 图片引用全集：封面 + 条目 imageKey + 地点 material（若是 blob key）。
      const materialKeys: string[] = [];
      for (const f of features) {
        if (f.material && (await ctx.blobs.head(f.material).catch(() => null))) materialKeys.push(f.material);
      }
      const { images, missing } = await collectImages(
        ctx,
        [book.coverKey, ...entities.map((e) => e.imageKey), ...materialKeys],
        args.includeImageData,
      );

      const counts: Record<string, number> = {
        entities: entities.length,
        maps: maps.length,
        mapFeatures: features.length,
        mapChapters: mapChapters.length,
        chapterPoints: points.length,
        chapterLinks: links.length,
        featureStateChanges: stateChanges.length,
        mapBackups: mapBackups.length,
        materialUsage: materialUsage.length,
        images: images.length,
        snapshotCells: snapshotCells.length,
      };

      const pkg: Json = {
        manifest: {
          schemaVersion: PACKAGE_SCHEMA_VERSION,
          kind: "book",
          bookUuid: book.uuid,
          title: book.title,
          exportedAt: new Date().toISOString(),
          counts,
          entitiesByKind: countByKind(entities),
          imageDataIncluded: args.includeImageData,
          imagesMissing: [...missing, ...snapshotMissing],
        },
        book: {
          uuid: book.uuid,
          title: book.title,
          genre: book.genre,
          status: book.status,
          platform: book.platform,
          targetWords: book.targetWords,
          pitch: book.pitch,
          coreSetting: book.coreSetting,
          audience: book.audience,
          ending: book.ending,
          endingLocked: book.endingLocked,
          coverKey: book.coverKey,
          archived: book.archived,
          createdAt: book.createdAt.toISOString(),
          updatedAt: book.updatedAt.toISOString(),
        },
        entities: entities.map((e) => ({
          uuid: e.uuid,
          oldId: e.id,
          kind: e.kind,
          title: e.title,
          category: e.category,
          status: e.status,
          body: e.body,
          tags: e.tags,
          sortOrder: e.sortOrder,
          data: parseData(e.data),
          imageKey: e.imageKey,
          createdAt: e.createdAt.toISOString(),
          updatedAt: e.updatedAt.toISOString(),
        })),
        maps: maps.map((m) => ({
          uuid: m.uuid,
          oldId: m.id,
          name: m.name,
          kind: m.kind,
          description: m.description,
          createdAt: m.createdAt.toISOString(),
          snapshot: snapshotByMap.has(m.id)
            ? {
                uuid: snapshotByMap.get(m.id)?.uuid,
                savedAt: snapshotByMap.get(m.id)?.savedAt.toISOString(),
                cells: snapshotCells
                  .filter((c) => c.mapOldId === m.id)
                  .map((c) => ({ index: c.index, key: c.key, dataBase64: c.dataBase64 })),
              }
            : null,
          features: (featuresByMap.get(m.id) ?? []).map((f) => ({
            uuid: f.uuid, oldId: f.id, material: f.material, name: f.name, x: f.x, y: f.y,
            scale: f.scale, flip: f.flip, state: f.state, chapter: f.chapter,
            faction: f.faction, note: f.note, zOrder: f.zOrder, createdAt: f.createdAt.toISOString(),
          })),
          chapters: (chaptersByMap.get(m.id) ?? []).map((c) => ({
            uuid: c.uuid, oldId: c.id, chapter: c.chapter, title: c.title, note: c.note,
            createdAt: c.createdAt.toISOString(),
          })),
          chapterPoints: (pointsByMap.get(m.id) ?? []).map((pt) => ({
            uuid: pt.uuid, oldId: pt.id, chapter: pt.chapter, character: pt.character,
            featureOldId: pt.featureId, featureName: pt.featureName, x: pt.x, y: pt.y, note: pt.note,
          })),
          chapterLinks: (linksByMap.get(m.id) ?? []).map((l) => ({
            uuid: l.uuid, oldId: l.id, chapter: l.chapter,
            fromFeatureOldId: l.fromFeatureId, toFeatureOldId: l.toFeatureId,
            fromName: l.fromName, toName: l.toName, label: l.label, createdAt: l.createdAt.toISOString(),
          })),
          stateChanges: (changesByMap.get(m.id) ?? []).map((c) => ({
            uuid: c.uuid, oldId: c.id, chapter: c.chapter, featureOldId: c.featureId, state: c.state,
          })),
        })),
        materialUsage: materialUsage.map((u) => ({
          uuid: u.uuid, kind: u.kind, materialKey: u.materialKey, useCount: u.useCount,
          lastUsedAt: u.lastUsedAt.toISOString(),
        })),
        mapBackups: mapBackups.map((b) => ({
          uuid: b.uuid, label: b.label, manifest: parseData(b.manifest), payload: parseData(b.payload),
          createdAt: b.createdAt.toISOString(),
        })),
        images,
      };
      return { package: pkg };
    },
  }),

  importBookPackage: defineAction({
    description:
      "把 exportBookPackage 导出的数据包导入成一本新书：uuid 保留、数字 id 重新分配并做旧→新映射（人物关系/章节连线/地点与图片引用按映射改写），图片本体写回。已有同 uuid 的书时拒绝直接覆盖并报告冲突。返回各类数量与 manifest 的核对结果。参数：package。",
    request: z.object({ package: z.record(z.string(), z.unknown()) }),
    response: z.object({
      ok: z.boolean(),
      conflict: z.object({ bookId: z.number(), title: z.string(), uuid: z.string() }).nullable(),
      bookId: z.number().nullable(),
      title: z.string(),
      counts: countsSchema,
      entitiesByKind: countsSchema,
      manifestCounts: countsSchema,
      imagesRestored: z.number(),
      imagesMissing: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const pkg = args.package as Json;
      const manifest = (pkg.manifest ?? {}) as Json;
      const bookIn = (pkg.book ?? {}) as Json;
      if (manifest.kind !== "book" || typeof bookIn.uuid !== "string" || typeof bookIn.title !== "string") {
        throw new Error("这不是一本有效的书数据包（manifest.kind 应为 book，且 book 带 uuid 与 title）");
      }
      const db = ctx.db<typeof schema>();
      const [existing] = await db
        .select()
        .from(schema.books)
        .where(eq(schema.books.uuid, bookIn.uuid))
        .limit(1);
      const manifestCounts = (manifest.counts ?? {}) as Record<string, number>;
      if (existing) {
        return {
          ok: false,
          conflict: { bookId: existing.id, title: existing.title, uuid: existing.uuid },
          bookId: null,
          title: bookIn.title,
          counts: {} as Record<string, number>,
          entitiesByKind: {} as Record<string, number>,
          manifestCounts,
          imagesRestored: 0,
          imagesMissing: [],
        };
      }

      const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
      const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      const date = (v: unknown) => {
        const d = typeof v === "string" ? new Date(v) : new Date();
        return Number.isNaN(d.getTime()) ? new Date() : d;
      };
      const arr = (v: unknown): Json[] =>
        Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Json[]) : [];

      const [book] = await db
        .insert(schema.books)
        .values({
          uuid: bookIn.uuid,
          title: bookIn.title,
          genre: str(bookIn.genre),
          status: str(bookIn.status, "构思中"),
          platform: str(bookIn.platform),
          targetWords: num(bookIn.targetWords),
          pitch: str(bookIn.pitch),
          coreSetting: str(bookIn.coreSetting),
          audience: str(bookIn.audience),
          ending: str(bookIn.ending),
          endingLocked: num(bookIn.endingLocked),
          coverKey: typeof bookIn.coverKey === "string" ? bookIn.coverKey : null,
          archived: num(bookIn.archived),
          createdAt: date(bookIn.createdAt),
          updatedAt: date(bookIn.updatedAt),
        })
        .returning();
      if (!book) throw new Error("导入失败：书创建不成功");

      // 地图先行（entity.data.mapId 要映射到新地图 id）。
      const mapIdMap = new Map<number, number>();
      const featureIdMap = new Map<number, number>();
      let featureCount = 0, mapChapterCount = 0, pointCount = 0, linkCount = 0, changeCount = 0, snapshotCellCount = 0;
      const mapsIn = arr(pkg.maps);
      for (const m of mapsIn) {
        const kind = ["world", "secret", "upper", "custom"].includes(str(m.kind)) ? str(m.kind) : "custom";
        const [map] = await db
          .insert(schema.maps)
          .values({
            uuid: str(m.uuid) || crypto.randomUUID(),
            bookId: book.id,
            name: str(m.name, "未命名地图"),
            kind: kind as "world" | "secret" | "upper" | "custom",
            description: str(m.description),
            createdAt: date(m.createdAt),
          })
          .returning();
        if (!map) continue;
        if (typeof m.oldId === "number") mapIdMap.set(m.oldId, map.id);
        for (const f of arr(m.features)) {
          const state = ["lit", "rumor", "dark"].includes(str(f.state)) ? str(f.state) : "lit";
          const [ins] = await db
            .insert(schema.mapFeatures)
            .values({
              uuid: str(f.uuid) || crypto.randomUUID(),
              mapId: map.id,
              material: str(f.material),
              name: str(f.name),
              x: num(f.x), y: num(f.y), scale: num(f.scale, 1), flip: num(f.flip),
              state: state as "lit" | "rumor" | "dark",
              chapter: num(f.chapter, 1),
              faction: str(f.faction), note: str(f.note), zOrder: num(f.zOrder),
              createdAt: date(f.createdAt),
            })
            .returning();
          if (ins && typeof f.oldId === "number") featureIdMap.set(f.oldId, ins.id);
          featureCount++;
        }
        for (const c of arr(m.chapters)) {
          await db.insert(schema.mapChapters).values({
            uuid: str(c.uuid) || crypto.randomUUID(),
            mapId: map.id, chapter: num(c.chapter, 1), title: str(c.title), note: str(c.note),
            createdAt: date(c.createdAt),
          });
          mapChapterCount++;
        }
        for (const pt of arr(m.chapterPoints)) {
          await db.insert(schema.chapterPoints).values({
            uuid: str(pt.uuid) || crypto.randomUUID(),
            mapId: map.id, chapter: num(pt.chapter, 1), character: str(pt.character, "hero"),
            featureId: typeof pt.featureOldId === "number" ? (featureIdMap.get(pt.featureOldId) ?? null) : null,
            featureName: str(pt.featureName), x: num(pt.x), y: num(pt.y), note: str(pt.note),
          });
          pointCount++;
        }
        for (const l of arr(m.chapterLinks)) {
          const from = typeof l.fromFeatureOldId === "number" ? featureIdMap.get(l.fromFeatureOldId) : undefined;
          const to = typeof l.toFeatureOldId === "number" ? featureIdMap.get(l.toFeatureOldId) : undefined;
          if (from == null || to == null) continue;
          await db.insert(schema.chapterLinks).values({
            uuid: str(l.uuid) || crypto.randomUUID(),
            mapId: map.id, chapter: num(l.chapter, 1),
            fromFeatureId: from, toFeatureId: to,
            fromName: str(l.fromName), toName: str(l.toName), label: str(l.label),
            createdAt: date(l.createdAt),
          });
          linkCount++;
        }
        for (const c of arr(m.stateChanges)) {
          const fid = typeof c.featureOldId === "number" ? featureIdMap.get(c.featureOldId) : undefined;
          if (fid == null) continue;
          const state = ["lit", "rumor", "dark"].includes(str(c.state)) ? str(c.state) : "dark";
          await db.insert(schema.featureStateChanges).values({
            uuid: str(c.uuid) || crypto.randomUUID(),
            mapId: map.id, chapter: num(c.chapter, 1), featureId: fid,
            state: state as "lit" | "rumor" | "dark",
          });
          changeCount++;
        }
        const snapshot = (m.snapshot ?? null) as Json | null;
        if (snapshot) {
          await db.insert(schema.mapSnapshot).values({
            id: map.id,
            uuid: str(snapshot.uuid) || crypto.randomUUID(),
            mapId: map.id,
            savedAt: date(snapshot.savedAt),
          });
          for (const cell of arr(snapshot.cells)) {
            if (typeof cell.dataBase64 === "string" && cell.dataBase64) {
              await ctx.blobs.put(
                `snapshot-${map.id}-cell-${num(cell.index)}`,
                base64ToBytes(cell.dataBase64),
                { contentType: "image/jpeg" },
              );
              snapshotCellCount++;
            }
          }
        }
      }

      // 条目：先全量插入记映射，再改写 data 里的引用。
      const entitiesIn = arr(pkg.entities);
      const entityIdMap = new Map<number, number>();
      for (const e of entitiesIn) {
        const [ins] = await db
          .insert(schema.entities)
          .values({
            uuid: str(e.uuid) || crypto.randomUUID(),
            bookId: book.id,
            kind: str(e.kind, "material"),
            title: str(e.title), category: str(e.category), status: str(e.status),
            body: str(e.body), tags: str(e.tags), sortOrder: num(e.sortOrder),
            data: JSON.stringify((e.data ?? {}) as Json),
            imageKey: typeof e.imageKey === "string" ? e.imageKey : null,
            createdAt: date(e.createdAt), updatedAt: date(e.updatedAt),
          })
          .returning();
        if (ins && typeof e.oldId === "number") entityIdMap.set(e.oldId, ins.id);
      }
      for (const e of entitiesIn) {
        const data = { ...((e.data ?? {}) as Json) };
        let changed = false;
        for (const field of ENTITY_REF_FIELDS) {
          const v = data[field];
          if (typeof v === "number" && entityIdMap.has(v)) {
            data[field] = entityIdMap.get(v);
            changed = true;
          }
        }
        for (const field of MAP_REF_FIELDS) {
          const v = data[field];
          if (typeof v === "number" && mapIdMap.has(v)) {
            data[field] = mapIdMap.get(v);
            changed = true;
          }
        }
        const newId = typeof e.oldId === "number" ? entityIdMap.get(e.oldId) : undefined;
        if (changed && newId != null) {
          await db.update(schema.entities).set({ data: JSON.stringify(data) }).where(eq(schema.entities.id, newId));
        }
      }

      let usageCount = 0;
      for (const u of arr(pkg.materialUsage)) {
        await db.insert(schema.mapMaterialUsage).values({
          uuid: str(u.uuid) || crypto.randomUUID(),
          bookId: book.id,
          kind: str(u.kind) === "figure" ? "figure" : "place",
          materialKey: str(u.materialKey), useCount: num(u.useCount),
          lastUsedAt: date(u.lastUsedAt),
        });
        usageCount++;
      }
      let backupCount = 0;
      for (const b of arr(pkg.mapBackups)) {
        await db.insert(schema.mapBackups).values({
          uuid: str(b.uuid) || crypto.randomUUID(),
          bookId: book.id, label: str(b.label),
          manifest: JSON.stringify((b.manifest ?? {}) as Json),
          payload: JSON.stringify((b.payload ?? {}) as Json),
          createdAt: date(b.createdAt),
        });
        backupCount++;
      }

      const imagesIn = arr(pkg.images) as unknown as ImageEntry[];
      const { restored, missing } = await restoreImages(ctx, imagesIn);

      ctx.invalidateQueries();
      return {
        ok: true,
        conflict: null,
        bookId: book.id,
        title: book.title,
        counts: {
          entities: entitiesIn.length,
          maps: mapsIn.length,
          mapFeatures: featureCount,
          mapChapters: mapChapterCount,
          chapterPoints: pointCount,
          chapterLinks: linkCount,
          featureStateChanges: changeCount,
          mapBackups: backupCount,
          materialUsage: usageCount,
          images: imagesIn.length,
          snapshotCells: snapshotCellCount,
        },
        entitiesByKind: countByKind(entitiesIn.map((e) => ({ kind: str(e.kind) }))),
        manifestCounts,
        imagesRestored: restored,
        imagesMissing: missing,
      };
    },
  }),

  exportShelf: defineAction({
    description:
      "导出书架层数据包 JSON（灵感池、通用写作提示词等不属于任何一本书的数据，含 manifest 与图片本体），与书包分开迁移。参数：includeImageData。",
    request: z.object({ includeImageData: z.boolean().default(true) }),
    response: z.object({ package: z.record(z.string(), z.unknown()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.entities)
        .where(isNull(schema.entities.bookId))
        .orderBy(asc(schema.entities.id));
      const { images, missing } = await collectImages(ctx, rows.map((r) => r.imageKey), args.includeImageData);
      return {
        package: {
          manifest: {
            schemaVersion: PACKAGE_SCHEMA_VERSION,
            kind: "shelf",
            exportedAt: new Date().toISOString(),
            counts: { entities: rows.length, images: images.length },
            entitiesByKind: countByKind(rows),
            imageDataIncluded: args.includeImageData,
            imagesMissing: missing,
          },
          entities: rows.map((e) => ({
            uuid: e.uuid, oldId: e.id, kind: e.kind, title: e.title, category: e.category,
            status: e.status, body: e.body, tags: e.tags, sortOrder: e.sortOrder,
            data: parseData(e.data), imageKey: e.imageKey,
            createdAt: e.createdAt.toISOString(), updatedAt: e.updatedAt.toISOString(),
          })),
          images,
        },
      };
    },
  }),

  importShelf: defineAction({
    description:
      "导入书架层数据包（exportShelf 导出）：按 uuid 去重，已有条目跳过不覆盖，图片本体写回。返回新增/跳过与各类数量。参数：package。",
    request: z.object({ package: z.record(z.string(), z.unknown()) }),
    response: z.object({
      ok: z.boolean(),
      added: z.number(),
      skipped: z.number(),
      counts: countsSchema,
      entitiesByKind: countsSchema,
      imagesRestored: z.number(),
      imagesMissing: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const pkg = args.package as Json;
      const manifest = (pkg.manifest ?? {}) as Json;
      if (manifest.kind !== "shelf") {
        throw new Error("这不是书架层数据包（manifest.kind 应为 shelf）");
      }
      const db = ctx.db<typeof schema>();
      const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
      const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
      const date = (v: unknown) => {
        const d = typeof v === "string" ? new Date(v) : new Date();
        return Number.isNaN(d.getTime()) ? new Date() : d;
      };
      const entitiesIn = (Array.isArray(pkg.entities) ? pkg.entities : []).filter(
        (x): x is Json => !!x && typeof x === "object",
      );
      const existing = await db
        .select({ uuid: schema.entities.uuid })
        .from(schema.entities)
        .where(isNull(schema.entities.bookId));
      const existingUuids = new Set(existing.map((r) => r.uuid));
      let added = 0, skipped = 0;
      const addedKinds: { kind: string }[] = [];
      for (const e of entitiesIn) {
        const uuid = str(e.uuid);
        if (uuid && existingUuids.has(uuid)) {
          skipped++;
          continue;
        }
        await db.insert(schema.entities).values({
          uuid: uuid || crypto.randomUUID(),
          bookId: null,
          kind: str(e.kind, "inspiration"),
          title: str(e.title), category: str(e.category), status: str(e.status),
          body: str(e.body), tags: str(e.tags), sortOrder: num(e.sortOrder),
          data: JSON.stringify((e.data ?? {}) as Json),
          imageKey: typeof e.imageKey === "string" ? e.imageKey : null,
          createdAt: date(e.createdAt), updatedAt: date(e.updatedAt),
        });
        added++;
        addedKinds.push({ kind: str(e.kind) });
      }
      const imagesIn = (Array.isArray(pkg.images) ? pkg.images : []).filter(
        (x): x is Json => !!x && typeof x === "object",
      ) as unknown as ImageEntry[];
      const { restored, missing } = await restoreImages(ctx, imagesIn);
      ctx.invalidateQueries();
      return {
        ok: true,
        added,
        skipped,
        counts: { entities: added, images: imagesIn.length },
        entitiesByKind: countByKind(addedKinds),
        imagesRestored: restored,
        imagesMissing: missing,
      };
    },
  }),

  exportBookImage: defineAction({
    description:
      "逐张导出一张图片的本体（base64）与三级映射：大书图片总量可达上百 MB，不塞进单个书包 JSON 时，先 exportBookPackage(includeImageData=false) 拿清单，再按 key 逐张取本体。参数：key（imageKey）。",
    request: z.object({ key: z.string().min(1).max(300) }),
    response: z.object({
      found: z.boolean(),
      image: z.record(z.string(), z.unknown()).nullable(),
    }),
    async handler(ctx, args) {
      const { images, missing } = await collectImages(ctx, [args.key], true);
      const image = images[0];
      if (!image || missing.includes(args.key)) return { found: false, image: null };
      return { found: true, image: image as unknown as Record<string, unknown> };
    },
  }),

  importBookImage: defineAction({
    description:
      "逐张导入一张图片本体并重建三级映射（thumb/medium/blur）：与 exportBookImage 配对，大书分片迁移用；image 为 exportBookImage 返回的 image 对象。参数：image。",
    request: z.object({ image: z.record(z.string(), z.unknown()) }),
    response: z.object({ ok: z.boolean(), key: z.string(), imagesMissing: z.array(z.string()) }),
    async handler(ctx, args) {
      const image = args.image as unknown as ImageEntry;
      if (!image || typeof image.key !== "string" || !image.key) {
        throw new Error("image.key 缺失，不是有效的图片条目");
      }
      const { missing } = await restoreImages(ctx, [image]);
      ctx.invalidateQueries();
      return { ok: missing.length === 0, key: image.key, imagesMissing: missing };
    },
  }),

  getImageUrls: defineAction({
    description:
      "按 key 批量返回图片 blob URL：导出组装时客户端凭这些 URL 取图片本体注入数据包（服务端拿到的相对 URL 无法直接 fetch 本体）。参数：keys[]。",
    request: z.object({ keys: z.array(z.string().min(1).max(300)).max(500) }),
    response: z.object({
      urls: z.array(z.object({ key: z.string(), url: z.string().nullable() })),
    }),
    async handler(ctx, args) {
      const urls = [];
      for (const key of args.keys) {
        const head = await ctx.blobs.head(key).catch(() => null);
        urls.push({ key, url: head ? await ctx.blobs.getUrl(key) : null });
      }
      return { urls };
    },
  }),
};
