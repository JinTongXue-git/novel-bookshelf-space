// 干净书架不内置任何一本书的封面/人物图：图片全部属于书的数据包，
// 随导入进来、随导出带走。无图时界面用书名/字形排版占位。
import type { ImageSet } from "./images";

export function defaultCoverSet(_title: string): ImageSet | null {
  return null;
}

export function defaultPortraitSet(_title: string): ImageSet | null {
  return null;
}
