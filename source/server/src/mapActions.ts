// 世界地图接口（2026-12-21 由世界地图试验空间整套合并进小说素材空间，试验空间保留不动）。
// 地图归属到书（maps.bookId）；《金丹遗府》首次打开时载入从试验空间迁移的地点数据
// （37 个地点、主世界九宫格），其余书建一张空白主世界。
// 章节进度与小说正文章数绑定：进度条上限=本书实际写到的最大章号，不再预置第 10/20 章；
// 写地图章节状态时章号不得超过小说已写章数。人物位置按章记录，进度条拉到第 N 章显示
// 截至该章的最新位置与路线；人物在秘境等其他地图时前端自动切图，离开后切回继续连线。
// API 分工：getMaps/createMap/getMap/getMapTimeline 地图与跨图时间线；
// createFeature/updateFeature/deleteFeature 地点；
// createChapter/deleteChapter/getChapterRoute/writeChapterState 章节（整章校验后一次写入，
// 三态只进不退 未知→听闻→去过）；setChapterCharacterPosition/deleteChapterCharacterPosition/
// createChapterLink/updateChapterLink/deleteChapterLink 人物与带顺序号的连线；
// getMaterialUsage/recordMaterialUse 地点图/人物图素材常用排序；
// getSnapshot/saveSnapshotCell 已保存快照图读写（兼容备份/导出，页面不再单设沙盒快照入口）；
// 沙盒地图 getSandboxMaps/createSandboxMap/renameSandboxMap/deleteSandboxMap/
// getSandboxMap/saveSandboxMap/saveSandboxCompositionCell：底图构图层（原快照九宫格）
// + 可编辑元素层（SVG 构图素材与地点图素材都能摆，元素标归属类型）；
// createBackup/addBackupSnapshotImage/addBackupCompositionImage/listBackups/getBackup/
// restoreBackup/deleteBackup 按新数据模型（相片地图+沙盒地图）的版本化备份；
// migrateSnapshotToSandboxAndRefreshBackups 一次性把快照迁入沙盒、删测试沙盒、
// 建新模型备份并删旧备份（幂等标记，跑过不重复）。
// 素材归属铁律（materialOwnership 注册表，服务端校验落点）：相片地图只用
// 地点图素材+人物图，SVG 构图素材绝不进相片地图；沙盒两种都能放但标明归属。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { asc, desc, eq, and } from "drizzle-orm";
import * as schema from "./schema";
import {
  isFigureKey, isPlaceMarkerKey, isSandboxMaterial, materialOwnershipManifest,
} from "./materialOwnership";
import { buildWorldComposition, type WorldComposition } from "./worldComposition";

const stateEnum = z.enum(["lit", "rumor", "dark"]);
type State = z.infer<typeof stateEnum>;
const RANK: Record<State, number> = { dark: 0, rumor: 1, lit: 2 };
const STATE_LABEL: Record<State, string> = { dark: "未知", rumor: "听闻", lit: "去过" };

const featureSchema = z.object({
  id: z.number(), mapId: z.number(), material: z.string(), name: z.string(),
  x: z.number(), y: z.number(), scale: z.number(), flip: z.boolean(),
  state: stateEnum, chapter: z.number(), faction: z.string(), note: z.string(), zOrder: z.number(),
});
const mapSchema = z.object({
  id: z.number(), bookId: z.number(), name: z.string(),
  kind: z.enum(["world", "secret", "upper", "custom"]),
  description: z.string(), featureCount: z.number(),
});
const pointSchema = z.object({
  id: z.number(), mapId: z.number(), chapter: z.number(), character: z.string(),
  featureId: z.number().nullable(), featureName: z.string(),
  x: z.number(), y: z.number(), note: z.string(),
});
const changeSchema = z.object({
  id: z.number(), mapId: z.number(), chapter: z.number(), featureId: z.number(), state: stateEnum,
});
const chapterSchema = z.object({
  id: z.number(), mapId: z.number(), chapter: z.number(), title: z.string(), note: z.string(),
});
const linkSchema = z.object({
  id: z.number(), mapId: z.number(), chapter: z.number(),
  fromFeatureId: z.number(), toFeatureId: z.number(),
  fromName: z.string(), toName: z.string(), label: z.string(), color: z.string(),
});

type Row = typeof schema.mapFeatures.$inferSelect;
type MapRow = typeof schema.maps.$inferSelect;
type PointRow = typeof schema.chapterPoints.$inferSelect;
type ChangeRow = typeof schema.featureStateChanges.$inferSelect;
type ChapterRow = typeof schema.mapChapters.$inferSelect;
type LinkRow = typeof schema.chapterLinks.$inferSelect;

function toFeature(r: Row): z.infer<typeof featureSchema> {
  return { id: r.id, mapId: r.mapId, material: r.material, name: r.name, x: r.x, y: r.y,
    scale: r.scale, flip: r.flip === 1, state: r.state, chapter: r.chapter,
    faction: r.faction, note: r.note, zOrder: r.zOrder };
}
function toPoint(r: PointRow): z.infer<typeof pointSchema> {
  return { id: r.id, mapId: r.mapId, chapter: r.chapter, character: r.character,
    featureId: r.featureId, featureName: r.featureName, x: r.x, y: r.y, note: r.note };
}
function toChange(r: ChangeRow): z.infer<typeof changeSchema> {
  return { id: r.id, mapId: r.mapId, chapter: r.chapter, featureId: r.featureId, state: r.state };
}
function toChapter(r: ChapterRow): z.infer<typeof chapterSchema> {
  return { id: r.id, mapId: r.mapId, chapter: r.chapter, title: r.title, note: r.note };
}
function toLink(r: LinkRow): z.infer<typeof linkSchema> {
  return { id: r.id, mapId: r.mapId, chapter: r.chapter, fromFeatureId: r.fromFeatureId,
    toFeatureId: r.toFeatureId, fromName: r.fromName, toName: r.toName, label: r.label, color: r.color ?? "#c8452c" };
}

/* ---------- 沙盒地图：底图构图层 + 可编辑元素层 ---------- */
type SandboxRow = typeof schema.sandboxMaps.$inferSelect;
type SandboxElementRow = typeof schema.sandboxElements.$inferSelect;

const sandboxElementSchema = z.object({
  id: z.number(), sandboxId: z.number(), material: z.string(),
  materialKind: z.enum(["svg", "place"]), name: z.string(),
  x: z.number(), y: z.number(), scale: z.number(),
});
const compositionSummarySchema = z.object({
  kind: z.string(),
  bounds: z.object({ x0: z.number(), y0: z.number(), x1: z.number(), y1: z.number() }).nullable(),
  cells: z.array(z.object({ key: z.string(), name: z.string(), x: z.number(), y: z.number() })),
  counts: z.object({
    cells: z.number(), scatter: z.number(), anchors: z.number(), snapshotImages: z.number(),
  }),
  snapshotSavedAt: z.string(),
  migratedAt: z.string(),
});
const sandboxSchema = z.object({
  id: z.number(), bookId: z.number(), name: z.string(),
  baseKind: z.enum(["blank", "world9"]), sourceMapId: z.number().nullable(),
  elementCount: z.number(),
  composition: compositionSummarySchema,
  compositionSavedAt: z.string(),
});

function parseComposition(raw: string): Partial<WorldComposition> {
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === "object" ? (v as Partial<WorldComposition>) : {};
  } catch {
    return {};
  }
}
function compositionSummary(row: SandboxRow): z.infer<typeof compositionSummarySchema> {
  const c = parseComposition(row.composition);
  return {
    kind: typeof c.kind === "string" ? c.kind : row.baseKind,
    bounds: c.bounds ?? null,
    cells: Array.isArray(c.cells)
      ? c.cells.map((cell) => ({ key: cell.key, name: cell.name, x: cell.x, y: cell.y }))
      : [],
    counts: {
      cells: c.counts?.cells ?? (Array.isArray(c.cells) ? c.cells.length : 0),
      scatter: c.counts?.scatter ?? (Array.isArray(c.scatter) ? c.scatter.length : 0),
      anchors: c.counts?.anchors ?? (Array.isArray(c.anchors) ? c.anchors.length : 0),
      snapshotImages: c.counts?.snapshotImages ?? (c.snapshot?.images?.length ?? 0),
    },
    snapshotSavedAt: c.snapshot?.savedAt ?? "",
    migratedAt: c.migratedAt ?? "",
  };
}
function toSandbox(row: SandboxRow, elementCount: number): z.infer<typeof sandboxSchema> {
  return {
    id: row.id, bookId: row.bookId, name: row.name, baseKind: row.baseKind,
    sourceMapId: row.sourceMapId, elementCount,
    composition: compositionSummary(row),
    compositionSavedAt: row.compositionSavedAt?.toISOString() ?? "",
  };
}
function toSandboxElement(e: SandboxElementRow): z.infer<typeof sandboxElementSchema> {
  return {
    id: e.id, sandboxId: e.sandboxId, material: e.material,
    materialKind: e.materialKind, name: e.name, x: e.x, y: e.y, scale: e.scale,
  };
}
/** 沙盒构图图（刷新后保存的干净构图分格图）blob key：world9 九格，blank 单张。 */
function compositionKey(sandboxId: number, index: number): string {
  return `sandbox-${sandboxId}-composition-cell-${index}`;
}
function compositionCellCount(row: SandboxRow): number {
  return row.baseKind === "world9" ? 9 : 1;
}
async function loadSandbox(ctx: Ctx, sandboxId: number): Promise<SandboxRow> {
  const rows = await ctx.db<typeof schema>().select().from(schema.sandboxMaps)
    .where(eq(schema.sandboxMaps.id, sandboxId)).limit(1);
  const row = rows[0];
  if (!row) throw new Error(`沙盒地图 ${sandboxId} 不存在，请先用 getSandboxMaps 看现有沙盒清单`);
  return row;
}

/** 基础三态（不含逐章变化记录）：与客户端 effectiveState 同一套规则。 */
function baseState(f: Row, chapter: number): State {
  if (f.state === "dark") return chapter >= f.chapter ? "lit" : "dark";
  if (f.state === "rumor") return chapter >= f.chapter ? "rumor" : "dark";
  return chapter >= f.chapter ? "lit" : "rumor";
}
/** 第 chapter 章的真实认知：基础状态与逐章变化取更靠前者（状态只进不退）。 */
function effState(f: Row, changes: ChangeRow[], chapter: number): State {
  let s = baseState(f, chapter);
  for (const c of changes) {
    if (c.featureId === f.id && c.chapter <= chapter && RANK[c.state] > RANK[s]) s = c.state;
  }
  return s;
}

