// AI 专用批量接口（2026-12-22 Wong 定：API 要跟书本/书架空间绑定、写进源码，
// 不能只靠某个 Muse 的记忆；单次添加、批量增加、批量修改、批量删除都要有
// 一次调用搞定的入口，免得 AI 一条一条来回、重复劳动还烧 token）。
//
// 设计原则（改这里先读）：
// 1. 批量接口先全量校验、再落库：任何一条不合法整批拒绝并指出第几条，
//    不产生写一半的脏数据（与整书包导入同一口径）。
// 2. 返回只给计数 + id 清单 + 必要的核对信息，不回吐全文，省 token。
//    要看全文用 getEntity（单条）或 getBook（全量，慎用）。
// 3. 素材归属铁律不绕过：相片地图地点只能用地点图素材（place），
//    SVG 构图素材只能进沙盒；校验走 materialOwnership 注册表，与单条接口一致。
// 4. 章节正文不走批量条目接口：写章用 writeChapter（章号/字数/版本它管），
//    批量删章节可以走 bulkDeleteEntities（连带批注版本并自动补齐章号）。
// 5. 幂等优先：bulkUpsertEntities 按 (bookId, kind, title) 判重，
//    同一批重跑是更新不是重复新建，AI 中断后可放心重跑。
//
// 配套文档：仓库根目录 AI-GUIDE.md（给接手的 Muse 的完整操作手册）；
// 本文件每个 action 的 description 也写明了用法，apiCatalog 目录同步收录。
import { defineAction, z, type ActionsModule } from "@hatch/space-sdk";
import { asc, eq, inArray } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";
import {
  FIGURE_KEYS, PLACE_MARKER_KEYS, SANDBOX_SVG_KEYS,
  isPlaceMarkerKey, isSandboxMaterial, materialOwnershipManifest,
} from "./materialOwnership";

type EntityRow = typeof schema.entities.$inferSelect;

