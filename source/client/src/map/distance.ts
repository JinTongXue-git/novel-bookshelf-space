// 距离与境界设定（公里制，2026-12-21 大改，旧「里」制全废）。
// 正文版在书的设定区「世界尺度与距离」；本文件是测距工具的数据源，两处数字必须一致。
//
// 核心尺度：青崖镇在金丹大后期坐镇的管辖宗门辖境边缘，距宗门中心约 30 万公里
// （辖境半径 30 万公里、直径 60 万公里）。九宫格地图只是世界九牛一毛的局部舆图：
// 显示坐标（数据层 x/y）是方位压缩示意，不按真实比例；真实距离以本表为准。
// 主角视角下听闻地点的真实距离不展示，作者全图才看得见。

/** 近域显示比例估算：青崖镇→青石坊市显示距离约 602 单位 ≈ 220 公里。仅供未登记地点估算。 */
export const UNITS_PER_KM = 2.7;

/** 各地真实坐标（公里，直线方位，以青崖镇为原点，东 +x、北 +y）。
 *  硬锚点：青崖镇↔管辖宗门中心（地图上玄衡山方向）约 30 万公里，青崖在辖境边缘。
 *  远方坐标为传闻量级，只定方位与数量级。 */
export const REAL_POS: Record<string, [number, number]> = {
  "青崖镇": [0, 0],
  "沈家坞": [-45, 40],
  "青石坊市": [215, 45],
  "断剑崖": [190, 150],
  "落霞小秘境": [235, 115],
  "落霞瀑": [275, 130],
  "无名洞府": [820, -360],
  "晏家城": [1250, 650],
  "听潮城": [3200, -3200],
  "盐滩": [3500, -3300],
  "归墟教奴役营地": [6500, -6200],
  "北麓关隘": [30000, 65000],
  "玄衡山": [90000, 286000],
  "葬剑原": [2600000, 2400000],
  "归墟眼": [4200000, 3000000],
  "万族王庭": [-900000, -3300000],
  "玄天圣境": [-5500000, -4200000],
  "极北冰原": [-4000000, 4500000],
  "无尽海域": [4500000, -3800000],
};

/** 路程表（公里，实际赶路距离，优先于直线坐标）。
 *  rumor=true 是传闻距离——主角听来的数字本身就可能不准，作者全图也标注「传闻」。 */
export const ROUTE_KM: Record<string, { km: number; note: string; rumor?: boolean }> = {
  "青崖镇|青石坊市": { km: 220, note: "官道约 220 公里" },
  "青崖镇|落霞小秘境": { km: 340, note: "山路约 340 公里（直线约 260 公里）" },
  "青崖镇|晏家城": { km: 1400, note: "约 1400 公里" },
  "青崖镇|听潮城": { km: 4500, note: "陆路约 4500 公里" },
  "青崖镇|盐滩": { km: 4800, note: "约 4800 公里" },
  "盐滩|归墟教奴役营地": { km: 4200, note: "海路再加约 4200 公里（黑船）" },
  "青崖镇|归墟教奴役营地": { km: 9000, note: "陆路至盐滩约 4800 公里 + 海路约 4200 公里" },
  "青崖镇|玄衡山": { km: 300000, note: "直线约 30 万公里：青崖在辖境边缘，宗门中心在辖境半径之外一端" },
  "听潮城|归墟眼": { km: 5000000, note: "海路约 500 万公里（传闻）", rumor: true },
  "玄衡山|万族王庭": { km: 3600000, note: "约 360 万公里（传闻）", rumor: true },
};

export interface SpeedTier {
  name: string;
  /** 公里/日（修士日行，推算取标称值）或 公里/时辰（飞舟），二选一 */
  kmPerDay?: number;
  kmPerShichen?: number;
  speedLabel: string;
  note: string;
}

/** 各境界赶路速度（巡航日行，非搏命爆发；长途回气、绕险地另计，实际日程再乘 1.3–1.6）。
 *  锚点：青崖到宗门中心 30 万公里，元婴 14 天（约 2.1 万公里/日）；
 *  推算耗时炼气 600 天 / 筑基 150 天 / 金丹约 38 天 / 元婴 14 天 / 化神约 5 天。 */