// 迁移初始数据：2026-12-21 从世界地图试验空间现存数据原样复制（地点取自《金丹遗府》素材圣经（已点亮：青崖镇/沈家坞/青石坊市/落霞小秘境/奴役营地；
// 只闻其名：玄衡山/沧澜海/归墟眼/万族王庭/葬剑原/听潮城）。地形区域是试验构图，全部可在界面里拖动修改。
type Seed = Partial<Row> & { material: string };
const SEED: Seed[] = [
 {
  "material": "wave",
  "name": "沧澜海",
  "x": 5750.0,
  "y": 2450.0,
  "scale": 0.9,
  "state": "rumor",
  "chapter": 8,
  "faction": "鲛人",
  "note": "鲛人歌声与潮汐之地，只闻其名。",
  "zOrder": 8
 },
 {
  "material": "pine",
  "name": "青崖松林",
  "x": 1850.0,
  "y": 1750.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "青崖一带的松林，沈家猎户与药农的活路。",
  "zOrder": 8
 },
 {
  "material": "deadtree",
  "name": "归墟灰雾枯林",
  "x": 3300.0,
  "y": 1350.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 15,
  "faction": "归墟教",
  "note": "灰雾不散，枯木无叶。奴役营地就藏在这里。",
  "zOrder": 8
 },
 {
  "material": "grass",
  "name": "南麓草原",
  "x": 1500.0,
  "y": 2550.0,
  "scale": 0.9,
  "state": "rumor",
  "chapter": 12,
  "faction": "",
  "note": "商队南下的必经之路，传闻有散修集市。",
  "zOrder": 8
 },
 {
  "material": "stoneforest",
  "name": "",
  "x": 0.0,
  "y": 0.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "",
  "zOrder": 10
 },
 {
  "material": "peach",
  "name": "沈家桃林",
  "x": 2320.0,
  "y": 2280.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 2,
  "faction": "",
  "note": "沈小满最喜欢的地方，花开时满坡粉白。",
  "zOrder": 8
 },
 {
  "material": "marsh",
  "name": "听潮沼泽",
  "x": 4620.0,
  "y": 2550.0,
  "scale": 0.9,
  "state": "rumor",
  "chapter": 14,
  "faction": "",
  "note": "靠海的沼泽，芦苇比人高，夜里能听见潮声。",
  "zOrder": 8
 },
 {
  "material": "hill",
  "name": "中部丘陵",
  "x": 1500.0,
  "y": 1400.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 6,
  "faction": "",
  "note": "青石坊市往东的丘陵带，散修与商队混杂。",
  "zOrder": 8
 },
 {
  "material": "bamboo",
  "name": "青竹坞",
  "x": 1900.0,
  "y": 2450.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 4,
  "faction": "",
  "note": "竹林深处有药婆婆的药庐。",
  "zOrder": 8
 },
 {
  "material": "mountain",
  "name": "",
  "x": 0.0,
  "y": 0.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "",
  "zOrder": 10
 },
 {
  "material": "riverbend",
  "name": "青水河",
  "x": 2750.0,
  "y": 2150.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 3,
  "faction": "",
  "note": "从北境雪山发源，穿过青石坊市，最终汇入沧澜海。",
  "zOrder": 8
 },
 {
  "material": "hill",
  "name": "青崖官道",
  "x": 2370.0,
  "y": 1960.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 5,
  "faction": "",
  "note": "青崖镇到青石坊市的官道，玄衡宗的告示就贴在沿途听风墙上。",
  "zOrder": 8
 },
 {
  "material": "town",
  "name": "青崖镇",
  "x": 2150.0,
  "y": 2050.0,
  "scale": 1.25,
  "state": "lit",
  "chapter": 1,
  "faction": "青崖沈氏",
  "note": "沈临渊的家乡。筑基家族沈氏坐镇，玄衡宗统御领域的极边缘。",
  "zOrder": 10
 },
 {
  "material": "village",
  "name": "沈家坞",
  "x": 2020.0,
  "y": 2190.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 2,
  "faction": "青崖沈氏",
  "note": "沈家聚居的坞堡，族长沈鹤年筑基后期即家族天花板。",
  "zOrder": 10
 },
 {
  "material": "town",
  "name": "青石坊市",
  "x": 2580.0,
  "y": 2010.0,
  "scale": 1.05,
  "state": "lit",
  "chapter": 5,
  "faction": "万宝楼",
  "note": "听风墙张贴玄衡宗告示：政令、战报、秘境开启、通缉悬赏。",
  "zOrder": 10
 },
 {
  "material": "secret",
  "name": "落霞小秘境",
  "x": 2820.0,
  "y": 1800.0,
  "scale": 1.15,
  "state": "lit",
  "chapter": 9,
  "faction": "",
  "note": "残塔机缘所在。秘境规则：基层级……出来接受盘查，层层嵌套。",
  "zOrder": 10
 },
 {
  "material": "camp",
  "name": "归墟教奴役营地",
  "x": 3350.0,
  "y": 1620.0,
  "scale": 1.2,
  "state": "lit",
  "chapter": 15,
  "faction": "归墟教",
  "note": "沈临渊被掳至此。魔修在做一件大事，他只是棋子。",
  "zOrder": 10
 },
 {
  "material": "waterfall",
  "name": "落霞瀑",
  "x": 2930.0,
  "y": 1700.0,
  "scale": 0.9,
  "state": "lit",
  "chapter": 9,
  "faction": "",
  "note": "秘境入口附近的瀑布，晚霞时整条水带泛红。",
  "zOrder": 9
 },
 {
  "material": "cliff",
  "name": "断剑崖",
  "x": 2700.0,
  "y": 1680.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 8,
  "faction": "",
  "note": "崖壁上有前人剑痕，沈临渊在此悟过剑。",
  "zOrder": 9
 },
 {
  "material": "cave",
  "name": "",
  "x": 2378.0,
  "y": 1833.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "",
  "zOrder": 10
 },
 {
  "material": "sect",
  "name": "玄衡山",
  "x": 3000.0,
  "y": 420.0,
  "scale": 1.35,
  "state": "rumor",
  "chapter": 4,
  "faction": "玄衡宗",
  "note": "大宗门山门。弟子见识与资源远超边缘家族，只闻其名。",
  "zOrder": 10
 },
 {
  "material": "port",
  "name": "",
  "x": 4433.0,
  "y": 2171.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "",
  "zOrder": 10
 },
 {
  "material": "rift",
  "name": "归墟眼",
  "x": 6600.0,
  "y": -1250.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 12,
  "faction": "归墟教",
  "note": "传闻中的归墟眼，魔修大事的核心。真假混杂，夸大滞后。",
  "zOrder": 10
 },
 {
  "material": "city",
  "name": "万族王庭",
  "x": 1550.0,
  "y": 4250.0,
  "scale": 1.3,
  "state": "rumor",
  "chapter": 11,
  "faction": "",
  "note": "万族王庭，坐落在南疆十万大山之中，距宗门中心约 360 万公里（传闻）。羽民的高空城邦据说在其上空。",
  "zOrder": 10
 },
 {
  "material": "ruin",
  "name": "葬剑原",
  "x": 5200.0,
  "y": -2150.0,
  "scale": 1.3,
  "state": "rumor",
  "chapter": 13,
  "faction": "",
  "note": "传闻上古剑修葬剑之地，散修贺三年轻时去过。",
  "zOrder": 10
 },
 {
  "material": "pass",
  "name": "",
  "x": 2833.0,
  "y": 968.0,
  "scale": 1.0,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "",
  "zOrder": 10
 },
 {
  "material": "snowpeak",
  "name": "北境雪原",
  "x": 2000.0,
  "y": -1500.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 9,
  "faction": "",
  "note": "雪山山脉以北的高原，冰湖与针叶林。主角只从听风墙与商队口中听过。",
  "zOrder": 10
 },
 {
  "material": "dune",
  "name": "西陲大漠",
  "x": -1900.0,
  "y": 1750.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 11,
  "faction": "",
  "note": "石林以西黄沙与峡谷，绿洲是西行商路的命门。只闻其名。",
  "zOrder": 10
 },
 {
  "material": "wave",
  "name": "沧澜外海",
  "x": 6500.0,
  "y": 1500.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 7,
  "faction": "鲛人",
  "note": "听潮城以东的外海，岛屿与礁滩，鲛人歌声的来处。只闻其名。",
  "zOrder": 10
 },
 {
  "material": "mountain",
  "name": "南疆十万大山",
  "x": 2650.0,
  "y": 4750.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 11,
  "faction": "",
  "note": "万族王庭所在的十万大山，向南渐入大漠。只闻其名。",
  "zOrder": 10
 },
 {
  "material": "glacier",
  "name": "极北冰原",
  "x": -2000.0,
  "y": -1500.0,
  "scale": 1.4,
  "state": "dark",
  "chapter": 999,
  "faction": "",
  "note": "越往西北越冷，冰封山脉与冻湖。主角连听都没听说过。",
  "zOrder": 10
 },
 {
  "material": "fogsea",
  "name": "神秘之地",
  "x": 6000.0,
  "y": -2350.0,
  "scale": 1.4,
  "state": "rumor",
  "chapter": 12,
  "faction": "",
  "note": "雾海、空间裂隙、归墟眼与葬剑原所在的神秘之地，只闻其名。",
  "zOrder": 10
 },
 {
  "material": "fogsea",
  "name": "雾海",
  "x": 5050.0,
  "y": -850.0,
  "scale": 0.9,
  "state": "rumor",
  "chapter": 12,
  "faction": "",
  "note": "终年不散的雾海，进去的人很少出来。",
  "zOrder": 8
 },
 {
  "material": "hill",
  "name": "西陲高原",
  "x": -2650.0,
  "y": 600.0,
  "scale": 1.3,
  "state": "rumor",
  "chapter": 11,
  "faction": "",
  "note": "西陲高原与大漠北缘，越往西越干旱。",
  "zOrder": 8
 },
 {
  "material": "hill",
  "name": "玄苍内陆",
  "x": 950.0,
  "y": 850.0,
  "scale": 1.3,
  "state": "lit",
  "chapter": 1,
  "faction": "",
  "note": "玄苍内陆东偏，主角不在世界中心，青崖一带只是中央格东南一小片。",
  "zOrder": 8
 },
 {
  "material": "sect",
  "name": "玄天圣境",
  "x": -2050.0,
  "y": 4550.0,
  "scale": 1.5,
  "state": "rumor",
  "chapter": 19,
  "faction": "",
  "note": "修仙圣地，在西南极远内陆深处，与主角之间隔着大漠和十万大山。只作传说听闻。",
  "zOrder": 10
 },
 {
  "material": "wave",
  "name": "无尽海域",
  "x": 6000.0,
  "y": 4500.0,
  "scale": 1.4,
  "state": "dark",
  "chapter": 999,
  "faction": "",
  "note": "沧澜海向南展开的无尽海域，极大。主角连听都没听说过。",
  "zOrder": 10
 }
];

// 当前只预置主世界。秘境与上层骨架已清理；以后进秘境或飞升时用 createMap 新建，
// 切换地图功能保留。章节不再预置：进度条与小说正文章数绑定（写到第几章就能拉到第几章）。
const MAIN_MAP = { name: "主世界", kind: "world" as const,
  description: "九宫格世界地图：相片版 + SVG 快照工作台。" };

async function ensureSeed(ctx: Ctx, bookId: number): Promise<void> {
  const db = ctx.db<typeof schema>();
  const existingMaps = await db.select().from(schema.maps)
    .where(eq(schema.maps.bookId, bookId)).limit(1);
  if (existingMaps.length > 0) return;
  const bookRows = await db.select().from(schema.books).where(eq(schema.books.id, bookId)).limit(1);
  const isJindan = (bookRows[0]?.title ?? "").includes("金丹遗府");
  const [map] = await db.insert(schema.maps).values({ ...MAIN_MAP, bookId }).returning();
  if (!map) throw new Error("主世界地图创建失败");
  if (isJindan) {
    await db.insert(schema.mapFeatures).values(SEED.map((s) => ({ ...s, mapId: map.id })));
  }
}

async function ensureChapter(ctx: Ctx, mapId: number, chapter: number): Promise<ChapterRow> {
  const db = ctx.db<typeof schema>();
  const rows = await db.select().from(schema.mapChapters)
    .where(and(eq(schema.mapChapters.mapId, mapId), eq(schema.mapChapters.chapter, chapter))).limit(1);
  if (rows[0]) return rows[0];
  const [row] = await db.insert(schema.mapChapters).values({ mapId, chapter }).returning();
  if (!row) throw new Error(`第 ${chapter} 章创建失败`);
  return row;
}

async function loadMap(ctx: Ctx, mapId: number): Promise<MapRow> {
  const rows = await ctx.db<typeof schema>().select().from(schema.maps).where(eq(schema.maps.id, mapId)).limit(1);
  const map = rows[0];
  if (!map) throw new Error(`地图 ${mapId} 不存在，请先用 getMaps 看现有地图清单`);
  return map;
}

/** 本书小说正文实际写到的最大章号（entities kind=chapter 的 data.no）；没写章节时为 0。
 *  地图章节进度条上限与它绑定。 */
async function novelMaxChapter(ctx: Ctx, bookId: number): Promise<number> {
  const rows = await ctx.db<typeof schema>().select({ data: schema.entities.data })
    .from(schema.entities)
    .where(and(eq(schema.entities.bookId, bookId), eq(schema.entities.kind, "chapter")));
  let max = 0;
  for (const r of rows) {
    try {
      const no = (JSON.parse(r.data) as { no?: unknown }).no;
      if (typeof no === "number" && Number.isFinite(no)) max = Math.max(max, no);
    } catch { /* data 不是 JSON 时忽略 */ }
  }
  return max;
}

/** 地图章节号必须落在小说已写章数内（进度条与小说绑定，旧预置章号不再合法）。 */
async function assertChapterWithinNovel(ctx: Ctx, map: MapRow, chapter: number): Promise<void> {
  const max = await novelMaxChapter(ctx, map.bookId);
  if (max === 0) {
    throw new Error("小说正文还没有章节，地图章节进度无从绑定：先写出第 1 章，再写地图状态");
  }
  if (chapter > max) {
    throw new Error(`小说只写到第 ${max} 章，地图状态不能写到第 ${chapter} 章（章节进度与小说章数绑定）`);
  }
}

// 新建地点用：缺失字段给默认值。
const editable = {
  mapId: z.number().int().positive().default(1),
  material: z.string().min(1).max(40),
  name: z.string().max(60).default(""),
  x: z.number().min(-4500).max(8500).default(0),
  y: z.number().min(-3500).max(6500).default(0),
  scale: z.number().min(0.2).max(4).default(1),
  flip: z.boolean().default(false),
  state: stateEnum.default("lit"),
  chapter: z.number().int().min(1).max(999).default(1),
  faction: z.string().max(60).default(""),
  note: z.string().max(1000).default(""),
  zOrder: z.number().int().min(0).max(99).default(10),
};

// 部分更新用：每个字段都可缺省且【绝不带默认值】。
// 根因记录（2026-12-21）：旧写法 z.object(editable).partial() 中，Zod 的 .partial()
// 只把字段变可选，字段上的 .default() 仍会在缺失时注入默认值——拖动只传 {x,y} 时
// name/faction/note 被默认空串覆盖（名字消失），改名只传表单字段时 x/y 被默认 0 覆盖
// （地点跳到 0,0）。部分更新必须用这份无默认值 schema，只更新实际传入的字段。
const editablePatch = {
  material: z.string().min(1).max(40).optional(),
  name: z.string().max(60).optional(),
  x: z.number().min(-4500).max(8500).optional(),
  y: z.number().min(-3500).max(6500).optional(),
  scale: z.number().min(0.2).max(4).optional(),
  flip: z.boolean().optional(),
  state: stateEnum.optional(),
  chapter: z.number().int().min(1).max(999).optional(),
  faction: z.string().max(60).optional(),
  note: z.string().max(1000).optional(),
  zOrder: z.number().int().min(0).max(99).optional(),
};

function snapshotKey(mapId: number, index: number): string {
  return mapId === 1 ? `snapshot-cell-${index}` : `snapshot-${mapId}-cell-${index}`;
}
function snapshotCellCount(map: MapRow): number {
  return map.kind === "world" ? 9 : 1;
}

interface BackupSnapshotInput { mapId: number; index: number; image: string }
interface BackupSnapshotReference { mapId: number; index: number; blobKey: string }
interface BackupCompositionReference { sandboxId: number; index: number; blobKey: string }

