# 书架空间 · 软件规格（文件仓库）

这是小说书架软件本身的规格仓。书的数据不在这里，在数据仓 `novel-data`；交接说明在元信息仓 `wong-muse-handoff`。

## 软件定位

一款给 AI 和作者共用的小说书架：书架只负责展示和编辑，每本书是独立数据包，可整体导出、导入。
干净安装 = 零本书、零种子数据。软件代码里不许写死任何一本书的内容。

## 模块

- 书架层：纯封面卡（3:4）、搜索筛选排序、归档、新建一本书、灵感池（灯泡页）、写作提示词库、API 目录页
- 书内：总览、阅读（点正文直接改字、无双状态、自动保存留版本、连续滚动/逐章两种翻章）、设定（分类卡片）、人物 + 关系图、七类图鉴（法宝/功法/植物/符箓/丹药/传承/宗门）、大纲、章节、伏笔、时间线、素材、审稿、发布、世界地图（多地图、地点、章节位置/连线/三态、SVG 快照、备份）

## 数据结构要点

- 所有书内记录挂 bookId；每条记录带稳定 uuid（跨空间不变）+ 本地数字 id（导入时重映射）
- 图片用 imageKey 引用；thumb 320px / medium 800px / original 三级 + blur 占位 + 元数据映射；列表只加载缩略图，懒加载
- 地图真相是元数据（坐标、素材、三态），快照是手动刷新保存的图片缓存，不自动渲染

## 核心动作

- `exportBookPackage(bookId)`：导出一本书完整数据包（manifest + book + entities + maps + images 清单/文件）
- `importBookPackage(package)`：导入成新书，uuid 保留、数字 id 旧→新映射、引用改写、数量核对回报；同 uuid 已存在时拒绝覆盖并报告
- `exportShelf` / `importShelf`：书架层数据（灵感池、通用提示词）单独导出导入
- 通用动作：listBooks/createBook/deleteBook/getBook、createEntity/updateEntity/deleteEntity、writeChapter、uploadImage/generateImage/registerImageVariants/getImagePipeline、listInspirations/listWritingPrompts、searchAtlas、apiCatalog、地图通用动作

## 验收清单

1. 空书架打开：零本书，无任何预置内容
2. 新建空书：各模块全空，无其他书的影子
3. 导入数据包：条目数量与 manifest 一致，封面/人物图/图鉴图/地图能显示
4. 导出→删书→重新导入：数量与校验一致（往返证明）
5. 阅读改字、地图缩放拖动、图片列表加载速度正常

## 原版源码（像素级源头）

`source-original-repo/` 是**小说素材空间原版**完整源码（205 文件，含图片素材；二进制素材以 .b64 文本存放，清单 `source-original-manifest.json` 含每文件字节数与 sha256，重建时解码还原）。`source/` 是书架空间复刻品源码，仅作对照，克隆以原版为准。