function parseData(raw: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 章节字数口径与 actions.ts 一致：去掉空白后的字符数。 */
function countWords(text: string): number {
  return text.replace(/\s+/g, "").length;
}

function isArchived(row: EntityRow): boolean {
  return parseData(row.data).archived === true;
}

/** 轻量条目形状：不带 body/content 全文，只带摘要，AI 扫清单用。 */
const liteShape = z.object({
  id: z.number(), bookId: z.number().nullable(), kind: z.string(),
  title: z.string(), category: z.string(), status: z.string(),
  tags: z.string(), sortOrder: z.number(), archived: z.boolean(),
  hasImage: z.boolean(), imageId: z.string().nullable(),
  summary: z.string(), data: z.record(z.string(), z.unknown()),
  updatedAt: z.string(),
});

function toLite(row: EntityRow, includeData: boolean): z.infer<typeof liteShape> {
  const data = parseData(row.data);
  // 章节正文在 data.content，摘要取正文开头；其余取 body 开头。
  const text = row.kind === "chapter" && typeof data.content === "string" ? data.content : row.body;
  const { content: _content, history: _history, ...dataLite } = data;
  return {
    id: row.id, bookId: row.bookId, kind: row.kind, title: row.title,
    category: row.category, status: row.status, tags: row.tags,
    sortOrder: row.sortOrder, archived: data.archived === true,
    hasImage: Boolean(row.imageId || row.imageKey), imageId: row.imageId,
    summary: text.replace(/\s+/g, " ").trim().slice(0, 140),
    data: includeData ? dataLite : {},
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** 批量条目输入（与 createEntity 同字段；章节类 kind 在 handler 里拒绝）。 */
const bulkEntityItem = z.object({
  kind: z.string().trim().min(1).max(40),
  title: z.string().max(300).default(""),
  category: z.string().max(120).default(""),
  status: z.string().max(60).default(""),
  body: z.string().max(200_000).default(""),
  tags: z.string().max(500).default(""),
  sortOrder: z.number().default(0),
  data: z.record(z.string(), z.unknown()).default({}),
  imageId: z.string().max(120).nullable().default(null),
  imageKey: z.string().max(300).nullable().default(null),
});

/** 不许走批量条目接口的 kind：章节正文/批注/版本/阅读进度各有专用接口。 */
const BULK_FORBIDDEN_KINDS = new Set(["chapter", "annotation", "chapter_version", "reading_progress"]);

const featureItem = z.object({
  material: z.string().trim().min(1).max(80),
  name: z.string().max(120).default(""),
  x: z.number(), y: z.number(),
  scale: z.number().min(0.05).max(20).default(1),
  flip: z.boolean().default(false),
  state: z.enum(["lit", "rumor", "dark"]).default("lit"),
  chapter: z.number().int().min(1).max(100_000).default(1),
  faction: z.string().max(120).default(""),
  note: z.string().max(2000).default(""),
  zOrder: z.number().int().default(0),
});

/** 地点部分更新：字段只可选、不带默认值，缺失=不改（防 Zod partial 默认值抹字段的老 bug）。 */
const featurePatch = z.object({
  id: z.number().int().positive(),
  material: z.string().trim().min(1).max(80).optional(),
  name: z.string().max(120).optional(),
  x: z.number().optional(), y: z.number().optional(),
  scale: z.number().min(0.05).max(20).optional(),
  flip: z.boolean().optional(),
  state: z.enum(["lit", "rumor", "dark"]).optional(),
  chapter: z.number().int().min(1).max(100_000).optional(),
  faction: z.string().max(120).optional(),
  note: z.string().max(2000).optional(),
  zOrder: z.number().int().optional(),
});

const sandboxElementItem = z.object({
  material: z.string().trim().min(1).max(80),
  materialKind: z.enum(["svg", "place"]),
  name: z.string().max(120).default(""),
  x: z.number(), y: z.number(),
  scale: z.number().min(0.05).max(20).default(1),
});

export const aiActions = {
  // ---- 指南：接手的 Muse 先调这个，知道整套软件怎么操作 ----
  aiGuide: defineAction({
    description: "AI 操作指南（接手本空间先调这个）：整套软件的数据模型、常用工作流（写章/改设定/加人物图鉴/摆地图/批量增删素材/导出导入/验收对照）、铁律与省 token 查法。内容与仓库 AI-GUIDE.md 同源，绑定在源码里，不靠记忆。",
    request: z.object({}),
    response: z.object({
      guide: z.string(),
      workflows: z.array(z.object({ task: z.string(), steps: z.array(z.string()) })),
      rules: z.array(z.string()),
    }),
    async handler() {
      return { guide: AI_GUIDE_TEXT, workflows: AI_WORKFLOWS, rules: AI_RULES };
    },
  }),

  // ---- 轻量查询：扫一本书的骨架，不回吐全文 ----
  getBookOverview: defineAction({
    description: "一本书的轻量总览（省 token，先查这个再决定读哪条）：各 kind 条目计数、章节清单（章号/标题/状态/字数，不带正文）、Markdown 文档清单、人物/图鉴计数、地图与沙盒清单。全文用 getEntity 单条读或 getBook 全量读。",
    request: z.object({ bookId: z.number().int().positive() }),
    response: z.object({
      book: z.object({ id: z.number(), title: z.string(), status: z.string(), archived: z.boolean() }),
      countsByKind: z.record(z.string(), z.number()),
      chapters: z.array(z.object({
        id: z.number(), no: z.number(), title: z.string(), status: z.string(), words: z.number(),
      })),
      documents: z.array(z.object({
        id: z.number(), module: z.string(), category: z.string(),
        title: z.string(), status: z.string(), chars: z.number(),
      })),
      maps: z.array(z.object({
        id: z.number(), name: z.string(), kind: z.string(), featureCount: z.number(),
      })),
      sandboxes: z.array(z.object({ id: z.number(), name: z.string(), elementCount: z.number() })),
      images: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [book] = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId));
      if (!book) throw new Error("这本书不存在");
      const rows = await db.select().from(schema.entities)
        .where(eq(schema.entities.bookId, args.bookId))
        .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const countsByKind: Record<string, number> = {};
      for (const r of rows) countsByKind[r.kind] = (countsByKind[r.kind] ?? 0) + 1;
      const chapters = rows.filter((r) => r.kind === "chapter").map((r) => {
        const d = parseData(r.data);
        return {
          id: r.id,
          no: typeof d.no === "number" ? d.no : 0,
          title: r.title, status: r.status,
          words: typeof d.words === "number" ? d.words : 0,
        };
      }).sort((a, b) => a.no - b.no);
      const documents = rows.filter((r) => r.kind === "markdown_doc").map((r) => {
        const d = parseData(r.data);
        return {
          id: r.id,
          module: typeof d.module === "string" ? d.module : "",
          category: typeof d.category === "string" ? d.category : r.category,
          title: r.title, status: r.status, chars: r.body.length,
        };
      });
      const mapRows = await db.select().from(schema.maps).where(eq(schema.maps.bookId, args.bookId));
      const maps = [];
      for (const m of mapRows) {
        const feats = await db.select({ id: schema.mapFeatures.id })
          .from(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, m.id));
        maps.push({ id: m.id, name: m.name, kind: m.kind, featureCount: feats.length });
      }
      const sandboxRows = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, args.bookId));
      const sandboxes = [];
      for (const s of sandboxRows) {
        const els = await db.select({ id: schema.sandboxElements.id })
          .from(schema.sandboxElements).where(eq(schema.sandboxElements.sandboxId, s.id));
        sandboxes.push({ id: s.id, name: s.name, elementCount: els.length });
      }
      const imageRows = await db.select({ id: schema.images.id })
        .from(schema.images).where(eq(schema.images.bookId, args.bookId));
      return {
        book: { id: book.id, title: book.title, status: book.status, archived: book.archived === 1 },
        countsByKind, chapters, documents, maps, sandboxes, images: imageRows.length,
      };
    },
  }),

  listEntitiesLite: defineAction({
    description: "轻量条目清单（省 token）：按书/kind/关键词/归档状态查条目，只返回标题分类状态与140字摘要，不带全文。查图鉴品阶优先 searchAtlas；要改哪条先用这个定位 id，再 getEntity 读全文。includeData=true 时带 data（不含章节正文与版本历史）。",
    request: z.object({
      bookId: z.number().int().positive().nullable().default(null),
      kinds: z.array(z.string().max(40)).max(20).default([]),
      keyword: z.string().max(120).default(""),
      archived: z.enum(["active", "archived", "all"]).default("active"),
      includeData: z.boolean().default(false),
      limit: z.number().int().min(1).max(500).default(200),
    }),
    response: z.object({ total: z.number(), items: z.array(liteShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = args.bookId == null
        ? await db.select().from(schema.entities)
          .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id))
        : await db.select().from(schema.entities)
          .where(eq(schema.entities.bookId, args.bookId))
          .orderBy(asc(schema.entities.sortOrder), asc(schema.entities.id));
      const kw = args.keyword.trim();
      const filtered = rows.filter((r) => {
        if (args.kinds.length > 0 && !args.kinds.includes(r.kind)) return false;
        const arch = isArchived(r);
        if (args.archived === "active" && arch) return false;
        if (args.archived === "archived" && !arch) return false;
        if (kw && !`${r.title} ${r.category} ${r.tags} ${r.body}`.includes(kw)) return false;
        return true;
      });
      return {
        total: filtered.length,
        items: filtered.slice(0, args.limit).map((r) => toLite(r, args.includeData)),
      };
    },
  }),

  getEntity: defineAction({
    description: "读单条记录全文（含 body 与 data；章节正文在 data.content）。改任何条目前先读原值，updateEntity 是全字段覆盖。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      id: z.number(), bookId: z.number().nullable(), kind: z.string(),
      title: z.string(), category: z.string(), status: z.string(),
      body: z.string(), tags: z.string(), sortOrder: z.number(),
      data: z.record(z.string(), z.unknown()),
      imageId: z.string().nullable(), imageKey: z.string().nullable(),
      updatedAt: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [row] = await db.select().from(schema.entities).where(eq(schema.entities.id, args.id));
      if (!row) throw new Error("这条记录不存在");
      return {
        id: row.id, bookId: row.bookId, kind: row.kind, title: row.title,
        category: row.category, status: row.status, body: row.body,
        tags: row.tags, sortOrder: row.sortOrder, data: parseData(row.data),
        imageId: row.imageId, imageKey: row.imageKey,
        updatedAt: row.updatedAt.toISOString(),
      };
    },
  }),

  // ---- 条目批量增改删 ----
  bulkUpsertEntities: defineAction({
    description: "批量新建/更新条目（AI 补人物、图鉴、素材、Markdown 文档用，一次最多200条）：按 (bookId, kind, title) 判重——已有同名同类则更新、没有则新建，重跑幂等不重复。先全量校验，任一条不合法整批拒绝。章节/批注/版本/阅读进度不走这里（写章用 writeChapter）。设定/大纲/伏笔/时间线传 kind=markdown_doc、category=模块名、body=含标题的完整 Markdown、data={module,category}。",
    request: z.object({
      bookId: z.number().int().positive().nullable(),
      items: z.array(bulkEntityItem).min(1).max(200),
    }),
    response: z.object({
      created: z.array(z.object({ id: z.number(), kind: z.string(), title: z.string() })),
      updated: z.array(z.object({ id: z.number(), kind: z.string(), title: z.string() })),
    }),
    async handler(ctx, args) {
      // 先全量校验，整批拒绝不写一半。
      for (const [i, item] of args.items.entries()) {
        if (BULK_FORBIDDEN_KINDS.has(item.kind)) {
          throw new Error(`第${i + 1}条 kind=${item.kind} 不走批量接口：写章用 writeChapter，批注/版本/阅读进度有专用接口，整批未写入`);
        }
        if (!item.title.trim()) {
          throw new Error(`第${i + 1}条 title 为空：批量判重靠 (kind,title)，标题必填，整批未写入`);
        }
      }
      const db = ctx.db<typeof schema>();
      const existing = args.bookId == null
        ? await db.select().from(schema.entities)
        : await db.select().from(schema.entities).where(eq(schema.entities.bookId, args.bookId));
      const byKey = new Map<string, EntityRow>();
      for (const r of existing) {
        if (args.bookId == null && r.bookId != null) continue;
        byKey.set(`${r.kind} ${r.title}`, r);
      }
      const created: { id: number; kind: string; title: string }[] = [];
      const updated: { id: number; kind: string; title: string }[] = [];
      const now = new Date();
      for (const item of args.items) {
        const prev = byKey.get(`${item.kind} ${item.title}`);
        const values = {
          bookId: args.bookId, kind: item.kind, title: item.title,
          category: item.category, status: item.status, body: item.body,
          tags: item.tags, sortOrder: item.sortOrder,
          data: JSON.stringify(item.data),
          imageId: item.imageId ?? prev?.imageId ?? null,
          imageKey: item.imageKey ?? prev?.imageKey ?? null,
          updatedAt: now,
        };
        if (prev) {
          // 锁定设定文档被批量改动同样留版本历史，与 updateEntity 一致。
          const prevData = parseData(prev.data);
          if (prev.kind === "markdown_doc" && prevData.module === "setting"
            && prev.status === "已锁定" && prev.body !== item.body) {
            const history = Array.isArray(prevData.history) ? prevData.history : [];
            history.push({ at: now.toISOString(), title: prev.title, body: prev.body });
            values.data = JSON.stringify({ ...item.data, history: history.slice(-20) });
          }
          await db.update(schema.entities).set(values).where(eq(schema.entities.id, prev.id));
          updated.push({ id: prev.id, kind: item.kind, title: item.title });
        } else {
          const [row] = await db.insert(schema.entities).values(values).returning();
          if (!row) throw new Error(`新建「${item.title}」失败`);
          byKey.set(`${item.kind} ${item.title}`, row);
          created.push({ id: row.id, kind: item.kind, title: item.title });
        }
      }
      if (args.bookId != null) {
        await db.update(schema.books).set({ updatedAt: now }).where(eq(schema.books.id, args.bookId));
      }
      ctx.invalidateQueries();
      return { created, updated };
    },
  }),

  bulkDeleteEntities: defineAction({
    description: "批量删除条目（一次最多500个 id，不可恢复）：删章节连带删其批注与版本并自动补齐剩余章号。返回实际删除数与不存在的 id 清单；归档隐藏请用 bulkSetArchived，不要动不动真删。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({
      deleted: z.number(), missing: z.array(z.number()),
      deletedChapterIds: z.array(z.number()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const rows = await db.select().from(schema.entities).where(inArray(schema.entities.id, ids));
      const found = new Set(rows.map((r) => r.id));
      const missing = ids.filter((id) => !found.has(id));
      const chapterRows = rows.filter((r) => r.kind === "chapter");
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.entities).where(inArray(schema.entities.id, ids)),
      ];
      // 章节连带：同书批注/版本里指向被删章节的一并删。
      const bookIds = [...new Set(chapterRows.map((r) => r.bookId).filter((v): v is number => v != null))];
      for (const bookId of bookIds) {
        const siblings = await db.select().from(schema.entities)
          .where(eq(schema.entities.bookId, bookId));
        const cascadeIds = siblings
          .filter((s) => (s.kind === "annotation" || s.kind === "chapter_version")
            && chapterRows.some((c) => parseData(s.data).chapterId === c.id))
          .map((s) => s.id);
        if (cascadeIds.length > 0) {
          statements.push(db.delete(schema.entities).where(inArray(schema.entities.id, cascadeIds)));
        }
      }
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      // 删章后剩余章节号前移补齐（data.no 与 sortOrder 同步）。
      for (const bookId of bookIds) {
        const remaining = (await db.select().from(schema.entities)
          .where(eq(schema.entities.bookId, bookId)))
          .filter((r) => r.kind === "chapter")
          .sort((a, b) => {
            const na = parseData(a.data).no; const nb = parseData(b.data).no;
            return (typeof na === "number" ? na : a.sortOrder) - (typeof nb === "number" ? nb : b.sortOrder);
          });
        for (const [i, ch] of remaining.entries()) {
          const data = parseData(ch.data);
          if (data.no !== i + 1 || ch.sortOrder !== i + 1) {
            data.no = i + 1;
            if (typeof data.content === "string") data.words = countWords(data.content);
            await db.update(schema.entities)
              .set({ data: JSON.stringify(data), sortOrder: i + 1 })
              .where(eq(schema.entities.id, ch.id));
          }
        }
        await db.update(schema.books).set({ updatedAt: new Date() })
          .where(eq(schema.books.id, bookId));
      }
      ctx.invalidateQueries();
      return { deleted: rows.length, missing, deletedChapterIds: chapterRows.map((r) => r.id) };
    },
  }),

  bulkSetArchived: defineAction({
    description: "批量归档/取消归档条目（图鉴、人物等）：归档只是隐藏不删除，页面与 searchAtlas 默认不显示。一次最多500个 id。",
    request: z.object({
      ids: z.array(z.number().int().positive()).min(1).max(500),
      archived: z.boolean(),
    }),
    response: z.object({ updated: z.number(), missing: z.array(z.number()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const rows = await db.select().from(schema.entities).where(inArray(schema.entities.id, ids));
      const found = new Set(rows.map((r) => r.id));
      for (const row of rows) {
        const data = parseData(row.data);
        data.archived = args.archived;
        await db.update(schema.entities)
          .set({ data: JSON.stringify(data), updatedAt: new Date() })
          .where(eq(schema.entities.id, row.id));
      }
      ctx.invalidateQueries();
      return { updated: rows.length, missing: ids.filter((id) => !found.has(id)) };
    },
  }),

  // ---- 地图素材清单与批量地点 ----
  listMapMaterials: defineAction({
    description: "地图素材清单（AI 摆地点/沙盒前先查可用 key）：地点图素材 place（透明地点标记，进相片地图）、沙盒构图 SVG 素材 svg（只进沙盒）、人物图 figure。传 bookId 附带每种素材的使用次数。归属铁律见 rules，服务端落点校验，混库整批拒绝。",
    request: z.object({ bookId: z.number().int().positive().nullable().default(null) }),
    response: z.object({
      placeMarkers: z.array(z.string()),
      sandboxSvg: z.array(z.string()),
      figures: z.array(z.string()),
      usage: z.array(z.object({ kind: z.string(), materialKey: z.string(), useCount: z.number() })),
      rules: z.array(z.string()),
    }),
    async handler(ctx, args) {
      let usage: { kind: string; materialKey: string; useCount: number }[] = [];
      if (args.bookId != null) {
        const rows = await ctx.db<typeof schema>().select().from(schema.mapMaterialUsage)
          .where(eq(schema.mapMaterialUsage.bookId, args.bookId));
        usage = rows.map((r) => ({ kind: r.kind, materialKey: r.materialKey, useCount: r.useCount }));
      }
      return {
        placeMarkers: [...PLACE_MARKER_KEYS],
        sandboxSvg: [...SANDBOX_SVG_KEYS],
        figures: [...FIGURE_KEYS],
        usage,
        rules: materialOwnershipManifest().rules,
      };
    },
  }),

  bulkCreateFeatures: defineAction({
    description: "批量在相片地图上新建地点（一次最多200个）：material 只能是地点图素材 key（先 listMapMaterials 查），SVG 构图素材绝不进相片地图。先全量校验，任一条不合法整批拒绝并指出第几条。坐标：主世界与秘境图各自坐标系（秘境 0–4000×0–3000），state 三态 lit去过/rumor听闻/dark未知，chapter 为达到该状态的章号。",
    request: z.object({
      mapId: z.number().int().positive(),
      items: z.array(featureItem).min(1).max(200),
    }),
    response: z.object({
      created: z.array(z.object({ id: z.number(), name: z.string(), material: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [map] = await db.select().from(schema.maps).where(eq(schema.maps.id, args.mapId));
      if (!map) throw new Error("这张地图不存在");
      for (const [i, item] of args.items.entries()) {
        if (!isPlaceMarkerKey(item.material)) {
          throw new Error(`第${i + 1}条「${item.material}」不是地点图素材：相片地图只用地点图+人物图，SVG 构图素材只能摆进沙盒地图，整批未写入`);
        }
      }
      const created: { id: number; name: string; material: string }[] = [];
      for (let i = 0; i < args.items.length; i += 50) {
        const chunk = args.items.slice(i, i + 50);
        const rows = await db.insert(schema.mapFeatures).values(
          chunk.map((item) => ({
            mapId: args.mapId, material: item.material, name: item.name,
            x: item.x, y: item.y, scale: item.scale, flip: item.flip ? 1 : 0,
            state: item.state, chapter: item.chapter, faction: item.faction,
            note: item.note, zOrder: item.zOrder,
          })),
        ).returning();
        for (const r of rows) created.push({ id: r.id, name: r.name, material: r.material });
      }
      ctx.invalidateQueries();
      return { created };
    },
  }),

  bulkUpdateFeatures: defineAction({
    description: "批量修改相片地图地点（一次最多200条，部分更新：只传要改的字段，缺失=不改）：改名/挪坐标/换素材/改三态与章号/势力备注。material 若传必须是地点图素材。先全量校验，任一条不合法或 id 不存在整批拒绝。",
    request: z.object({ items: z.array(featurePatch).min(1).max(200) }),
    response: z.object({ updated: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = args.items.map((i) => i.id);
      const rows = await db.select().from(schema.mapFeatures).where(inArray(schema.mapFeatures.id, ids));
      const found = new Set(rows.map((r) => r.id));
      for (const [i, item] of args.items.entries()) {
        if (!found.has(item.id)) throw new Error(`第${i + 1}条地点 id=${item.id} 不存在，整批未写入`);
        if (item.material !== undefined && !isPlaceMarkerKey(item.material)) {
          throw new Error(`第${i + 1}条「${item.material}」不是地点图素材，整批未写入`);
        }
      }
      for (const item of args.items) {
        const { id, flip, ...patch } = item;
        await db.update(schema.mapFeatures)
          .set({ ...patch, ...(flip !== undefined ? { flip: flip ? 1 : 0 } : {}) })
          .where(eq(schema.mapFeatures.id, id));
      }
      ctx.invalidateQueries();
      return { updated: args.items.length };
    },
  }),

  bulkDeleteFeatures: defineAction({
    description: "批量删除相片地图地点（一次最多500个 id，不可恢复）：连带删连到这些地点的章节连线、人物位置点与三态变化记录。返回实际删除数与不存在的 id。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({ deleted: z.number(), missing: z.array(z.number()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const rows = await db.select({ id: schema.mapFeatures.id })
        .from(schema.mapFeatures).where(inArray(schema.mapFeatures.id, ids));
      const found = new Set(rows.map((r) => r.id));
      const statements: BatchItem<"sqlite">[] = [
        db.delete(schema.chapterLinks).where(inArray(schema.chapterLinks.fromFeatureId, ids)),
        db.delete(schema.chapterLinks).where(inArray(schema.chapterLinks.toFeatureId, ids)),
        db.delete(schema.chapterPoints).where(inArray(schema.chapterPoints.featureId, ids)),
        db.delete(schema.featureStateChanges).where(inArray(schema.featureStateChanges.featureId, ids)),
        db.delete(schema.mapFeatures).where(inArray(schema.mapFeatures.id, ids)),
      ];
      const [first, ...rest] = statements;
      if (first) await db.batch([first, ...rest]);
      ctx.invalidateQueries();
      return { deleted: rows.length, missing: ids.filter((id) => !found.has(id)) };
    },
  }),

  bulkCreateChapterLinks: defineAction({
    description: "批量新建章节路线连线（一次最多200条）：每条是某章两个地点间的带顺序号直线，label 为空显示自动顺序号。先全量校验两端地点存在且同属该地图，任一条不合法整批拒绝。单章整套状态（含人物位置与三态）优先 writeChapterState。",
    request: z.object({
      mapId: z.number().int().positive(),
      items: z.array(z.object({
        chapter: z.number().int().min(1).max(100_000),
        fromFeatureId: z.number().int().positive(),
        toFeatureId: z.number().int().positive(),
        label: z.string().max(60).default(""),
        color: z.string().max(30).default("#c8452c"),
      })).min(1).max(200),
    }),
    response: z.object({ created: z.array(z.object({ id: z.number(), chapter: z.number() })) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [map] = await db.select().from(schema.maps).where(eq(schema.maps.id, args.mapId));
      if (!map) throw new Error("这张地图不存在");
      const featureIds = [...new Set(args.items.flatMap((i) => [i.fromFeatureId, i.toFeatureId]))];
      const feats = await db.select().from(schema.mapFeatures)
        .where(inArray(schema.mapFeatures.id, featureIds));
      const byId = new Map(feats.map((f) => [f.id, f]));
      for (const [i, item] of args.items.entries()) {
        const from = byId.get(item.fromFeatureId);
        const to = byId.get(item.toFeatureId);
        if (!from || !to) throw new Error(`第${i + 1}条连线端点地点不存在，整批未写入`);
        if (from.mapId !== args.mapId || to.mapId !== args.mapId) {
          throw new Error(`第${i + 1}条连线端点不属于这张地图，整批未写入`);
        }
      }
      const created: { id: number; chapter: number }[] = [];
      for (let i = 0; i < args.items.length; i += 50) {
        const rows = await db.insert(schema.chapterLinks).values(
          args.items.slice(i, i + 50).map((item) => ({
            mapId: args.mapId, chapter: item.chapter,
            fromFeatureId: item.fromFeatureId, toFeatureId: item.toFeatureId,
            fromName: byId.get(item.fromFeatureId)?.name ?? "",
            toName: byId.get(item.toFeatureId)?.name ?? "",
            label: item.label, color: item.color,
          })),
        ).returning();
        for (const r of rows) created.push({ id: r.id, chapter: r.chapter });
      }
      ctx.invalidateQueries();
      return { created };
    },
  }),

  bulkDeleteChapterLinks: defineAction({
    description: "批量删除章节路线连线（一次最多500个 id）。返回实际删除数与不存在的 id。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({ deleted: z.number(), missing: z.array(z.number()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const rows = await db.select({ id: schema.chapterLinks.id })
        .from(schema.chapterLinks).where(inArray(schema.chapterLinks.id, ids));
      const found = new Set(rows.map((r) => r.id));
      await db.delete(schema.chapterLinks).where(inArray(schema.chapterLinks.id, ids));
      ctx.invalidateQueries();
      return { deleted: rows.length, missing: ids.filter((id) => !found.has(id)) };
    },
  }),

  bulkSetChapterPositions: defineAction({
    description: "批量设置人物章节位置（一次最多200条）：character 为 hero 主角/chenzao 陈枣/jiaojiao 娇娇，给 featureId 则落到该地点坐标，也可直接给 x/y。同 (mapId, chapter, character) 已有则更新。章号不得超过小说已写章数（与 writeChapterState 同口径，整批校验）。",
    request: z.object({
      mapId: z.number().int().positive(),
      items: z.array(z.object({
        chapter: z.number().int().min(1).max(100_000),
        character: z.string().trim().min(1).max(40),
        featureId: z.number().int().positive().nullable().default(null),
        x: z.number().nullable().default(null),
        y: z.number().nullable().default(null),
        note: z.string().max(500).default(""),
      })).min(1).max(200),
    }),
    response: z.object({ written: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [map] = await db.select().from(schema.maps).where(eq(schema.maps.id, args.mapId));
      if (!map) throw new Error("这张地图不存在");
      // 章号上限=小说已写最大章号，与地图时间线绑定。
      const chapters = (await db.select().from(schema.entities)
        .where(eq(schema.entities.bookId, map.bookId)))
        .filter((r) => r.kind === "chapter");
      const novelMax = chapters.reduce((max, r) => {
        const no = parseData(r.data).no;
        return Math.max(max, typeof no === "number" ? no : 0);
      }, 0);
      const featureIds = [...new Set(args.items
        .map((i) => i.featureId).filter((v): v is number => v != null))];
      const feats = featureIds.length > 0
        ? await db.select().from(schema.mapFeatures).where(inArray(schema.mapFeatures.id, featureIds))
        : [];
      const byId = new Map(feats.map((f) => [f.id, f]));
      for (const [i, item] of args.items.entries()) {
        if (novelMax > 0 && item.chapter > novelMax) {
          throw new Error(`第${i + 1}条章号 ${item.chapter} 超过小说已写章数 ${novelMax}，整批未写入`);
        }
        if (item.featureId != null) {
          const f = byId.get(item.featureId);
          if (!f || f.mapId !== args.mapId) {
            throw new Error(`第${i + 1}条地点 id=${item.featureId} 不存在或不属于这张地图，整批未写入`);
          }
        } else if (item.x == null || item.y == null) {
          throw new Error(`第${i + 1}条既没给 featureId 也没给 x/y 坐标，整批未写入`);
        }
      }
      for (const item of args.items) {
        const f = item.featureId != null ? byId.get(item.featureId) : undefined;
        const values = {
          mapId: args.mapId, chapter: item.chapter, character: item.character,
          featureId: item.featureId, featureName: f?.name ?? "",
          x: item.x ?? f?.x ?? 0, y: item.y ?? f?.y ?? 0, note: item.note,
        };
        const existing = await db.select().from(schema.chapterPoints)
          .where(eq(schema.chapterPoints.mapId, args.mapId));
        const prev = existing.find((p) => p.chapter === item.chapter && p.character === item.character);
        if (prev) {
          await db.update(schema.chapterPoints).set(values)
            .where(eq(schema.chapterPoints.id, prev.id));
        } else {
          await db.insert(schema.chapterPoints).values(values);
        }
      }
      ctx.invalidateQueries();
      return { written: args.items.length };
    },
  }),

  // ---- 沙盒元素批量 ----
  bulkAddSandboxElements: defineAction({
    description: "批量往沙盒地图摆元素（一次最多500个）：mode=append 追加、mode=replace 先清空可编辑层再摆。SVG 构图素材标 materialKind=svg、地点图素材标 place，归属校验整批执行，混库整批拒绝。底图构图层（九宫格散布锚点）不受影响。",
    request: z.object({
      sandboxId: z.number().int().positive(),
      mode: z.enum(["append", "replace"]).default("append"),
      items: z.array(sandboxElementItem).min(1).max(500),
    }),
    response: z.object({ written: z.number(), totalElements: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const [sandbox] = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.id, args.sandboxId));
      if (!sandbox) throw new Error("这张沙盒地图不存在");
      for (const [i, item] of args.items.entries()) {
        if (!isSandboxMaterial(item.materialKind, item.material)) {
          throw new Error(`第${i + 1}条素材「${item.material}」不属于 ${item.materialKind} 库（svg=沙盒构图素材、place=地点图素材，先 listMapMaterials 查），整批未写入`);
        }
      }
      if (args.mode === "replace") {
        await db.delete(schema.sandboxElements)
          .where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      }
      for (let i = 0; i < args.items.length; i += 50) {
        await db.insert(schema.sandboxElements).values(
          args.items.slice(i, i + 50).map((item) => ({
            sandboxId: args.sandboxId, material: item.material,
            materialKind: item.materialKind, name: item.name,
            x: item.x, y: item.y, scale: item.scale,
          })),
        );
      }
      const all = await db.select({ id: schema.sandboxElements.id })
        .from(schema.sandboxElements).where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      ctx.invalidateQueries();
      return { written: args.items.length, totalElements: all.length };
    },
  }),

  bulkDeleteSandboxElements: defineAction({
    description: "批量删除沙盒地图可编辑元素（一次最多500个 id）。返回实际删除数与不存在的 id；底图构图层不受影响。",
    request: z.object({ ids: z.array(z.number().int().positive()).min(1).max(500) }),
    response: z.object({ deleted: z.number(), missing: z.array(z.number()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ids = [...new Set(args.ids)];
      const rows = await db.select({ id: schema.sandboxElements.id })
        .from(schema.sandboxElements).where(inArray(schema.sandboxElements.id, ids));
      const found = new Set(rows.map((r) => r.id));
      await db.delete(schema.sandboxElements).where(inArray(schema.sandboxElements.id, ids));
      ctx.invalidateQueries();
      return { deleted: rows.length, missing: ids.filter((id) => !found.has(id)) };
    },
  }),
} satisfies ActionsModule;

// ---- 指南正文（与仓库 AI-GUIDE.md 同源维护，改一处同步另一处）----
const AI_GUIDE_TEXT = [
  "小说素材空间：书架管多本书，每本书自包含（条目+图片登记+世界地图+沙盒）。",
  "数据模型：books 一行一本书；entities 一行一条记录，kind 分模块——",
  "character 人物、七图鉴 artifact_atlas/technique_atlas/plant_atlas/talisman_atlas/",
  "pill_atlas/inheritance_atlas/sect_atlas、chapter 章节（正文 data.content、章号 data.no、",
  "字数 data.words）、markdown_doc 设定/大纲/伏笔/时间线文档（body=含标题的完整 Markdown，",
  "data.module=setting/outline/foreshadow/timeline）、material 素材、review 审稿、",
  "publish 发布、inspiration 跨书灵感池（bookId=null）、writing_prompt 写作提示词（bookId=null）。",
  "图片统一登记在 images 表，记录只存 imageId 编号，本体在 blobs；新图走 uploadBookImage",
  "按分类压缩到保留档（封面/地图宽800、人物/图鉴/素材宽320），不留原图。",
  "世界地图：maps/map_features（地点三态 lit去过/rumor听闻/dark未知）/chapter_points/",
  "chapter_links/feature_state_changes，沙盒 sandbox_maps/sandbox_elements。",
  "查数据省 token 顺序：listBooks → getBookOverview → listEntitiesLite/searchAtlas → getEntity；",
  "getBook 是全量转储，只在真需要全书时用。全部接口清单调 apiCatalog。",
].join("\n");

const AI_WORKFLOWS: { task: string; steps: string[] }[] = [
  {
    task: "写/改一章正文",
    steps: [
      "getBookOverview 看章节清单与章号；listWritingPrompts 查对应写作要点",
      "改设定先读 markdown_doc 文档（listEntitiesLite kinds=[markdown_doc] 定位，getEntity 读全文）",
      "writeChapter 写正文（新建给 no、改已有给 id），字数自动统计、改前存版本",
      "写完同步地图：writeChapterState 整章写人物位置与地点三态（章号不超已写章数）",
      "图鉴新登场条目用 bulkUpsertEntities 更新 status=已登场",
    ],
  },
  {
    task: "批量加人物/图鉴/素材",
    steps: [
      "searchAtlas 或 listEntitiesLite 先查重名",
      "bulkUpsertEntities 一次传全部（按 kind+title 判重，重跑幂等）",
      "配图：generateImage 生成 → 页面压缩或 uploadBookImage 登记 → 条目存 imageId",
    ],
  },
  {
    task: "摆地图地点（单次或批量）",
    steps: [
      "listMapMaterials 查可用地点图 key；getMap 看现有地点坐标避重叠",
      "单个用 createFeature，多个用 bulkCreateFeatures（整批校验）",
      "改名/挪位/改三态用 bulkUpdateFeatures 部分更新；删用 bulkDeleteFeatures",
      "路线连线 bulkCreateChapterLinks；人物位置 bulkSetChapterPositions 或 writeChapterState",
    ],
  },
  {
    task: "沙盒构图（辅助生成相片地图）",
    steps: [
      "getSandboxMaps 看沙盒；listMapMaterials 查 svg/place 两库 key",
      "bulkAddSandboxElements 摆元素（svg 画地貌、place 摆地点，标 materialKind）",
      "页面导出干净构图整图，拿去生成相片地图；删元素 bulkDeleteSandboxElements",
    ],
  },
  {
    task: "导出/导入/复制/验收",
    steps: [
      "页面书架 ⋯ 菜单：导出整本书（v2 分层 zip）、复制一本、导入书包、完整性对照",
      "重复导入不拦截：书名后加递增数字成新的一本，本体独立、零交叉",
      "验收用 compareBooks：不一致项、共用编号与共享本体都应为 0",
    ],
  },
  {
    task: "删除",
    steps: [
      "删书 deleteBook（整书全表一次清，含地图/沙盒/备份/图片登记）",
      "删条目 deleteEntity 单条、bulkDeleteEntities 批量（删章连带批注版本补章号）",
      "只是隐藏用 setArchived/bulkSetArchived，不要真删",
    ],
  },
];

const AI_RULES: string[] = [
  "原书是命根子：复制/导入/导出测试用副本，原书只读；删改前先确认 bookId",
  "相片地图只用地点图素材+人物图，SVG 构图素材绝不进相片地图；沙盒两种都能摆但标归属",
  "设定/大纲/伏笔/时间线是 Markdown 文档（kind=markdown_doc），不要用旧 kind 新建",
  "updateEntity 全字段覆盖：改前 getEntity 读原值，只改要改的字段再整条传回",
  "图片只存 imageId 编号不存链接；新图走 uploadBookImage 压缩登记，不留原图",
  "批量接口整批校验：一条不合法整批拒绝，按报错改完重跑即可（幂等）",
  "地图章号不得超过小说已写章数；地点三态只进不退（未知→听闻→去过）",
  "查数据先轻后重：getBookOverview/listEntitiesLite/searchAtlas，不要动不动 getBook 全量",
];