/**
 * 生成一份版本化备份（新数据模型 v3，2026-12-22）：相片地图全表（地图/地点/
 * 三态/章节/人物位置/连线）+ 沙盒地图全表（底图构图层 composition 含九格散布
 * 锚点 + 可编辑元素含素材归属）+ 素材归属清单 + 快照图/构图图副本。
 * 恢复只动地图与沙盒表，绝不误伤章节正文/Markdown 文档/人物图鉴/图片登记。
 * 手动备份由客户端送来图片副本；服务端调用时先尝试把现有图复制成备份专属
 * blob，复制不到才保留原引用留底（删备份时不误删原图）。
 */
async function createBackupRecord(ctx: Ctx, args: {
  bookId: number;
  label: string;
  clientManifest: Record<string, unknown>;
  snapshotImages?: BackupSnapshotInput[];
  snapshotReferences?: BackupSnapshotReference[];
  compositionReferences?: BackupCompositionReference[];
}): Promise<{ id: number; createdAt: string; manifest: string }> {
  const db = ctx.db<typeof schema>();
  const maps = await db.select().from(schema.maps)
    .where(eq(schema.maps.bookId, args.bookId)).orderBy(asc(schema.maps.id));
  const mapIds = new Set(maps.map((m) => m.id));
  const features = (await db.select().from(schema.mapFeatures).orderBy(asc(schema.mapFeatures.id)))
    .filter((f) => mapIds.has(f.mapId));
  const chapters = (await db.select().from(schema.mapChapters)
    .orderBy(asc(schema.mapChapters.mapId), asc(schema.mapChapters.chapter)))
    .filter((c) => mapIds.has(c.mapId));
  const points = (await db.select().from(schema.chapterPoints)
    .orderBy(asc(schema.chapterPoints.mapId), asc(schema.chapterPoints.chapter), asc(schema.chapterPoints.id)))
    .filter((pt) => mapIds.has(pt.mapId));
  const links = (await db.select().from(schema.chapterLinks)
    .orderBy(asc(schema.chapterLinks.mapId), asc(schema.chapterLinks.chapter), asc(schema.chapterLinks.id)))
    .filter((l) => mapIds.has(l.mapId));
  const changes = (await db.select().from(schema.featureStateChanges).orderBy(asc(schema.featureStateChanges.id)))
    .filter((c) => mapIds.has(c.mapId));
  const snapshotMeta = (await db.select().from(schema.mapSnapshot))
    .filter((sm) => mapIds.has(sm.mapId));
  const sandboxRows = await db.select().from(schema.sandboxMaps)
    .where(eq(schema.sandboxMaps.bookId, args.bookId)).orderBy(asc(schema.sandboxMaps.id));
  const sandboxIds = new Set(sandboxRows.map((sb) => sb.id));
  const sandboxElements = (await db.select().from(schema.sandboxElements)
    .orderBy(asc(schema.sandboxElements.sandboxId), asc(schema.sandboxElements.id)))
    .filter((e) => sandboxIds.has(e.sandboxId));
  const ownership = materialOwnershipManifest();
  let compositionScatter = 0;
  let compositionAnchors = 0;
  let compositionCells = 0;
  const sandboxPayload = sandboxRows.map((sb) => {
    const summary = compositionSummary(sb);
    compositionScatter += summary.counts.scatter;
    compositionAnchors += summary.counts.anchors;
    compositionCells += summary.counts.cells;
    return {
      id: sb.id, bookId: sb.bookId, name: sb.name, baseKind: sb.baseKind,
      sourceMapId: sb.sourceMapId, composition: parseComposition(sb.composition),
      compositionSavedAt: sb.compositionSavedAt?.toISOString() ?? "",
      elements: sandboxElements.filter((e) => e.sandboxId === sb.id).map(toSandboxElement),
    };
  });
  const client = args.clientManifest;
  const snapshotInputCount = (args.snapshotImages?.length ?? 0) + (args.snapshotReferences?.length ?? 0);
  const compositionInputCount = args.compositionReferences?.length ?? 0;
  const now = new Date();
  const manifest = {
    version: 3,
    model: "photo-map+sandbox-v3",
    createdAt: now.toISOString(),
    counts: {
      maps: maps.length, features: features.length, chapters: chapters.length,
      chapterPoints: points.length, chapterLinks: links.length,
      stateChanges: changes.length, snapshotImages: snapshotInputCount,
      sandboxes: sandboxRows.length, sandboxElements: sandboxElements.length,
      compositionCells, compositionScatter, compositionAnchors,
      compositionImages: compositionInputCount,
      placeMarkers: ownership.counts.placeMarkers,
      sandboxSvgMaterials: ownership.counts.sandboxSvg,
      figureMarkers: ownership.counts.figures,
      aiImages: Array.isArray(client.aiImages) ? client.aiImages.length : 0,
    },
    checklist: [
      "相片地图：全部地图、地点与三态、逐章三态变化、章节人物位置与连线",
      "沙盒地图：每张沙盒的底图构图层（九宫格散布/边界锚点/原快照图引用）与可编辑元素（标素材归属）",
      "素材归属清单：地点图素材、沙盒构图 SVG 素材、人物图素材及落点规则",
      "快照图与沙盒构图图副本（刷新保存的干净构图分格图）",
      "AI 生成图片引用清单（地形相片/地点图/人物图）",
      "方案说明与距离设定摘要、备份清单与数量校验（本 manifest）",
      "恢复只动地图与沙盒表，不误伤章节正文、Markdown 文档、人物图鉴与图片登记",
    ],
    mapNames: maps.map((m) => m.name),
    sandboxNames: sandboxRows.map((sb) => sb.name),
    chapterList: chapters.map((c) => c.chapter),
    maxHeroChapter: points.filter((pt) => pt.character === "hero")
      .reduce((m, pt) => Math.max(m, pt.chapter), 0),
  };
  const [row] = await db.insert(schema.mapBackups).values({
    bookId: args.bookId, label: args.label, manifest: JSON.stringify(manifest), payload: "{}", createdAt: now,
  }).returning();
  if (!row) throw new Error("备份失败");
  const storedImages: BackupSnapshotReference[] = [];
  for (const img of args.snapshotImages ?? []) {
    const key = `backup-${row.id}-map${img.mapId}-cell-${img.index}`;
    const b64 = img.image.replace(/^data:image\/\w+;base64,/, "");
    await ctx.blobs.put(key, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
      { contentType: "image/jpeg" });
    storedImages.push({ mapId: img.mapId, index: img.index, blobKey: key });
  }
  for (const ref of args.snapshotReferences ?? []) {
    const key = `backup-${row.id}-map${ref.mapId}-cell-${ref.index}`;
    try {
      const url = await ctx.blobs.getUrl(ref.blobKey);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`快照读取失败 ${res.status}`);
      await ctx.blobs.put(key, await res.arrayBuffer(), { contentType: "image/jpeg" });
      storedImages.push({ mapId: ref.mapId, index: ref.index, blobKey: key });
    } catch {
      // 服务端拿不到图片字节时保留原快照引用；删除备份时不会误删原快照。
      storedImages.push(ref);
    }
  }
  const storedCompositionImages: BackupCompositionReference[] = [];
  for (const ref of args.compositionReferences ?? []) {
    const key = `backup-${row.id}-sandbox${ref.sandboxId}-cell-${ref.index}`;
    try {
      const url = await ctx.blobs.getUrl(ref.blobKey);
      const res = await fetch(url);
      if (!res.ok) throw new Error(`构图图读取失败 ${res.status}`);
      await ctx.blobs.put(key, await res.arrayBuffer(), { contentType: "image/jpeg" });
      storedCompositionImages.push({ sandboxId: ref.sandboxId, index: ref.index, blobKey: key });
    } catch {
      storedCompositionImages.push(ref);
    }
  }
  const payload = {
    version: 3, backupId: row.id, createdAt: now.toISOString(), manifest,
    bookId: args.bookId,
    maps: maps.map((m) => ({ id: m.id, bookId: m.bookId, name: m.name, kind: m.kind, description: m.description })),
    features: features.map((f) => ({ ...toFeature(f) })),
    chapters: chapters.map(toChapter),
    chapterPoints: points.map(toPoint),
    chapterLinks: links.map(toLink),
    stateChanges: changes.map(toChange),
    snapshotMeta: snapshotMeta.map((sm) => ({ id: sm.id, mapId: sm.mapId, savedAt: sm.savedAt.toISOString() })),
    snapshotImages: storedImages,
    sandboxMaps: sandboxPayload,
    compositionImages: storedCompositionImages,
    materialOwnership: ownership,
    clientManifest: client,
  };
  await db.update(schema.mapBackups).set({ payload: JSON.stringify(payload) })
    .where(eq(schema.mapBackups.id, row.id));
  ctx.invalidateQueries();
  return { id: row.id, createdAt: now.toISOString(), manifest: JSON.stringify(manifest) };
}

