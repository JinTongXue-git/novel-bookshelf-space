// 《金丹遗府》封面与人物定妆图（生成后裁切入库）。数据库里有用户上传/生成的图时优先用数据库的图，
// 这里是补齐的默认图：封面一张、33 位人物各一张，外加残塔碎片/青崖剑诀/黑石阵三张图鉴图。
// 每张都配了 320px WebP 缩略图（平均约 14KB）：卡片墙/关系图/地图只加载缩略图，
// 原图只在点开大图时才加载，避免打开页面就传几十 MB。
import type { ImageSet } from "./images";
import cover from "./assets/jindan-cover.webp";
import coverMedium from "./assets/medium/cover.webp";
import coverThumb from "./assets/thumbs/cover.webp";
import p01 from "./assets/portraits/p01.jpg";
import p01t from "./assets/thumbs/p01.webp";
import p02 from "./assets/portraits/p02.jpg";
import p02t from "./assets/thumbs/p02.webp";
import p03 from "./assets/portraits/p03.jpg";
import p03t from "./assets/thumbs/p03.webp";
import p04 from "./assets/portraits/p04.jpg";
import p04t from "./assets/thumbs/p04.webp";
import p05 from "./assets/portraits/p05.jpg";
import p05t from "./assets/thumbs/p05.webp";
import p06 from "./assets/portraits/p06.jpg";
import p06t from "./assets/thumbs/p06.webp";
import p07 from "./assets/portraits/p07.jpg";
import p07t from "./assets/thumbs/p07.webp";
import p08 from "./assets/portraits/p08.jpg";
import p08t from "./assets/thumbs/p08.webp";
import p09 from "./assets/portraits/p09.jpg";
import p09t from "./assets/thumbs/p09.webp";
import p10 from "./assets/portraits/p10.jpg";
import p10t from "./assets/thumbs/p10.webp";
import p11 from "./assets/portraits/p11.jpg";
import p11t from "./assets/thumbs/p11.webp";
import p12 from "./assets/portraits/p12.jpg";
import p12t from "./assets/thumbs/p12.webp";
import p13 from "./assets/portraits/p13.jpg";
import p13t from "./assets/thumbs/p13.webp";
import p14 from "./assets/portraits/p14.jpg";
import p14t from "./assets/thumbs/p14.webp";
import p15 from "./assets/portraits/p15.jpg";
import p15t from "./assets/thumbs/p15.webp";
import p16 from "./assets/portraits/p16.jpg";
import p16t from "./assets/thumbs/p16.webp";
import p17 from "./assets/portraits/p17.jpg";
import p17t from "./assets/thumbs/p17.webp";
import p18 from "./assets/portraits/p18.jpg";
import p18t from "./assets/thumbs/p18.webp";
import p19 from "./assets/portraits/p19.jpg";
import p19t from "./assets/thumbs/p19.webp";
import p20 from "./assets/portraits/p20.jpg";
import p20t from "./assets/thumbs/p20.webp";
import p21 from "./assets/portraits/p21.jpg";
import p21t from "./assets/thumbs/p21.webp";
import p22 from "./assets/portraits/p22.jpg";
import p22t from "./assets/thumbs/p22.webp";
import p23 from "./assets/portraits/p23.jpg";
import p23t from "./assets/thumbs/p23.webp";
import p24 from "./assets/portraits/p24.jpg";
import p24t from "./assets/thumbs/p24.webp";
import p25 from "./assets/portraits/p25.jpg";
import p25t from "./assets/thumbs/p25.webp";
import p26 from "./assets/portraits/p26.jpg";
import p26t from "./assets/thumbs/p26.webp";
import p27 from "./assets/portraits/p27.jpg";
import p27t from "./assets/thumbs/p27.webp";
import p28 from "./assets/portraits/p28.jpg";
import p28t from "./assets/thumbs/p28.webp";
import p29 from "./assets/portraits/p29.jpg";
import p29t from "./assets/thumbs/p29.webp";
import p30 from "./assets/portraits/p30.jpg";
import p30t from "./assets/thumbs/p30.webp";
import p31 from "./assets/portraits/p31.jpg";
import p31t from "./assets/thumbs/p31.webp";
import p32 from "./assets/portraits/p32.jpg";
import p32t from "./assets/thumbs/p32.webp";
import p33 from "./assets/portraits/p33.jpg";
import p33t from "./assets/thumbs/p33.webp";
import p34 from "./assets/portraits/p34.jpg";
import p34t from "./assets/thumbs/p34.webp";
import p35 from "./assets/portraits/p35.jpg";
import p35t from "./assets/thumbs/p35.webp";
import p36 from "./assets/portraits/p36.jpg";
import p36t from "./assets/thumbs/p36.webp";