export const SPEEDS: SpeedTier[] = [
  { name: "炼气 · 轻身", kmPerDay: 500, speedLabel: "日行 400–500 公里", note: "炼气轻身赶路，青崖镇到青石坊市约半日" },
  { name: "筑基 · 御剑", kmPerDay: 2000, speedLabel: "约 2000 公里/日", note: "筑基御剑，听潮城两日多" },
  { name: "金丹 · 遁光", kmPerDay: 8000, speedLabel: "约 8000 公里/日", note: "金丹遁光，筑基的 4 倍；青崖到宗门中心约 38 天" },
  { name: "元婴 · 破空", kmPerDay: 21000, speedLabel: "约 2.1 万公里/日", note: "元婴破空，青崖到宗门中心 14 天（速度锚点）" },
  { name: "化神 · 挪移", kmPerDay: 60000, speedLabel: "约 6 万公里/日（推算）", note: "化神速度按境界比例推算，待审；青崖到宗门中心约 5 天" },
  { name: "小飞舟", kmPerShichen: 100, speedLabel: "100 公里/时辰（推算）", note: "家族/散修小舟，载人载货，昼夜不停" },
  { name: "中飞舟", kmPerShichen: 250, speedLabel: "250 公里/时辰（推算）", note: "商会航线主力，城镇之间定期往返" },
  { name: "大飞舟", kmPerShichen: 600, speedLabel: "600 公里/时辰（推算）", note: "宗门大舟，跨区域贸易与接送弟子" },
];

export interface MeasurePoint { name: string; x: number; y: number }

export interface DistanceResult {
  km: number;
  /** true = 按设定坐标/路程表；false = 近域比例估算（新地点未登记时） */
  exact: boolean;
  /** 路程说明（山路/海路/传闻等） */
  note?: string;
  /** 传闻距离：数字本身来自传闻，未必准确 */
  rumor?: boolean;
}

/** 两地距离（公里）：先查路程表，再用真实坐标直线，最后近域比例估算。 */
export function distanceBetween(a: MeasurePoint, b: MeasurePoint): DistanceResult {
  const route = ROUTE_KM[`${a.name}|${b.name}`] ?? ROUTE_KM[`${b.name}|${a.name}`];
  if (route) return { km: route.km, exact: true, note: route.note, rumor: route.rumor };
  const ra = REAL_POS[a.name];
  const rb = REAL_POS[b.name];
  if (ra && rb) {
    return { km: Math.hypot(ra[0] - rb[0], ra[1] - rb[1]), exact: true, note: "直线距离" };
  }
  return { km: Math.hypot(a.x - b.x, a.y - b.y) / UNITS_PER_KM, exact: false };
}

export function formatKm(km: number): string {
  if (km < 10) return `${km.toFixed(1)} 公里`;
  if (km < 10000) return `${Math.round(km).toLocaleString("zh-CN")} 公里`;
  const wan = km / 10000;
  return `${wan >= 100 ? Math.round(wan).toLocaleString("zh-CN") : wan.toFixed(1).replace(/\.0$/, "")} 万公里`;
}

/** 赶路时间格式化：分钟 / 时辰 / 日 / 月 / 年（修士按日行折算，每日赶路约 6 个时辰） */
export function formatTravel(km: number, tier: SpeedTier): string {
  const shichen = tier.kmPerShichen
    ? km / tier.kmPerShichen
    : km / ((tier.kmPerDay ?? 500) / 6);
  if (shichen < 0.25) return `${Math.max(1, Math.round(shichen * 120))} 分钟`;
  if (shichen < 12) return `约 ${shichen < 2 ? shichen.toFixed(1) : Math.round(shichen)} 个时辰`;
  const days = shichen / 6;
  if (days < 60) return `约 ${days < 10 ? days.toFixed(1) : Math.round(days)} 日`;
  if (days < 730) return `约 ${(days / 30).toFixed(1)} 个月`;
  return `约 ${(days / 365).toFixed(1)} 年`;
}

/** 关键距离锚点（设定页与备份清单展示，距离由上表算出，保证自洽） */
export const ANCHOR_PAIRS: [string, string, string][] = [
  ["青崖镇", "沈家坞", "家族聚居地，日常往来"],
  ["青崖镇", "青石坊市", "小镇到坊市的贸易圈：炼气轻身约半日，家族生意靠这条线"],
  ["青崖镇", "落霞小秘境", "直线约 260 公里、山路约 340 公里：秘境开启，周边家族散修一日内可聚"],
  ["青石坊市", "落霞小秘境", "坊市是进秘境前的补给与销赃地"],
  ["青崖镇", "晏家城", "晏家势力中心：筑基御剑大半日，炼气要走近三天"],
  ["青崖镇", "听潮城", "陆路约 4500 公里：炼气九日，筑基两日多"],
  ["青崖镇", "盐滩", "逃亡终点约 4800 公里，已远超晏家日常追索半径"],
  ["盐滩", "归墟教奴役营地", "海路再加约 4200 公里：被掳上黑船后，靠自己游不回来"],
  ["青崖镇", "玄衡山", "直线约 30 万公里：青崖在管辖宗门辖境边缘，政令靠层层下属与听风墙传达"],
  ["听潮城", "归墟眼", "海路约 500 万公里（传闻）：鲛人歌声与潮汐的源头只闻其名"],
  ["玄衡山", "万族王庭", "约 360 万公里（传闻）：元婴也要飞约半年，金丹一年多"],
];