export const mapActions = {
  getMaps: defineAction({
    description: "读取一本书的地图清单及每张地图的地点数量（首次打开自动载入主世界；《金丹遗府》另有落霞秘境图，相片底图+8个地点相片）。参数：bookId。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ maps: z.array(mapSchema) }),
    async handler(ctx, args) {
      await ensureSeed(ctx, args.bookId);
      const db = ctx.db<typeof schema>();
      const maps = await db.select().from(schema.maps)
        .where(eq(schema.maps.bookId, args.bookId)).orderBy(asc(schema.maps.id));
      const feats = await db.select({ mapId: schema.mapFeatures.mapId }).from(schema.mapFeatures);
      return { maps: maps.map((m) => ({ id: m.id, bookId: m.bookId, name: m.name, kind: m.kind, description: m.description,
        featureCount: feats.filter((f) => f.mapId === m.id).length })) };
    },
  }),

  createMap: defineAction({
    description: "新建一张地图（秘境/上层世界/自定义），独立地点、章节、人物位置、连线与快照，返回新地图。",
    request: z.object({
      bookId: z.number().int().positive().default(1),
      name: z.string().trim().min(1).max(60),
      kind: z.enum(["world", "secret", "upper", "custom"]).default("custom"),
      description: z.string().max(300).default(""),
    }),
    response: z.object({ map: mapSchema }),
    async handler(ctx, args) {
      await ensureSeed(ctx, args.bookId);
      const [row] = await ctx.db<typeof schema>().insert(schema.maps).values(args).returning();
      if (!row) throw new Error("新建地图失败");
      ctx.invalidateQueries();
      return { map: { id: row.id, bookId: row.bookId, name: row.name, kind: row.kind, description: row.description, featureCount: 0 } };
    },
  }),

  getMap: defineAction({
    description: "读取一张地图的全部数据：地点、现有章节、每章人物位置与连线、三态逐章变化记录。",
    request: z.object({ mapId: z.number().int().positive().default(1) }),
    response: z.object({
      map: mapSchema, features: z.array(featureSchema),
      chapters: z.array(chapterSchema), chapterPoints: z.array(pointSchema),
      chapterLinks: z.array(linkSchema), stateChanges: z.array(changeSchema),
    }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      const features = await db.select().from(schema.mapFeatures)
        .where(eq(schema.mapFeatures.mapId, args.mapId))
        .orderBy(asc(schema.mapFeatures.zOrder), asc(schema.mapFeatures.id));
      const points = await db.select().from(schema.chapterPoints)
        .where(eq(schema.chapterPoints.mapId, args.mapId))
        .orderBy(asc(schema.chapterPoints.chapter), asc(schema.chapterPoints.id));
      const changes = await db.select().from(schema.featureStateChanges)
        .where(eq(schema.featureStateChanges.mapId, args.mapId))
        .orderBy(asc(schema.featureStateChanges.chapter), asc(schema.featureStateChanges.id));
      const chapters = await db.select().from(schema.mapChapters)
        .where(eq(schema.mapChapters.mapId, args.mapId))
        .orderBy(asc(schema.mapChapters.chapter));
      const links = await db.select().from(schema.chapterLinks)
        .where(eq(schema.chapterLinks.mapId, args.mapId))
        .orderBy(asc(schema.chapterLinks.chapter), asc(schema.chapterLinks.id));
      return {
        map: { id: map.id, bookId: map.bookId, name: map.name, kind: map.kind, description: map.description, featureCount: features.length },
        features: features.map(toFeature), chapters: chapters.map(toChapter),
        chapterPoints: points.map(toPoint), chapterLinks: links.map(toLink),
        stateChanges: changes.map(toChange),
      };
    },
  }),

  getChapterRoute: defineAction({
    description: "读取现有章节、全部人物位置与连线；指定章节时只返回该章快照里的人物位置和连线（不沿用上一章）。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999).optional(),
    }),
    response: z.object({
      chapters: z.array(chapterSchema),
      points: z.array(pointSchema), links: z.array(linkSchema),
      positions: z.array(z.object({ character: z.string(), chapter: z.number(),
        featureName: z.string(), x: z.number(), y: z.number() })),
      maxChapter: z.number(),
    }),
    async handler(ctx, args) {
      await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      const chapters = await db.select().from(schema.mapChapters)
        .where(eq(schema.mapChapters.mapId, args.mapId)).orderBy(asc(schema.mapChapters.chapter));
      const points = await db.select().from(schema.chapterPoints)
        .where(eq(schema.chapterPoints.mapId, args.mapId))
        .orderBy(asc(schema.chapterPoints.chapter), asc(schema.chapterPoints.id));
      const links = await db.select().from(schema.chapterLinks)
        .where(eq(schema.chapterLinks.mapId, args.mapId))
        .orderBy(asc(schema.chapterLinks.chapter), asc(schema.chapterLinks.id));
      const maxChapter = chapters.reduce((m, c) => Math.max(m, c.chapter), 0);
      const at = args.chapter ?? maxChapter;
      return {
        chapters: chapters.map(toChapter),
        points: points.map(toPoint), links: links.map(toLink),
        positions: points.filter((pt) => pt.chapter === at && pt.featureName !== "__deleted__").map((pt) => ({
          character: pt.character, chapter: pt.chapter,
          featureName: pt.featureName, x: pt.x, y: pt.y })),
        maxChapter,
      };
    },
  }),

  writeChapterState: defineAction({
    description: "整章一次写入地图状态（主角位置/同伴位置/地点三态变化）：章号不得超过小说已写章数（进度条与小说绑定），先全量校验地点存在且属于该地图、三态只进不退，校验不过整章不写；主角进秘境就写到秘境地图、离开写回主世界，进度条会自动切图。成功返回核对结果。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
      heroFeatureId: z.number().int().positive().optional(),
      heroNote: z.string().max(500).default(""),
      companions: z.array(z.object({
        character: z.string().min(1).max(30),
        featureId: z.number().int().positive(),
        note: z.string().max(500).default(""),
      })).max(10).default([]),
      stateChanges: z.array(z.object({
        featureId: z.number().int().positive(), state: stateEnum,
      })).max(50).default([]),
    }),
    response: z.object({
      ok: z.boolean(), mapId: z.number(), chapter: z.number(),
      hero: z.object({ featureName: z.string(), x: z.number(), y: z.number() }).nullable(),
      appliedStateChanges: z.array(z.object({ featureName: z.string(), from: z.string(), to: z.string() })),
      checks: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      if (!args.heroFeatureId && args.companions.length === 0 && args.stateChanges.length === 0) {
        throw new Error("这一章什么都没写：至少给主角位置、同伴位置或一处三态变化");
      }
      const features = await db.select().from(schema.mapFeatures)
        .where(eq(schema.mapFeatures.mapId, args.mapId));
      const byId = new Map(features.map((f) => [f.id, f]));
      const needFeature = (id: number, who: string): Row => {
        const f = byId.get(id);
        if (!f) throw new Error(`${who}指向的地点 id=${id} 不存在或不属于地图「${map.name}」，整章未写入`);
        return f;
      };
      await assertChapterWithinNovel(ctx, map, args.chapter);
      const checks: string[] = [`地图「${map.name}」存在`, `第 ${args.chapter} 章（在小说已写章数内）`];
      let heroFeature: Row | null = null;
      if (args.heroFeatureId) {
        heroFeature = needFeature(args.heroFeatureId, "主角位置");
        checks.push(`主角位置「${heroFeature.name}」存在`);
      }
      const companionRows = args.companions.map((c) => {
        if (c.character === "hero") throw new Error("同伴里不能再写 hero，主角位置用 heroFeatureId，整章未写入");
        const f = needFeature(c.featureId, `同伴 ${c.character} 位置`);
        checks.push(`同伴 ${c.character} 位置「${f.name}」存在`);
        return { ...c, feature: f };
      });
      // 三态只进不退：新状态必须高于上一章认知，且不与之后已记录的变化冲突。
      const changes = await db.select().from(schema.featureStateChanges)
        .where(eq(schema.featureStateChanges.mapId, args.mapId));
      const applied: { featureName: string; from: string; to: string }[] = [];
      const changeRows: { feature: Row; state: State }[] = [];
      const seen = new Set<number>();
      for (const sc of args.stateChanges) {
        if (seen.has(sc.featureId)) throw new Error(`地点 id=${sc.featureId} 在同一章写了两次三态变化，整章未写入`);
        seen.add(sc.featureId);
        const f = needFeature(sc.featureId, "三态变化");
        const before = effState(f, changes, args.chapter - 1);
        const sameChapter = changes.find((c) => c.featureId === f.id && c.chapter === args.chapter);
        if (RANK[sc.state] <= RANK[before]) {
          throw new Error(`三态倒退：「${f.name}」第 ${args.chapter - 1} 章已是${STATE_LABEL[before]}，不能写成${STATE_LABEL[sc.state]}（只进不退），整章未写入`);
        }
        if (!sameChapter && RANK[effState(f, changes, args.chapter)] >= RANK[sc.state]) {
          throw new Error(`三态重复：「${f.name}」第 ${args.chapter} 章已是${STATE_LABEL[effState(f, changes, args.chapter)]}，无需再写${STATE_LABEL[sc.state]}，整章未写入`);
        }
        const future = changes.filter((c) => c.featureId === f.id && c.chapter > args.chapter && RANK[c.state] < RANK[sc.state]);
        if (future.length > 0) {
          throw new Error(`三态冲突：「${f.name}」之后第 ${future[0]?.chapter} 章已记录为${STATE_LABEL[future[0]?.state ?? "dark"]}，低于本次${STATE_LABEL[sc.state]}，整章未写入`);
        }
        applied.push({ featureName: f.name, from: STATE_LABEL[before], to: STATE_LABEL[sc.state] });
        changeRows.push({ feature: f, state: sc.state });
        checks.push(`「${f.name}」${STATE_LABEL[before]}→${STATE_LABEL[sc.state]}（只进不退 ✓）`);
      }
      // 全部校验通过，整章一起写入；章节不存在时自动建章（空章节也合法）。
      await ensureChapter(ctx, args.mapId, args.chapter);
      const upsertPoint = async (character: string, f: Row, note: string) => {
        await db.delete(schema.chapterPoints).where(and(
          eq(schema.chapterPoints.mapId, args.mapId),
          eq(schema.chapterPoints.chapter, args.chapter),
          eq(schema.chapterPoints.character, character)));
        await db.insert(schema.chapterPoints).values({
          mapId: args.mapId, chapter: args.chapter, character,
          featureId: f.id, featureName: f.name, x: f.x, y: f.y, note });
      };
      if (heroFeature) await upsertPoint("hero", heroFeature, args.heroNote);
      for (const c of companionRows) await upsertPoint(c.character, c.feature, c.note);
      for (const cr of changeRows) {
        await db.delete(schema.featureStateChanges).where(and(
          eq(schema.featureStateChanges.mapId, args.mapId),
          eq(schema.featureStateChanges.chapter, args.chapter),
          eq(schema.featureStateChanges.featureId, cr.feature.id)));
        await db.insert(schema.featureStateChanges).values({
          mapId: args.mapId, chapter: args.chapter, featureId: cr.feature.id, state: cr.state });
      }
      ctx.invalidateQueries();
      return {
        ok: true, mapId: args.mapId, chapter: args.chapter,
        hero: heroFeature ? { featureName: heroFeature.name, x: heroFeature.x, y: heroFeature.y } : null,
        appliedStateChanges: applied, checks,
      };
    },
  }),

  getMapTimeline: defineAction({
    description: "跨地图章节时间线：本书全部地图的人物位置与连线、地点坐标索引、小说已写最大章号。前端进度条据此在秘境/主世界间自动切图并画截至该章的路线。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({
      novelMaxChapter: z.number(),
      maps: z.array(mapSchema),
      points: z.array(pointSchema),
      links: z.array(linkSchema),
      features: z.array(z.object({
        id: z.number(), mapId: z.number(), name: z.string(), x: z.number(), y: z.number(),
      })),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx, args.bookId);
      const db = ctx.db<typeof schema>();
      const maps = await db.select().from(schema.maps)
        .where(eq(schema.maps.bookId, args.bookId)).orderBy(asc(schema.maps.id));
      const mapIds = new Set(maps.map((m) => m.id));
      const feats = (await db.select().from(schema.mapFeatures).orderBy(asc(schema.mapFeatures.id)))
        .filter((f) => mapIds.has(f.mapId));
      const points = (await db.select().from(schema.chapterPoints)
        .orderBy(asc(schema.chapterPoints.chapter), asc(schema.chapterPoints.id)))
        .filter((pt) => mapIds.has(pt.mapId));
      const links = (await db.select().from(schema.chapterLinks)
        .orderBy(asc(schema.chapterLinks.chapter), asc(schema.chapterLinks.id)))
        .filter((l) => mapIds.has(l.mapId));
      return {
        novelMaxChapter: await novelMaxChapter(ctx, args.bookId),
        maps: maps.map((m) => ({ id: m.id, bookId: m.bookId, name: m.name, kind: m.kind,
          description: m.description, featureCount: feats.filter((f) => f.mapId === m.id).length })),
        points: points.map(toPoint),
        links: links.map(toLink),
        features: feats.map((f) => ({ id: f.id, mapId: f.mapId, name: f.name, x: f.x, y: f.y })),
      };
    },
  }),

  getMaterialUsage: defineAction({
    description: "读取地点图/人物图素材使用记录（次数+最近使用时间），浮窗里常用与最近用的排前面。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ usage: z.array(z.object({
      kind: z.enum(["place", "figure"]), materialKey: z.string(),
      useCount: z.number(), lastUsedAt: z.string(),
    })) }),
    async handler(ctx, args) {
      const rows = await ctx.db<typeof schema>().select().from(schema.mapMaterialUsage)
        .where(eq(schema.mapMaterialUsage.bookId, args.bookId));
      return { usage: rows.map((r) => ({ kind: r.kind, materialKey: r.materialKey,
        useCount: r.useCount, lastUsedAt: r.lastUsedAt.toISOString() })) };
    },
  }),

  recordMaterialUse: defineAction({
    description: "记录一次地点图/人物图素材使用（拖放到相片地图成功后调用），供浮窗常用/最近排序。素材归属校验：kind=place 只能是地点图素材、kind=figure 只能是人物图，SVG 构图素材不进相片地图。",
    request: z.object({
      bookId: z.number().int().positive().default(1),
      kind: z.enum(["place", "figure"]),
      materialKey: z.string().min(1).max(60),
    }),
    response: z.object({ ok: z.boolean(), useCount: z.number() }),
    async handler(ctx, args) {
      if (args.kind === "place" && !isPlaceMarkerKey(args.materialKey)) {
        throw new Error(`「${args.materialKey}」不是地点图素材：相片地图只用地点图（透明地点标记）+人物图，SVG 构图素材只能进沙盒地图`);
      }
      if (args.kind === "figure" && !isFigureKey(args.materialKey)) {
        throw new Error(`「${args.materialKey}」不是人物图素材：人物层只有沈临渊/陈枣/娇娇`);
      }
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.mapMaterialUsage).where(and(
        eq(schema.mapMaterialUsage.bookId, args.bookId),
        eq(schema.mapMaterialUsage.kind, args.kind),
        eq(schema.mapMaterialUsage.materialKey, args.materialKey))).limit(1);
      const now = new Date();
      if (rows[0]) {
        const useCount = rows[0].useCount + 1;
        await db.update(schema.mapMaterialUsage)
          .set({ useCount, lastUsedAt: now })
          .where(eq(schema.mapMaterialUsage.id, rows[0].id));
        ctx.invalidateQueries();
        return { ok: true, useCount };
      }
      await db.insert(schema.mapMaterialUsage).values({ ...args, useCount: 1, lastUsedAt: now });
      ctx.invalidateQueries();
      return { ok: true, useCount: 1 };
    },
  }),

  cleanupLegacyMapChapters: defineAction({
    description: "一次性清理旧预置地图章节（第 10/20 章空章节）：只删没有人物位置、连线、三态变化的空行，幂等；章节进度改与小说正文章数绑定。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ ok: z.boolean(), deleted: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const maps = await db.select().from(schema.maps)
        .where(eq(schema.maps.bookId, args.bookId));
      let deleted = 0;
      for (const map of maps) {
        for (const chapter of [10, 20]) {
          const points = await db.select({ id: schema.chapterPoints.id }).from(schema.chapterPoints)
            .where(and(eq(schema.chapterPoints.mapId, map.id), eq(schema.chapterPoints.chapter, chapter))).limit(1);
          const links = await db.select({ id: schema.chapterLinks.id }).from(schema.chapterLinks)
            .where(and(eq(schema.chapterLinks.mapId, map.id), eq(schema.chapterLinks.chapter, chapter))).limit(1);
          const changes = await db.select({ id: schema.featureStateChanges.id }).from(schema.featureStateChanges)
            .where(and(eq(schema.featureStateChanges.mapId, map.id), eq(schema.featureStateChanges.chapter, chapter))).limit(1);
          if (points.length === 0 && links.length === 0 && changes.length === 0) {
            const rows = await db.delete(schema.mapChapters)
              .where(and(eq(schema.mapChapters.mapId, map.id), eq(schema.mapChapters.chapter, chapter)))
              .returning({ id: schema.mapChapters.id });
            deleted += rows.length;
          }
        }
      }
      if (deleted > 0) ctx.invalidateQueries();
      return { ok: true, deleted };
    },
  }),

  repairWipedFeatureNames: defineAction({
    description: "一次性修复旧 bug 抹掉的地点名字：《金丹遗府》主世界按迁移种子顺序核对素材类型，名字被清空的地点恢复原名/势力/备注/重要度/状态（保留用户拖动后的坐标），坐标被打回 0,0 的恢复原坐标。幂等，跑过不重复。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ ok: z.boolean(), repaired: z.array(z.string()) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const marker = await db.select().from(schema.entities).where(and(
        eq(schema.entities.bookId, args.bookId),
        eq(schema.entities.kind, "map_repair_marker"))).limit(1);
      if (marker.length > 0) return { ok: true, repaired: [] };
      const bookRows = await db.select().from(schema.books).where(eq(schema.books.id, args.bookId)).limit(1);
      const repaired: string[] = [];
      if ((bookRows[0]?.title ?? "").includes("金丹遗府")) {
        const maps = await db.select().from(schema.maps).where(and(
          eq(schema.maps.bookId, args.bookId), eq(schema.maps.kind, "world")));
        for (const map of maps) {
          const feats = await db.select().from(schema.mapFeatures)
            .where(eq(schema.mapFeatures.mapId, map.id)).orderBy(asc(schema.mapFeatures.id));
          // 迁移种子按顺序插入，前 37 个地点与 SEED 一一对应；素材类型对不上就跳过，绝不乱改。
          for (let i = 0; i < Math.min(feats.length, SEED.length); i++) {
            const f = feats[i]; const seed = SEED[i];
            if (!f || !seed || f.material !== seed.material) continue;
            const patch: Partial<Row> = {};
            if (f.name === "" && seed.name) {
              patch.name = seed.name;
              if (f.faction === "" && seed.faction) patch.faction = seed.faction;
              if (f.note === "" && seed.note) patch.note = seed.note;
              if (f.scale === 1 && seed.scale && seed.scale !== 1) patch.scale = seed.scale;
              if (seed.state && f.state !== seed.state) patch.state = seed.state;
              if (seed.chapter && f.chapter === 1 && seed.chapter !== 1) patch.chapter = seed.chapter;
            }
            if (f.x === 0 && f.y === 0 && (seed.x || seed.y)) {
              patch.x = seed.x ?? 0; patch.y = seed.y ?? 0;
            }
            if (Object.keys(patch).length > 0) {
              await db.update(schema.mapFeatures).set(patch)
                .where(eq(schema.mapFeatures.id, f.id));
              repaired.push(patch.name ?? f.name ?? seed.name ?? String(f.id));
            }
          }
        }
      }
      await db.insert(schema.entities).values({
        bookId: args.bookId, kind: "map_repair_marker", title: "地点名字修复已执行",
        category: "", status: "", body: repaired.join("、"), tags: "", sortOrder: 0,
        data: "{}", imageKey: null,
      });
      if (repaired.length > 0) ctx.invalidateQueries();
      return { ok: true, repaired };
    },
  }),

  createChapter: defineAction({
    description: "在指定地图登记一个章节（章号不得超过小说已写章数，进度条与小说绑定，不再预置空章节）；已存在则直接返回现有章节。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
      title: z.string().max(80).default(""),
      note: z.string().max(500).default(""),
    }),
    response: z.object({ chapter: chapterSchema, created: z.boolean() }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      await assertChapterWithinNovel(ctx, map, args.chapter);
      const db = ctx.db<typeof schema>();
      const existing = await db.select().from(schema.mapChapters)
        .where(and(eq(schema.mapChapters.mapId, args.mapId), eq(schema.mapChapters.chapter, args.chapter)))
        .limit(1);
      if (existing[0]) return { chapter: toChapter(existing[0]), created: false };
      const [row] = await db.insert(schema.mapChapters).values(args).returning();
      if (!row) throw new Error("新增章节失败");
      ctx.invalidateQueries();
      return { chapter: toChapter(row), created: true };
    },
  }),

  deleteChapter: defineAction({
    description: "删除指定地图的一个章节及其人物位置、连线和该章三态变化；地点本身不删。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
    }),
    response: z.object({ ok: z.boolean(), deletedPoints: z.number(), deletedLinks: z.number() }),
    async handler(ctx, args) {
      await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      const points = await db.select({ id: schema.chapterPoints.id }).from(schema.chapterPoints)
        .where(and(eq(schema.chapterPoints.mapId, args.mapId), eq(schema.chapterPoints.chapter, args.chapter)));
      const links = await db.select({ id: schema.chapterLinks.id }).from(schema.chapterLinks)
        .where(and(eq(schema.chapterLinks.mapId, args.mapId), eq(schema.chapterLinks.chapter, args.chapter)));
      await db.delete(schema.chapterPoints)
        .where(and(eq(schema.chapterPoints.mapId, args.mapId), eq(schema.chapterPoints.chapter, args.chapter)));
      await db.delete(schema.chapterLinks)
        .where(and(eq(schema.chapterLinks.mapId, args.mapId), eq(schema.chapterLinks.chapter, args.chapter)));
      await db.delete(schema.featureStateChanges)
        .where(and(eq(schema.featureStateChanges.mapId, args.mapId), eq(schema.featureStateChanges.chapter, args.chapter)));
      await db.delete(schema.mapChapters)
        .where(and(eq(schema.mapChapters.mapId, args.mapId), eq(schema.mapChapters.chapter, args.chapter)));
      ctx.invalidateQueries();
      return { ok: true, deletedPoints: points.length, deletedLinks: links.length };
    },
  }),

  setChapterCharacterPosition: defineAction({
    description: "把某位人物放到某章的指定地点，或拖到任意坐标；章节不存在时自动建章，地点必须属于该地图。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
      character: z.enum(["hero", "chenzao", "jiaojiao"]),
      featureId: z.number().int().positive().nullable().default(null),
      x: z.number().min(-4500).max(8500).optional(),
      y: z.number().min(-3500).max(6500).optional(),
      note: z.string().max(500).default(""),
    }),
    response: z.object({ point: pointSchema }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      await assertChapterWithinNovel(ctx, map, args.chapter);
      const db = ctx.db<typeof schema>();
      let feature: Row | null = null;
      if (args.featureId) {
        const rows = await db.select().from(schema.mapFeatures)
          .where(and(eq(schema.mapFeatures.id, args.featureId), eq(schema.mapFeatures.mapId, args.mapId)))
          .limit(1);
        feature = rows[0] ?? null;
        if (!feature) throw new Error(`地点 id=${args.featureId} 不存在或不属于地图「${map.name}」，人物位置未写入`);
      } else if (args.x === undefined || args.y === undefined) {
        throw new Error("人物位置未写入：请选一个地点，或给出拖动后的坐标");
      }
      await ensureChapter(ctx, args.mapId, args.chapter);
      await db.delete(schema.chapterPoints).where(and(
        eq(schema.chapterPoints.mapId, args.mapId),
        eq(schema.chapterPoints.chapter, args.chapter),
        eq(schema.chapterPoints.character, args.character)));
      const [row] = await db.insert(schema.chapterPoints).values({
        mapId: args.mapId, chapter: args.chapter, character: args.character,
        featureId: feature?.id ?? null,
        featureName: feature?.name ?? "手动位置",
        x: feature?.x ?? args.x ?? 0, y: feature?.y ?? args.y ?? 0, note: args.note,
      }).returning();
      if (!row) throw new Error("人物位置保存失败");
      ctx.invalidateQueries();
      return { point: toPoint(row) };
    },
  }),

  deleteChapterCharacterPosition: defineAction({
    description: "删除某位人物小人：从该章起不再显示（写一条隐藏标记，之前章节的位置不受影响；重新放置即可恢复）。Alt+点击小人走这个接口。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
      character: z.enum(["hero", "chenzao", "jiaojiao"]),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      await assertChapterWithinNovel(ctx, map, args.chapter);
      const db = ctx.db<typeof schema>();
      await ensureChapter(ctx, args.mapId, args.chapter);
      await db.delete(schema.chapterPoints).where(and(
        eq(schema.chapterPoints.mapId, args.mapId),
        eq(schema.chapterPoints.chapter, args.chapter),
        eq(schema.chapterPoints.character, args.character)));
      await db.insert(schema.chapterPoints).values({
        mapId: args.mapId, chapter: args.chapter, character: args.character,
        featureId: null, featureName: "__deleted__", x: 0, y: 0, note: "Alt+点击删除小人",
      });
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createChapterLink: defineAction({
    description: "在某章的两个地点之间手动连一条带顺序号的虚线（表示主角行程的第几段）；章号不得超过小说已写章数，两端必须不同且属于该地图，重复连线不重复创建。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      chapter: z.number().int().min(1).max(999),
      fromFeatureId: z.number().int().positive(),
      toFeatureId: z.number().int().positive(),
      label: z.string().max(80).default(""),
      color: z.string().max(20).default("#c8452c"),
    }),
    response: z.object({ link: linkSchema, created: z.boolean() }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      await assertChapterWithinNovel(ctx, map, args.chapter);
      if (args.fromFeatureId === args.toFeatureId) throw new Error("连线两端不能是同一个地点");
      const db = ctx.db<typeof schema>();
      const feats = await db.select().from(schema.mapFeatures)
        .where(eq(schema.mapFeatures.mapId, args.mapId));
      const from = feats.find((f) => f.id === args.fromFeatureId);
      const to = feats.find((f) => f.id === args.toFeatureId);
      if (!from || !to) throw new Error(`连线地点不存在或不属于地图「${map.name}」，连线未创建`);
      await ensureChapter(ctx, args.mapId, args.chapter);
      const existing = await db.select().from(schema.chapterLinks)
        .where(and(eq(schema.chapterLinks.mapId, args.mapId), eq(schema.chapterLinks.chapter, args.chapter)));
      const dup = existing.find((l) =>
        (l.fromFeatureId === from.id && l.toFeatureId === to.id) ||
        (l.fromFeatureId === to.id && l.toFeatureId === from.id));
      if (dup) return { link: toLink(dup), created: false };
      const [row] = await db.insert(schema.chapterLinks).values({
        mapId: args.mapId, chapter: args.chapter,
        fromFeatureId: from.id, toFeatureId: to.id,
        fromName: from.name, toName: to.name, label: args.label, color: args.color,
      }).returning();
      if (!row) throw new Error("连线创建失败");
      ctx.invalidateQueries();
      return { link: toLink(row), created: true };
    },
  }),

  deleteChapterLink: defineAction({
    description: "删除一条章节手动连线；章节和地点保留。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      await ctx.db<typeof schema>().delete(schema.chapterLinks)
        .where(eq(schema.chapterLinks.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  updateChapterLink: defineAction({
    description: "编辑一条章节连线的信息（所属章节、线上的数字/文字 label、颜色 color）；章节不得超过小说已写章数。顺序号按章节与创建先后自动排，label 非空时线上显示 label。",
    request: z.object({
      id: z.number().int().positive(),
      chapter: z.number().int().min(1).max(999).optional(),
      label: z.string().max(80).optional(),
      color: z.string().max(20).optional(),
    }),
    response: z.object({ link: linkSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.chapterLinks)
        .where(eq(schema.chapterLinks.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("这条连线不存在，可能已被删除");
      if (args.chapter !== undefined && args.chapter !== row.chapter) {
        const map = await loadMap(ctx, row.mapId);
        await assertChapterWithinNovel(ctx, map, args.chapter);
        await ensureChapter(ctx, row.mapId, args.chapter);
      }
      const [updated] = await db.update(schema.chapterLinks).set({
        ...(args.chapter !== undefined ? { chapter: args.chapter } : {}),
        ...(args.label !== undefined ? { label: args.label } : {}),
        ...(args.color !== undefined ? { color: args.color } : {}),
      }).where(eq(schema.chapterLinks.id, args.id)).returning();
      if (!updated) throw new Error("连线保存失败");
      ctx.invalidateQueries();
      return { link: toLink(updated) };
    },
  }),

  createFeature: defineAction({
    description: "在指定相片地图上新建一个地点并返回。material 只能是地点图素材 key（透明地点标记，含落霞福地专用 luoxia-camp/luoxia-gorge/luoxia-herb/luoxia-beastforest/luoxia-swordwall/luoxia-tower/luoxia-fruitcliff/luoxia-river，其余见地点图浮窗）；SVG 沙盒构图素材（小山丘/高山/松树等）绝不进相片地图，服务端会拒绝。参数：mapId、material、name 中文名、x/y 世界坐标（秘境图 0–4000×0–3000）、scale 大小、flip 镜像、state 三态 lit/rumor/dark、chapter 达到该状态的章号、faction 势力、note 备注、zOrder 层级。",
    request: z.object(editable),
    response: z.object({ feature: featureSchema }),
    async handler(ctx, args) {
      await loadMap(ctx, args.mapId);
      if (!isPlaceMarkerKey(args.material)) {
        throw new Error(`「${args.material}」不是地点图素材：相片地图只用地点图（透明地点标记）+人物图，SVG 构图素材只能摆进沙盒地图，地点未创建`);
      }
      const { flip, ...rest } = args;
      const [row] = await ctx.db<typeof schema>().insert(schema.mapFeatures)
        .values({ ...rest, flip: flip ? 1 : 0 }).returning();
      if (!row) throw new Error("新建要素失败");
      ctx.invalidateQueries();
      return { feature: toFeature(row) };
    },
  }),

  updateFeature: defineAction({
    description: "部分更新地图地点：只更新 patch 里实际传入的字段，其余字段原样保留（拖动只传 x/y 不丢名字，改名只传表单字段不丢坐标）。patch.material 若要换素材只能换成地点图素材（存量区域名地点保持原素材不变可以）；SVG 构图素材不进相片地图。返回合并后的完整记录。",
    request: z.object({ id: z.number().int().positive(), patch: z.object(editablePatch) }),
    response: z.object({ feature: featureSchema }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (args.patch.material !== undefined && !isPlaceMarkerKey(args.patch.material)) {
        const existing = await db.select().from(schema.mapFeatures)
          .where(eq(schema.mapFeatures.id, args.id)).limit(1);
        if (!existing[0] || existing[0].material !== args.patch.material) {
          throw new Error(`「${args.patch.material}」不是地点图素材：相片地图只用地点图（透明地点标记）+人物图，SVG 构图素材只能摆进沙盒地图，地点未更新`);
        }
      }
      const { flip, ...rest } = args.patch;
      const values: Partial<Row> = {};
      for (const [k, v] of Object.entries(rest)) {
        if (v !== undefined) (values as Record<string, unknown>)[k] = v;
      }
      if (flip !== undefined) values.flip = flip ? 1 : 0;
      if (Object.keys(values).length === 0) throw new Error("没有要更新的字段");
      const [row] = await db.update(schema.mapFeatures).set(values)
        .where(eq(schema.mapFeatures.id, args.id)).returning();
      if (!row) throw new Error("要素不存在，可能已被删除");
      ctx.invalidateQueries();
      return { feature: toFeature(row) };
    },
  }),

  deleteFeature: defineAction({
    description: "从地图数据层删除一个地点，并删除连到它的章节连线。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const links = await db.select().from(schema.chapterLinks);
      for (const link of links) {
        if (link.fromFeatureId === args.id || link.toFeatureId === args.id) {
          await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.id, link.id));
        }
      }
      await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.id, args.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  resetMap: defineAction({
    description: "把一张地图恢复为初始状态（《金丹遗府》主世界恢复迁移初始地点，其余地图清空地点与章节；章节进度与小说章数绑定，不预置空章节）。",
    request: z.object({ mapId: z.number().int().positive().default(1) }),
    response: z.object({ features: z.array(featureSchema) }),
    async handler(ctx, args) {
      await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, args.mapId));
      await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, args.mapId));
      await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, args.mapId));
      await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, args.mapId));
      await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, args.mapId));
      const owner = await loadMap(ctx, args.mapId);
      const bookRows = await db.select().from(schema.books).where(eq(schema.books.id, owner.bookId)).limit(1);
      if (owner.kind === "world" && (bookRows[0]?.title ?? "").includes("金丹遗府")) {
        await db.insert(schema.mapFeatures).values(SEED.map((s) => ({ ...s, mapId: args.mapId })));
      }
      const rows = await db.select().from(schema.mapFeatures)
        .where(eq(schema.mapFeatures.mapId, args.mapId))
        .orderBy(asc(schema.mapFeatures.zOrder), asc(schema.mapFeatures.id));
      ctx.invalidateQueries();
      return { features: rows.map(toFeature) };
    },
  }),

  getSnapshot: defineAction({
    description: "读取一张地图已保存的快照图片地址与保存时间（主世界九格、秘境单张；沙盒快照已并入沙盒地图，这里只供备份/导出留底与兼容读取）；没有保存过时 urls 为空。参数：mapId。",
    request: z.object({ mapId: z.number().int().positive().default(1) }),
    response: z.object({ urls: z.array(z.string()), savedAt: z.string() }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      const rows = await ctx.db<typeof schema>().select().from(schema.mapSnapshot)
        .where(eq(schema.mapSnapshot.mapId, args.mapId)).limit(1);
      const row = rows[0];
      if (!row) return { urls: [], savedAt: "" };
      const urls: string[] = [];
      for (let i = 0; i < snapshotCellCount(map); i++) urls.push(await ctx.blobs.getUrl(snapshotKey(args.mapId, i)));
      return { urls, savedAt: row.savedAt.toISOString() };
    },
  }),

  saveSnapshotCell: defineAction({
    description: "逐格保存快照图片到服务端（覆盖该地图上一版同格，备份恢复写回走这里）；最后一格保存时更新保存时间。沙盒构图图保存走 saveSandboxCompositionCell。",
    request: z.object({
      mapId: z.number().int().positive().default(1),
      index: z.number().int().min(0).max(8),
      total: z.number().int().min(1).max(9).default(9),
      image: z.string().max(2_000_000),
    }),
    response: z.object({ ok: z.boolean(), savedAt: z.string() }),
    async handler(ctx, args) {
      await loadMap(ctx, args.mapId);
      const b64 = args.image.replace(/^data:image\/jpeg;base64,/, "").replace(/^data:image\/png;base64,/, "");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      await ctx.blobs.put(snapshotKey(args.mapId, args.index), bytes, { contentType: "image/jpeg" });
      const now = new Date();
      if (args.index === args.total - 1) {
        await ctx.db<typeof schema>().insert(schema.mapSnapshot)
          .values({ id: args.mapId, mapId: args.mapId, savedAt: now })
          .onConflictDoUpdate({ target: schema.mapSnapshot.id, set: { mapId: args.mapId, savedAt: now } });
        ctx.invalidateQueries();
      }
      return { ok: true, savedAt: now.toISOString() };
    },
  }),

  createBackup: defineAction({
    description: "生成一份带时间戳的版本化备份（新数据模型 v3，不覆盖旧备份）：相片地图全表（地图/地点/三态/章节/人物位置/连线）+ 沙盒地图全表（底图构图层九格散布锚点 + 可编辑元素标素材归属）+ 素材归属清单 + 快照图/构图图副本（逐张用 addBackupSnapshotImage/addBackupCompositionImage 存入）+ AI 图片引用清单。恢复不误伤章节/Markdown 文档/人物图鉴/图片登记。",
    request: z.object({
      bookId: z.number().int().positive().default(1),
      label: z.string().max(80).default(""),
      clientManifest: z.string().max(600_000).default("{}"),
      snapshotImages: z.array(z.object({
        mapId: z.number().int().positive(), index: z.number().int().min(0).max(8),
        image: z.string().max(2_500_000),
      })).max(40).default([]),
    }),
    response: z.object({ id: z.number(), createdAt: z.string(), manifest: z.string() }),
    async handler(ctx, args) {
      let client: Record<string, unknown> = {};
      try { client = JSON.parse(args.clientManifest) as Record<string, unknown>; } catch { client = {}; }
      return createBackupRecord(ctx, {
        bookId: args.bookId, label: args.label, clientManifest: client, snapshotImages: args.snapshotImages });
    },
  }),

  addBackupSnapshotImage: defineAction({
    description: "把一张快照图片副本逐张存入指定备份（避免单次请求过大），更新备份清单计数。",
    request: z.object({
      backupId: z.number().int().positive(),
      mapId: z.number().int().positive(), index: z.number().int().min(0).max(8),
      image: z.string().max(2_500_000),
    }),
    response: z.object({ ok: z.boolean(), snapshotImages: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.id, args.backupId)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("这份备份不存在");
      const key = `backup-${args.backupId}-map${args.mapId}-cell-${args.index}`;
      const b64 = args.image.replace(/^data:image\/\w+;base64,/, "");
      await ctx.blobs.put(key, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
        { contentType: "image/jpeg" });
      const payload = JSON.parse(row.payload) as {
        snapshotImages?: { mapId: number; index: number; blobKey: string }[];
        manifest?: { counts?: Record<string, number> };
      };
      const list = (payload.snapshotImages ?? [])
        .filter((i) => !(i.mapId === args.mapId && i.index === args.index));
      list.push({ mapId: args.mapId, index: args.index, blobKey: key });
      payload.snapshotImages = list;
      if (payload.manifest?.counts) payload.manifest.counts.snapshotImages = list.length;
      const manifest = JSON.parse(row.manifest) as { counts?: Record<string, number> };
      if (manifest.counts) manifest.counts.snapshotImages = list.length;
      await db.update(schema.mapBackups)
        .set({ payload: JSON.stringify(payload), manifest: JSON.stringify(manifest) })
        .where(eq(schema.mapBackups.id, args.backupId));
      ctx.invalidateQueries();
      return { ok: true, snapshotImages: list.length };
    },
  }),

  addBackupCompositionImage: defineAction({
    description: "把一张沙盒构图图副本逐张存入指定备份（刷新保存的干净构图分格图），更新备份清单计数。",
    request: z.object({
      backupId: z.number().int().positive(),
      sandboxId: z.number().int().positive(), index: z.number().int().min(0).max(8),
      image: z.string().max(2_500_000),
    }),
    response: z.object({ ok: z.boolean(), compositionImages: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.id, args.backupId)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("这份备份不存在");
      const key = `backup-${args.backupId}-sandbox${args.sandboxId}-cell-${args.index}`;
      const b64 = args.image.replace(/^data:image\/\w+;base64,/, "");
      await ctx.blobs.put(key, Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)),
        { contentType: "image/jpeg" });
      const payload = JSON.parse(row.payload) as {
        compositionImages?: { sandboxId: number; index: number; blobKey: string }[];
        manifest?: { counts?: Record<string, number> };
      };
      const list = (payload.compositionImages ?? [])
        .filter((i) => !(i.sandboxId === args.sandboxId && i.index === args.index));
      list.push({ sandboxId: args.sandboxId, index: args.index, blobKey: key });
      payload.compositionImages = list;
      if (payload.manifest?.counts) payload.manifest.counts.compositionImages = list.length;
      const manifest = JSON.parse(row.manifest) as { counts?: Record<string, number> };
      if (manifest.counts) manifest.counts.compositionImages = list.length;
      await db.update(schema.mapBackups)
        .set({ payload: JSON.stringify(payload), manifest: JSON.stringify(manifest) })
        .where(eq(schema.mapBackups.id, args.backupId));
      ctx.invalidateQueries();
      return { ok: true, compositionImages: list.length };
    },
  }),

  listBackups: defineAction({
    description: "列出一本书的全部地图版本化备份（新到旧），含每份的内容清单与数量校验。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ backups: z.array(z.object({
      id: z.number(), label: z.string(), createdAt: z.string(), manifest: z.string(),
    })) }),
    async handler(ctx, args) {
      const rows = await ctx.db<typeof schema>().select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.bookId, args.bookId))
        .orderBy(desc(schema.mapBackups.id));
      return { backups: rows.map((r) => ({ id: r.id, label: r.label,
        createdAt: r.createdAt.toISOString(), manifest: r.manifest })) };
    },
  }),

  getBackup: defineAction({
    description: "读取一份备份的完整数据包（JSON）与快照图/沙盒构图图地址，供下载备份包。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      payload: z.string(),
      snapshotUrls: z.array(z.object({ mapId: z.number(), index: z.number(), url: z.string() })),
      compositionUrls: z.array(z.object({ sandboxId: z.number(), index: z.number(), url: z.string() })),
    }),
    async handler(ctx, args) {
      const rows = await ctx.db<typeof schema>().select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("这份备份不存在");
      const payload = JSON.parse(row.payload) as {
        snapshotImages?: { mapId: number; index: number; blobKey: string }[];
        compositionImages?: { sandboxId: number; index: number; blobKey: string }[];
      };
      const snapshotUrls = [];
      for (const img of payload.snapshotImages ?? []) {
        snapshotUrls.push({ mapId: img.mapId, index: img.index, url: await ctx.blobs.getUrl(img.blobKey) });
      }
      const compositionUrls = [];
      for (const img of payload.compositionImages ?? []) {
        compositionUrls.push({ sandboxId: img.sandboxId, index: img.index, url: await ctx.blobs.getUrl(img.blobKey) });
      }
      return { payload: row.payload, snapshotUrls, compositionUrls };
    },
  }),

  restoreBackup: defineAction({
    description: "把相片地图与沙盒地图数据恢复到指定备份（地图/地点/三态/章节/人物位置/连线 + 沙盒底图构图层与可编辑元素），返回快照图/构图图地址供客户端写回；只动地图与沙盒表，不误伤章节正文/Markdown 文档/人物图鉴/图片登记。恢复前请先确认。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(),
      restored: z.object({
        maps: z.number(), features: z.number(), chapters: z.number(),
        chapterPoints: z.number(), chapterLinks: z.number(), stateChanges: z.number(),
        sandboxes: z.number(), sandboxElements: z.number(),
      }),
      snapshotUrls: z.array(z.object({ mapId: z.number(), index: z.number(), url: z.string() })),
      compositionUrls: z.array(z.object({ sandboxId: z.number(), index: z.number(), url: z.string() })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.id, args.id)).limit(1);
      const row = rows[0];
      if (!row) throw new Error("这份备份不存在");
      const p = JSON.parse(row.payload) as {
        bookId?: number;
        maps: { id: number; bookId?: number; name: string; kind: MapRow["kind"]; description: string }[];
        features: z.infer<typeof featureSchema>[];
        chapters?: z.infer<typeof chapterSchema>[];
        chapterPoints: z.infer<typeof pointSchema>[];
        chapterLinks?: z.infer<typeof linkSchema>[];
        stateChanges: z.infer<typeof changeSchema>[];
        snapshotMeta: { id: number; mapId: number; savedAt: string }[];
        snapshotImages?: { mapId: number; index: number; blobKey: string }[];
        sandboxMaps?: {
          id: number; bookId?: number; name: string; baseKind?: "blank" | "world9";
          sourceMapId?: number | null; composition?: unknown; compositionSavedAt?: string;
          elements?: z.infer<typeof sandboxElementSchema>[];
        }[];
        compositionImages?: { sandboxId: number; index: number; blobKey: string }[];
      };
      if (!Array.isArray(p.maps) || p.maps.length === 0 || !Array.isArray(p.features)) {
        throw new Error("备份数据不完整，已取消恢复，现有数据未动");
      }
      const bookId = p.bookId ?? row.bookId;
      const currentMaps = await db.select().from(schema.maps).where(eq(schema.maps.bookId, bookId));
      const wipeIds = new Set([...currentMaps.map((m) => m.id), ...p.maps.map((m) => m.id)]);
      for (const mid of wipeIds) {
        await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, mid));
        await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, mid));
        await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, mid));
        await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, mid));
        await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, mid));
        await db.delete(schema.mapSnapshot).where(eq(schema.mapSnapshot.mapId, mid));
      }
      await db.delete(schema.maps).where(eq(schema.maps.bookId, bookId));
      await db.insert(schema.maps).values(p.maps.map((m) => ({ ...m, bookId: m.bookId ?? bookId })));
      if (p.features.length > 0) {
        await db.insert(schema.mapFeatures).values(p.features.map((f) => ({
          id: f.id, mapId: f.mapId, material: f.material, name: f.name, x: f.x, y: f.y,
          scale: f.scale, flip: f.flip ? 1 : 0, state: f.state, chapter: f.chapter,
          faction: f.faction, note: f.note, zOrder: f.zOrder })));
      }
      if ((p.chapters?.length ?? 0) > 0) await db.insert(schema.mapChapters).values(p.chapters ?? []);
      if (p.chapterPoints.length > 0) await db.insert(schema.chapterPoints).values(p.chapterPoints);
      if ((p.chapterLinks?.length ?? 0) > 0) await db.insert(schema.chapterLinks).values(p.chapterLinks ?? []);
      if (p.stateChanges.length > 0) await db.insert(schema.featureStateChanges).values(p.stateChanges);
      if (p.snapshotMeta.length > 0) {
        await db.insert(schema.mapSnapshot).values(p.snapshotMeta.map((sm) => ({
          id: sm.id, mapId: sm.mapId, savedAt: new Date(sm.savedAt) })));
      }
      // 沙盒地图（新模型备份才有；旧备份没有这一段时沙盒原样不动）。
      // id 被别的书占着时换新 id 并改写构图图归属，绝不夺别的书的沙盒。
      const sandboxIdMap = new Map<number, number>();
      let restoredElements = 0;
      if (Array.isArray(p.sandboxMaps)) {
        const currentSandboxes = await db.select().from(schema.sandboxMaps)
          .where(eq(schema.sandboxMaps.bookId, bookId));
        for (const sb of currentSandboxes) {
          await db.delete(schema.sandboxElements)
            .where(eq(schema.sandboxElements.sandboxId, sb.id));
        }
        await db.delete(schema.sandboxMaps).where(eq(schema.sandboxMaps.bookId, bookId));
        const occupied = new Set(
          (await db.select({ id: schema.sandboxMaps.id }).from(schema.sandboxMaps)).map((r) => r.id));
        for (const sb of p.sandboxMaps) {
          const values = {
            bookId, name: sb.name, baseKind: sb.baseKind ?? "blank" as const,
            sourceMapId: sb.sourceMapId ?? null,
            composition: JSON.stringify(sb.composition ?? {}),
            compositionSavedAt: sb.compositionSavedAt ? new Date(sb.compositionSavedAt) : null,
          };
          const [ins] = occupied.has(sb.id)
            ? await db.insert(schema.sandboxMaps).values(values).returning()
            : await db.insert(schema.sandboxMaps).values({ ...values, id: sb.id }).returning();
          if (!ins) continue;
          sandboxIdMap.set(sb.id, ins.id);
          const elements = sb.elements ?? [];
          if (elements.length > 0) {
            await db.insert(schema.sandboxElements).values(elements.map((e) => ({
              sandboxId: ins.id, material: e.material,
              materialKind: e.materialKind ?? "svg" as const,
              name: e.name, x: e.x, y: e.y, scale: e.scale,
            })));
            restoredElements += elements.length;
          }
        }
      }
      const snapshotUrls = [];
      for (const img of p.snapshotImages ?? []) {
        snapshotUrls.push({ mapId: img.mapId, index: img.index, url: await ctx.blobs.getUrl(img.blobKey) });
      }
      const compositionUrls = [];
      for (const img of p.compositionImages ?? []) {
        compositionUrls.push({
          sandboxId: sandboxIdMap.get(img.sandboxId) ?? img.sandboxId,
          index: img.index, url: await ctx.blobs.getUrl(img.blobKey),
        });
      }
      ctx.invalidateQueries();
      return { ok: true, snapshotUrls, compositionUrls, restored: {
        maps: p.maps.length, features: p.features.length,
        chapters: p.chapters?.length ?? 0, chapterPoints: p.chapterPoints.length,
        chapterLinks: p.chapterLinks?.length ?? 0, stateChanges: p.stateChanges.length,
        sandboxes: p.sandboxMaps?.length ?? 0, sandboxElements: restoredElements } };
    },
  }),

  deleteBackup: defineAction({
    description: "删除一份备份及其快照图/构图图副本（不影响当前地图与沙盒数据；保留原图引用的不误删原图）。",
    request: z.object({ id: z.number().int().positive() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.mapBackups)
        .where(eq(schema.mapBackups.id, args.id)).limit(1);
      const row = rows[0];
      if (row) {
        try {
          const p = JSON.parse(row.payload) as {
            snapshotImages?: { blobKey: string }[];
            compositionImages?: { blobKey: string }[];
          };
          for (const img of [...(p.snapshotImages ?? []), ...(p.compositionImages ?? [])]) {
            // 只删备份专属副本；清理前备份若保留的是原快照引用，绝不误删原快照。
            if (img.blobKey.startsWith(`backup-${args.id}-`)) await ctx.blobs.delete(img.blobKey);
          }
        } catch { /* 清单损坏也照常删行 */ }
        await db.delete(schema.mapBackups).where(eq(schema.mapBackups.id, args.id));
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // ---- 地图编辑（2026-12-22 Leaflet 合并）：普通页面增删改名 ----
  renameMap: defineAction({
    description: "给一张地图改名（地图编辑页）；名字同步显示在左边世界地图二级栏目。",
    request: z.object({
      mapId: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
    }),
    response: z.object({ map: mapSchema }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      const db = ctx.db<typeof schema>();
      const [row] = await db.update(schema.maps).set({ name: args.name })
        .where(eq(schema.maps.id, args.mapId)).returning();
      if (!row) throw new Error("改名失败");
      const feats = await db.select({ id: schema.mapFeatures.id }).from(schema.mapFeatures)
        .where(eq(schema.mapFeatures.mapId, args.mapId));
      ctx.invalidateQueries();
      return { map: { id: row.id, bookId: map.bookId, name: row.name, kind: row.kind,
        description: row.description, featureCount: feats.length } };
    },
  }),

  deleteMap: defineAction({
    description: "删除一张地图及其地点/章节/人物位置/连线/三态/快照记录（地图编辑页）。主世界（kind=world）绑着小说地图时间线，不能删，只能改名。",
    request: z.object({ mapId: z.number().int().positive() }),
    response: z.object({ ok: z.boolean(), name: z.string() }),
    async handler(ctx, args) {
      const map = await loadMap(ctx, args.mapId);
      if (map.kind === "world") {
        throw new Error(`「${map.name}」是主世界，绑着小说地图时间线，不能删；可以改名。`);
      }
      const db = ctx.db<typeof schema>();
      await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, args.mapId));
      await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, args.mapId));
      await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, args.mapId));
      await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, args.mapId));
      await db.delete(schema.mapFeatures).where(eq(schema.mapFeatures.mapId, args.mapId));
      await db.delete(schema.mapSnapshot).where(eq(schema.mapSnapshot.mapId, args.mapId));
      await db.delete(schema.maps).where(eq(schema.maps.id, args.mapId));
      ctx.invalidateQueries();
      return { ok: true, name: map.name };
    },
  }),

  // ---- 沙盒地图（制图工作台；2026-12-22 沙盒快照并入）----
  // 底图构图层（world9 九宫格散布锚点）+ 可编辑元素层：SVG 构图素材画地图底、
  // 地点图素材摆位置，导出干净构图辅助 AI 生成相片地图。元素标素材归属类型，
  // 服务端按注册表校验落点；人物图不进沙盒。
  getSandboxMaps: defineAction({
    description: "读取一本书的沙盒地图清单（名字/底图类型/元素数/底图构图计数）。没有沙盒时返回空清单，页面引导新建（删掉最后一张也不会卡死，可再新建空白沙盒）。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({ sandboxes: z.array(sandboxSchema) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, args.bookId)).orderBy(asc(schema.sandboxMaps.id));
      const els = await db.select({ sandboxId: schema.sandboxElements.sandboxId })
        .from(schema.sandboxElements);
      return { sandboxes: rows.map((r) => toSandbox(r,
        els.filter((e) => e.sandboxId === r.id).length)) };
    },
  }),

  createSandboxMap: defineAction({
    description: "新建一张空白沙盒地图（无底图构图层，在沙盒内摆 SVG 构图素材与地点图素材推演布局）。",
    request: z.object({
      bookId: z.number().int().positive().default(1),
      name: z.string().trim().min(1).max(60),
    }),
    response: z.object({ sandbox: sandboxSchema }),
    async handler(ctx, args) {
      const [row] = await ctx.db<typeof schema>().insert(schema.sandboxMaps)
        .values(args).returning();
      if (!row) throw new Error("新建沙盒地图失败");
      ctx.invalidateQueries();
      return { sandbox: toSandbox(row, 0) };
    },
  }),

  renameSandboxMap: defineAction({
    description: "给一张沙盒地图改名（沙盒内改名钮）；元素与底图构图层不动。",
    request: z.object({
      sandboxId: z.number().int().positive(),
      name: z.string().trim().min(1).max(60),
    }),
    response: z.object({ sandbox: sandboxSchema }),
    async handler(ctx, args) {
      await loadSandbox(ctx, args.sandboxId);
      const db = ctx.db<typeof schema>();
      const [row] = await db.update(schema.sandboxMaps).set({ name: args.name })
        .where(eq(schema.sandboxMaps.id, args.sandboxId)).returning();
      if (!row) throw new Error("沙盒改名失败");
      const els = await db.select({ id: schema.sandboxElements.id }).from(schema.sandboxElements)
        .where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      ctx.invalidateQueries();
      return { sandbox: toSandbox(row, els.length) };
    },
  }),

  deleteSandboxMap: defineAction({
    description: "删除一张沙盒地图及其全部可编辑元素、底图构图层与构图图（沙盒内删除钮，二次确认后调用）。不影响相片地图与原书其他数据；删掉最后一张后可再新建空白沙盒。",
    request: z.object({ sandboxId: z.number().int().positive() }),
    response: z.object({
      ok: z.boolean(), name: z.string(), deletedElements: z.number(), remaining: z.number(),
    }),
    async handler(ctx, args) {
      const row = await loadSandbox(ctx, args.sandboxId);
      const db = ctx.db<typeof schema>();
      const els = await db.select({ id: schema.sandboxElements.id }).from(schema.sandboxElements)
        .where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      await db.delete(schema.sandboxElements)
        .where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      await db.delete(schema.sandboxMaps).where(eq(schema.sandboxMaps.id, args.sandboxId));
      for (let i = 0; i < compositionCellCount(row); i++) {
        await ctx.blobs.delete(compositionKey(args.sandboxId, i)).catch(() => undefined);
      }
      const remaining = await db.select({ id: schema.sandboxMaps.id }).from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, row.bookId));
      ctx.invalidateQueries();
      return { ok: true, name: row.name, deletedElements: els.length, remaining: remaining.length };
    },
  }),

  getSandboxMap: defineAction({
    description: "读取一张沙盒地图：底图构图层摘要（九格/散布/锚点计数与边界）、已保存构图图地址、全部可编辑元素（素材 key + 归属类型 svg/place + 名字/坐标/大小）。",
    request: z.object({ sandboxId: z.number().int().positive() }),
    response: z.object({
      sandbox: sandboxSchema,
      elements: z.array(sandboxElementSchema),
      compositionImageUrls: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const sb = await loadSandbox(ctx, args.sandboxId);
      const db = ctx.db<typeof schema>();
      const els = await db.select().from(schema.sandboxElements)
        .where(eq(schema.sandboxElements.sandboxId, args.sandboxId))
        .orderBy(asc(schema.sandboxElements.y), asc(schema.sandboxElements.id));
      const compositionImageUrls: string[] = [];
      if (sb.compositionSavedAt) {
        for (let i = 0; i < compositionCellCount(sb); i++) {
          compositionImageUrls.push(await ctx.blobs.getUrl(compositionKey(args.sandboxId, i)));
        }
      }
      return {
        sandbox: toSandbox(sb, els.length),
        elements: els.map(toSandboxElement),
        compositionImageUrls,
      };
    },
  }),

  saveSandboxMap: defineAction({
    description: "整张保存沙盒可编辑元素层：以传入清单为准落库（拖放/拖动/改名/删除后点「保存」调用），返回保存后的元素（含新 id）。每条元素标素材归属 materialKind：svg 只能是沙盒构图 SVG 素材、place 只能是地点图素材，混库落点服务端拒绝整表不写；底图构图层不动。",
    request: z.object({
      sandboxId: z.number().int().positive(),
      elements: z.array(z.object({
        material: z.string().min(1).max(40),
        materialKind: z.enum(["svg", "place"]).default("svg"),
        name: z.string().max(60).default(""),
        x: z.number().min(-4500).max(8500),
        y: z.number().min(-3500).max(6500),
        scale: z.number().min(0.2).max(4).default(1),
      })).max(2000),
    }),
    response: z.object({ ok: z.boolean(), elements: z.array(sandboxElementSchema) }),
    async handler(ctx, args) {
      await loadSandbox(ctx, args.sandboxId);
      for (const e of args.elements) {
        if (!isSandboxMaterial(e.materialKind, e.material)) {
          throw new Error(e.materialKind === "place"
            ? `「${e.material}」不是地点图素材：地点图组只能摆透明地点标记，整表未保存`
            : `「${e.material}」不是沙盒构图 SVG 素材：SVG 组只能摆构图母版（落霞专用地点图请用地点图组），整表未保存`);
        }
      }
      const db = ctx.db<typeof schema>();
      await db.delete(schema.sandboxElements)
        .where(eq(schema.sandboxElements.sandboxId, args.sandboxId));
      let saved: SandboxElementRow[] = [];
      if (args.elements.length > 0) {
        saved = await db.insert(schema.sandboxElements)
          .values(args.elements.map((e) => ({ ...e, sandboxId: args.sandboxId })))
          .returning();
      }
      ctx.invalidateQueries();
      return { ok: true, elements: saved.map(toSandboxElement) };
    },
  }),

  saveSandboxCompositionCell: defineAction({
    description: "逐格保存沙盒刷新渲染出的干净构图图（底图构图层 + 可编辑元素，无地名无标记，供 AI 生成相片地图；world9 九格、空白沙盒单张），最后一格保存时更新构图保存时间。",
    request: z.object({
      sandboxId: z.number().int().positive(),
      index: z.number().int().min(0).max(8),
      total: z.number().int().min(1).max(9).default(9),
      image: z.string().max(2_500_000),
    }),
    response: z.object({ ok: z.boolean(), savedAt: z.string() }),
    async handler(ctx, args) {
      await loadSandbox(ctx, args.sandboxId);
      const b64 = args.image.replace(/^data:image\/\w+;base64,/, "");
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      await ctx.blobs.put(compositionKey(args.sandboxId, args.index), bytes,
        { contentType: "image/jpeg" });
      const now = new Date();
      if (args.index === args.total - 1) {
        await ctx.db<typeof schema>().update(schema.sandboxMaps)
          .set({ compositionSavedAt: now })
          .where(eq(schema.sandboxMaps.id, args.sandboxId));
        ctx.invalidateQueries();
      }
      return { ok: true, savedAt: now.toISOString() };
    },
  }),

  migrateSnapshotToSandboxAndRefreshBackups: defineAction({
    description: "一次性迁移（2026-12-22 Wong 定，幂等标记跑过不重复）：把原沙盒快照九宫格 SVG 构图（九格/散布/边界锚点/原快照图引用）迁入「主世界沙盒」底图构图层；删除空的测试沙盒「555」；按新数据模型建一份当前备份并核对计数（地点/沙盒/散布锚点对上才删旧备份）；删除试验空间迁入的旧备份。原书章节/人物/图片登记/Markdown 文档不动。",
    request: z.object({ bookId: z.number().int().positive().default(1) }),
    response: z.object({
      ok: z.boolean(), alreadyDone: z.boolean(),
      sandboxId: z.number(), sandboxName: z.string(),
      composition: z.object({
        cells: z.number(), scatter: z.number(), anchors: z.number(), snapshotImages: z.number(),
      }),
      deletedTestSandbox: z.string(),
      newBackupId: z.number(),
      deletedOldBackupIds: z.array(z.number()),
      counts: z.object({
        maps: z.number(), features: z.number(), sandboxes: z.number(),
        sandboxElements: z.number(), backups: z.number(),
      }),
      checks: z.array(z.string()),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const marker = await db.select().from(schema.entities).where(and(
        eq(schema.entities.bookId, args.bookId),
        eq(schema.entities.kind, "sandbox_migration_marker"))).limit(1);
      const sandboxesNow = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, args.bookId)).orderBy(asc(schema.sandboxMaps.id));
      const mainNow = sandboxesNow.find((sb) => sb.baseKind === "world9")
        ?? sandboxesNow.find((sb) => sb.name === "主世界沙盒");
      if (marker.length > 0 && mainNow) {
        const summary = compositionSummary(mainNow);
        const maps = await db.select().from(schema.maps).where(eq(schema.maps.bookId, args.bookId));
        const mapIds = new Set(maps.map((m) => m.id));
        const feats = (await db.select({ mapId: schema.mapFeatures.mapId }).from(schema.mapFeatures))
          .filter((f) => mapIds.has(f.mapId));
        const els = await db.select({ sandboxId: schema.sandboxElements.sandboxId })
          .from(schema.sandboxElements);
        const backups = await db.select({ id: schema.mapBackups.id }).from(schema.mapBackups)
          .where(eq(schema.mapBackups.bookId, args.bookId));
        let report: { newBackupId?: number; deletedOldBackupIds?: number[] } = {};
        try { report = JSON.parse(marker[0]?.data ?? "{}") as typeof report; } catch { report = {}; }
        return {
          ok: true, alreadyDone: true,
          sandboxId: mainNow.id, sandboxName: mainNow.name,
          composition: summary.counts,
          deletedTestSandbox: "",
          newBackupId: report.newBackupId ?? 0,
          deletedOldBackupIds: report.deletedOldBackupIds ?? [],
          counts: {
            maps: maps.length, features: feats.length, sandboxes: sandboxesNow.length,
            sandboxElements: els.filter((e) => sandboxesNow.some((sb) => sb.id === e.sandboxId)).length,
            backups: backups.length,
          },
          checks: ["迁移标记已存在，幂等跳过，不重复删沙盒/删备份"],
        };
      }
      const checks: string[] = [];
      // 1) 快照构图迁入主世界沙盒底图构图层（元素层原样保留）。
      const maps = await db.select().from(schema.maps)
        .where(eq(schema.maps.bookId, args.bookId)).orderBy(asc(schema.maps.id));
      const worldMap = maps.find((m) => m.kind === "world") ?? maps[0];
      if (!worldMap) throw new Error("本书还没有相片地图，无法迁移快照构图");
      const snapshotRows = await db.select().from(schema.mapSnapshot)
        .where(eq(schema.mapSnapshot.mapId, worldMap.id)).limit(1);
      const snapshotImages: { index: number; blobKey: string }[] = [];
      for (let i = 0; i < 9; i++) {
        const key = snapshotKey(worldMap.id, i);
        const head = await ctx.blobs.head(key).catch(() => null);
        if (head) snapshotImages.push({ index: i, blobKey: key });
      }
      const composition = buildWorldComposition({
        sourceMapId: worldMap.id,
        sourceMapName: worldMap.name,
        snapshotSavedAt: snapshotRows[0]?.savedAt.toISOString() ?? "",
        snapshotImages,
        migratedAt: new Date().toISOString(),
      });
      let main = mainNow;
      if (!main) {
        const [row] = await db.insert(schema.sandboxMaps).values({
          bookId: args.bookId, name: "主世界沙盒", baseKind: "world9",
          sourceMapId: worldMap.id, composition: JSON.stringify(composition),
        }).returning();
        if (!row) throw new Error("主世界沙盒创建失败");
        main = row;
        checks.push("新建「主世界沙盒」并写入九宫格底图构图层");
      } else if (main.baseKind !== "world9"
        || compositionSummary(main).counts.scatter !== composition.counts.scatter) {
        const [row] = await db.update(schema.sandboxMaps).set({
          baseKind: "world9", sourceMapId: worldMap.id,
          composition: JSON.stringify(composition),
        }).where(eq(schema.sandboxMaps.id, main.id)).returning();
        if (!row) throw new Error("主世界沙盒构图迁移失败");
        main = row;
        checks.push(`九宫格构图迁入「${main.name}」底图构图层（可编辑元素保留）`);
      } else {
        checks.push(`「${main.name}」已有九宫格底图构图层，计数一致不重写`);
      }
      checks.push(`构图核对：${composition.counts.cells} 格 · 散布 ${composition.counts.scatter} 条 · 边界锚点 ${composition.counts.anchors} 个 · 原快照图 ${composition.counts.snapshotImages} 张`);
      // 2) 删除空的测试沙盒「555」（有元素或已带构图的不删）。
      let deletedTestSandbox = "";
      const afterMigrate = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, args.bookId)).orderBy(asc(schema.sandboxMaps.id));
      for (const sb of afterMigrate) {
        if (sb.name !== "555" || sb.baseKind !== "blank") continue;
        const els = await db.select({ id: schema.sandboxElements.id }).from(schema.sandboxElements)
          .where(eq(schema.sandboxElements.sandboxId, sb.id));
        if (els.length > 0) continue;
        await db.delete(schema.sandboxMaps).where(eq(schema.sandboxMaps.id, sb.id));
        deletedTestSandbox = sb.name;
        checks.push("已删除空的测试沙盒「555」");
      }
      // 3) 按新模型建当前备份，计数核对通过后才删旧备份。
      const mapIds = new Set(maps.map((m) => m.id));
      const features = (await db.select({ mapId: schema.mapFeatures.mapId }).from(schema.mapFeatures))
        .filter((f) => mapIds.has(f.mapId));
      const snapshotReferences: BackupSnapshotReference[] = [];
      for (const m of maps) {
        for (let i = 0; i < snapshotCellCount(m); i++) {
          const key = snapshotKey(m.id, i);
          const head = await ctx.blobs.head(key).catch(() => null);
          if (head) snapshotReferences.push({ mapId: m.id, index: i, blobKey: key });
        }
      }
      const compositionReferences: BackupCompositionReference[] = [];
      const finalSandboxes = await db.select().from(schema.sandboxMaps)
        .where(eq(schema.sandboxMaps.bookId, args.bookId)).orderBy(asc(schema.sandboxMaps.id));
      for (const sb of finalSandboxes) {
        if (!sb.compositionSavedAt) continue;
        for (let i = 0; i < compositionCellCount(sb); i++) {
          const key = compositionKey(sb.id, i);
          const head = await ctx.blobs.head(key).catch(() => null);
          if (head) compositionReferences.push({ sandboxId: sb.id, index: i, blobKey: key });
        }
      }
      const backup = await createBackupRecord(ctx, {
        bookId: args.bookId,
        label: "新数据模型当前备份（相片地图+沙盒地图）",
        clientManifest: { source: "migrateSnapshotToSandboxAndRefreshBackups" },
        snapshotReferences,
        compositionReferences,
      });
      const backupManifest = JSON.parse(backup.manifest) as { counts: Record<string, number> };
      const bc = backupManifest.counts;
      const backupOk = bc.features === features.length
        && bc.maps === maps.length
        && bc.sandboxes === finalSandboxes.length
        && bc.compositionScatter === composition.counts.scatter
        && bc.compositionAnchors === composition.counts.anchors;
      checks.push(backupOk
        ? `新备份第 ${backup.id} 份计数核对通过：${bc.maps} 地图 · ${bc.features} 地点 · ${bc.sandboxes} 沙盒 · 散布 ${bc.compositionScatter} · 锚点 ${bc.compositionAnchors}`
        : `新备份第 ${backup.id} 份计数与当前数据对不上，旧备份保留不删`);
      // 4) 删除试验空间迁入的旧备份（新备份核对通过才删）。
      const deletedOldBackupIds: number[] = [];
      if (backupOk) {
        const oldBackups = await db.select().from(schema.mapBackups)
          .where(eq(schema.mapBackups.bookId, args.bookId)).orderBy(asc(schema.mapBackups.id));
        for (const old of oldBackups) {
          if (old.id === backup.id) continue;
          let version = 0;
          try {
            version = (JSON.parse(old.payload) as { version?: number }).version ?? 0;
          } catch { version = 0; }
          if (version >= 3 || !old.label.includes("试验空间迁入")) continue;
          try {
            const p = JSON.parse(old.payload) as {
              snapshotImages?: { blobKey: string }[];
              compositionImages?: { blobKey: string }[];
            };
            for (const img of [...(p.snapshotImages ?? []), ...(p.compositionImages ?? [])]) {
              if (img.blobKey.startsWith(`backup-${old.id}-`)) {
                await ctx.blobs.delete(img.blobKey).catch(() => undefined);
              }
            }
          } catch { /* 清单损坏也照常删行 */ }
          await db.delete(schema.mapBackups).where(eq(schema.mapBackups.id, old.id));
          deletedOldBackupIds.push(old.id);
        }
        if (deletedOldBackupIds.length > 0) {
          checks.push(`已删除试验空间迁入的旧备份 ${deletedOldBackupIds.length} 份（第 ${deletedOldBackupIds.join("、")} 份）`);
        }
      }
      const sandboxElements = await db.select({ sandboxId: schema.sandboxElements.sandboxId })
        .from(schema.sandboxElements);
      const backupsLeft = await db.select({ id: schema.mapBackups.id }).from(schema.mapBackups)
        .where(eq(schema.mapBackups.bookId, args.bookId));
      await db.insert(schema.entities).values({
        bookId: args.bookId, kind: "sandbox_migration_marker",
        title: "沙盒快照并入沙盒地图迁移已执行", category: "", status: "",
        body: checks.join("\n"), tags: "", sortOrder: 0,
        data: JSON.stringify({ newBackupId: backup.id, deletedOldBackupIds }),
        imageKey: null,
      });
      ctx.invalidateQueries();
      return {
        ok: true, alreadyDone: false,
        sandboxId: main.id, sandboxName: main.name,
        composition: composition.counts,
        deletedTestSandbox,
        newBackupId: backup.id,
        deletedOldBackupIds,
        counts: {
          maps: maps.length, features: features.length,
          sandboxes: finalSandboxes.length,
          sandboxElements: sandboxElements
            .filter((e) => finalSandboxes.some((sb) => sb.id === e.sandboxId)).length,
          backups: backupsLeft.length,
        },
        checks,
      };
    },
  }),
} satisfies ActionsModule;