const PORTRAITS: Record<string, ImageSet> = {
  "沈临渊": { thumb: p01t, medium: p01, original: p01, blur: null, width: 384, height: 512 },
  "沈守拙": { thumb: p02t, medium: p02, original: p02, blur: null, width: 384, height: 512 },
  "柳青蘋": { thumb: p03t, medium: p03, original: p03, blur: null, width: 384, height: 512 },
  "沈临山": { thumb: p04t, medium: p04, original: p04, blur: null, width: 384, height: 512 },
  "沈小满": { thumb: p05t, medium: p05, original: p05, blur: null, width: 384, height: 512 },
  "沈鹤年": { thumb: p06t, medium: p06, original: p06, blur: null, width: 384, height: 512 },
  "沈七叔": { thumb: p07t, medium: p07, original: p07, blur: null, width: 384, height: 512 },
  "沈临风": { thumb: p08t, medium: p08, original: p08, blur: null, width: 384, height: 512 },
  "沈阿萝": { thumb: p09t, medium: p09, original: p09, blur: null, width: 384, height: 512 },
  "晏清漪": { thumb: p10t, medium: p10, original: p10, blur: null, width: 384, height: 512 },
  "陆九章": { thumb: p11t, medium: p11, original: p11, blur: null, width: 384, height: 512 },
  "晏伯庸": { thumb: p12t, medium: p12, original: p12, blur: null, width: 384, height: 512 },
  "晏行舟": { thumb: p13t, medium: p13, original: p13, blur: null, width: 384, height: 512 },
  "苏晚照": { thumb: p14t, medium: p14, original: p14, blur: null, width: 384, height: 512 },
  "顾长庚": { thumb: p15t, medium: p15, original: p15, blur: null, width: 384, height: 512 },
  "钱四海": { thumb: p16t, medium: p16, original: p16, blur: null, width: 384, height: 512 },
  "药婆婆": { thumb: p17t, medium: p17, original: p17, blur: null, width: 384, height: 512 },
  "阿蛮": { thumb: p18t, medium: p18, original: p18, blur: null, width: 384, height: 512 },
  "贺三": { thumb: p19t, medium: p19, original: p19, blur: null, width: 384, height: 512 },
  "乌先生": { thumb: p20t, medium: p20, original: p20, blur: null, width: 384, height: 512 },
  "灰衣管事": { thumb: p21t, medium: p21, original: p21, blur: null, width: 384, height: 512 },
  "小禾": { thumb: p22t, medium: p22, original: p22, blur: null, width: 384, height: 512 },
  "阿石": { thumb: p23t, medium: p23, original: p23, blur: null, width: 384, height: 512 },
  "阿贵": { thumb: p24t, medium: p24, original: p24, blur: null, width: 384, height: 512 },
  "陈老伯": { thumb: p25t, medium: p25, original: p25, blur: null, width: 384, height: 512 },
  "陈阿婆": { thumb: p26t, medium: p26, original: p26, blur: null, width: 384, height: 512 },
  "晏福": { thumb: p27t, medium: p27, original: p27, blur: null, width: 384, height: 512 },
  "晏九": { thumb: p28t, medium: p28, original: p28, blur: null, width: 384, height: 512 },
  "汐月": { thumb: p29t, medium: p29, original: p29, blur: null, width: 384, height: 512 },
  "巫九": { thumb: p30t, medium: p30, original: p30, blur: null, width: 384, height: 512 },
  "岩生": { thumb: p31t, medium: p31, original: p31, blur: null, width: 384, height: 512 },
  "风铃儿": { thumb: p32t, medium: p32, original: p32, blur: null, width: 384, height: 512 },
  "未命名少年": { thumb: p33t, medium: p33, original: p33, blur: null, width: 384, height: 512 },
  "九层残塔碎片": { thumb: p34t, medium: p34, original: p34, blur: null, width: 384, height: 512 },
  "《青崖剑诀》": { thumb: p35t, medium: p35, original: p35, blur: null, width: 384, height: 512 },
  "黑石阵与灰圈": { thumb: p36t, medium: p36, original: p36, blur: null, width: 384, height: 512 },
};

const COVER: ImageSet = { thumb: coverThumb, medium: coverMedium, original: cover, blur: null, width: 1200, height: 1600 };

/** 书的默认封面图集（按书名匹配，目前只有《金丹遗府》）。 */
export function defaultCoverSet(title: string): ImageSet | null {
  return title.trim() === "金丹遗府" ? COVER : null;
}

/** 人物/图鉴条目的默认图集（按名称匹配《金丹遗府》已补齐的定妆图）。 */
export function defaultPortraitSet(name: string): ImageSet | null {
  return PORTRAITS[name.trim()] ?? null;
}
