# 小说素材空间 · AI 操作手册（绑定源码，随仓库走）

> 这份手册写给接手本空间的 Muse（或任何 AI）：不用靠记忆、不用翻聊天记录，
> 读完这一份 + 调一次 `aiGuide` / `apiCatalog` 接口，就知道整套软件怎么操作。
> 维护规则：接口或数据模型有变化时，同步改本文件、`server/src/aiActions.ts`
> 里的指南正文、`server/src/actions.ts` 的 API_CATALOG，三处同源不许漂移。

## 1. 这是什么

书架管理多本书的小说创作空间。每本书**自包含**：条目、图片登记、世界地图、
沙盒地图全绑在书上；整本书可导出成自包含书包（v2 分层 zip），导入到任何
一份本软件都能原样恢复，重复导入自动编号（《金丹遗府》2、3…）零交叉。

- 运行时：TypeScript web artifact（React 客户端 + server actions + SQLite + blobs）
- 客户端：`client/src/`；服务端：`server/src/`；表结构：`server/src/schema.ts`
- 所有数据操作走 server actions（typed RPC），不要直接改数据库文件

## 2. 数据模型

| 表 | 一行是什么 | 关键字段 |
|---|---|---|
| `books` | 一本书 | title、status、cover_image_id、book_uuid（整书包身份）、content_fingerprint、archived |
| `entities` | 一条模块记录 | book_id（null=跨书）、kind、title、category、status、body、tags、sort_order、data(JSON)、image_id |
| `images` | 一张图片登记 | id（编号）、book_id、purpose、owner_kind/owner_id、blob_key、尺寸字节 |
| `maps` / `map_features` | 地图 / 地点 | 地点：material、name、x/y、state 三态、chapter、faction、note |
| `map_chapters` / `chapter_points` / `chapter_links` / `feature_state_changes` | 地图章节 / 人物位置 / 路线连线 / 三态变化 | chapter 为章号，与小说正文章数绑定 |
| `sandbox_maps` / `sandbox_elements` | 沙盒地图 / 可编辑元素 | 元素标 material_kind=svg/place 归属；底图构图层存 composition JSON |
| `map_backups` | 地图版本化备份 | manifest + payload，恢复只动地图与沙盒表 |

### entities.kind 一览

- `character` 人物；七图鉴：`artifact_atlas` 法宝、`technique_atlas` 功法、
  `plant_atlas` 植物、`talisman_atlas` 符箓、`pill_atlas` 丹药、
  `inheritance_atlas` 传承、`sect_atlas` 宗门
  （图鉴 data：grade 品阶、origin 来历、holder 持有者、chapter 出现章节、glyph 汉字；
  status=已登场/传闻中/未登场；data.archived=true 为归档隐藏）
- `chapter` 章节：正文 `data.content`、章号 `data.no`、字数 `data.words`（服务端算）、
  `data.summary`、`data.reviewNote`；status=草稿/待审/已通过/已发布
- `markdown_doc` 设定/大纲/伏笔/时间线文档：`category`=模块中文名，
  `body`=含「# 标题」的完整 Markdown 原文，`data.module`=setting/outline/foreshadow/timeline，
  `data.category`=二级分类或层级（总纲/卷纲/章纲）。**不要用旧 kind**
  （setting/outline/foreshadow/timeline）新建，已迁移完毕。
- `material` 素材、`review` 审稿、`publish` 发布运营
- 跨书（book_id=null）：`inspiration` 灵感池、`writing_prompt` 写作提示词

### 图片规则（相片保留档，Wong 定）

- 记录只存 `image_id` 编号，不存链接；本体在 blobs，登记绑书，导出按登记打包
- 新图统一走 `uploadBookImage`：先按分类压缩到保留档再登记——
  封面/地图宽 800 WebP q80；人物/图鉴/素材宽 320 WebP q72；**不留原图**
- AI 生成：`generateImage` 出临时原图 → 压缩走 `uploadBookImage` 登记 →
  `discardTempImage` 删临时原图。不要把原图直接挂到记录上
- 地图资产（底图 10 + 地点标记 52 档 + 人物标记 3 = 65 份）登记绑书，
  透明标记保 Alpha；软件内置素材只作新建书默认库

### 素材归属铁律（`server/src/materialOwnership.ts` 注册表，服务端校验）

- **相片地图只用地点图素材（place，透明地点标记）+ 人物图（figure）**
- **SVG 构图素材（svg）绝不进相片地图**，只进沙盒地图画地貌
- 沙盒地图两种都能摆（SVG 画底、地点图摆位置辅助 AI 生成相片地图），
  元素必须标 `material_kind`；同 key 靠归属区分资产
- 新增素材先在注册表登记归属，未登记的任何地图都落不了
- 查可用 key：`listMapMaterials`

## 3. 查数据（省 token 顺序）

1. `aiGuide` —— 本手册的接口版，接手先调
2. `apiCatalog` —— 全部接口清单（用途/参数/返回）
3. `listBooks` —— 书架全部书 + 灵感池
4. `getBookOverview(bookId)` —— 一本书骨架：各 kind 计数、章节清单（无正文）、
   文档清单、地图/沙盒清单、图片数
5. `listEntitiesLite` —— 条目轻量清单（摘要 140 字）；图鉴品阶查 `searchAtlas`
6. `getEntity(id)` —— 单条全文（改之前必读）
7. `getBook(bookId)` —— 全量转储，吃 token，只在真需要全书时用
8. 地图：`getMaps` → `getMap(mapId)`；跨图时间线 `getMapTimeline`

## 4. 写数据（单次与批量）

### 条目

- 单条新建 `createEntity`、更新 `updateEntity`（**全字段覆盖**，改前 `getEntity` 读原值）
- **批量新建/更新 `bulkUpsertEntities`**（≤200 条）：按 (bookId, kind, title) 判重，
  已有更新、没有新建，重跑幂等；整批校验，一条不合法整批拒绝并指出第几条。
  章节/批注/版本/阅读进度不走这里
- 批量删除 `bulkDeleteEntities`（≤500 id；删章连带批注版本并补齐章号）；
  单条 `deleteEntity`
- 归档隐藏：`setArchived` / `bulkSetArchived`（只是隐藏，页面与搜索默认不显示）
- 批量建人物（只有名字时）：`bulkCreateCharacters`

### 章节正文

- `writeChapter`：新建给 `no`、改已有给 `id`；字数自动统计，改前正文自动存版本
- `reorderChapters` 按 id 顺序重排并重编章号；`exportManuscript` 导正文 txt/md
- 每章目标 3200–4000 字（Wong 定），写完同步地图与图鉴登场状态（见工作流）

### 世界地图

- 单个地点：`createFeature` / `updateFeature`（部分更新，只传要改字段）/ `deleteFeature`
- **批量地点：`bulkCreateFeatures` / `bulkUpdateFeatures` / `bulkDeleteFeatures`**
  （material 只能地点图，混入 SVG 整批拒绝；删除连带连线/位置点/三态记录）
- 整章状态：`writeChapterState`（人物位置 + 地点三态一次写入，先全量校验；
  章号不得超过小说已写章数；三态只进不退 未知→听闻→去过）
- 连线：`createChapterLink` 单条、`bulkCreateChapterLinks` / `bulkDeleteChapterLinks` 批量
- 人物位置：`setChapterCharacterPosition` 单条、`bulkSetChapterPositions` 批量
  （character=hero 主角/chenzao 陈枣/jiaojiao 娇娇）
- 地图增删改名：`createMap` / `renameMap` / `deleteMap`（主世界 kind=world 不能删）
- 备份：`createBackup` / `listBackups` / `restoreBackup` / `deleteBackup`
  （恢复只动地图与沙盒，不误伤章节/文档/图鉴/图片登记）

### 沙盒地图（制图工作台）

- `getSandboxMaps` / `createSandboxMap` / `renameSandboxMap` / `deleteSandboxMap`
- 元素整表保存 `saveSandboxMap`；**批量摆 `bulkAddSandboxElements`**
  （append 追加 / replace 清空重摆，≤500，归属校验）；批量删 `bulkDeleteSandboxElements`
- 主世界沙盒带九宫格底图构图层（散布 2833 + 锚点 103，`worldComposition.ts` 单源）；
  页面可导出干净构图整图辅助 AI 生成相片地图

### 书架与整书包

- `createBook` / `updateBook` / `duplicateBook` / `deleteBook`
  （删书整表一次清完并返回计数；书不存在明确报错）
- 导出：页面书架 ⋯「导出整本书」走通用多线程管线（照片 STORE 不强压、
  文本轻压缩、Worker 池并行）；接口层 `exportBookPackage` 出清单
- 导入：`checkBookPackageImport` 判重 → `importBookPackage` 落库；
  **重复导入不拦截**，书名后加递增数字成新的一本（新 uuid、本体独立、零交叉）；
  内容不同的同书包页面让用户选覆盖/另存/取消，覆盖前自动留可恢复备份
- 验收：`compareBooks` 逐项对照（不一致项、共用编号、共享本体都应为 0）
- 文字备份：`exportBook` 整书 Markdown（不含图片）

## 5. 常用工作流

### 写/改一章

1. `getBookOverview` 看章节清单；`listWritingPrompts` 查写作要点
2. 相关设定文档 `listEntitiesLite(kinds=["markdown_doc"])` 定位 → `getEntity` 读全文
3. `writeChapter` 写正文
4. `writeChapterState` 同步本章人物位置与地点三态
5. 新登场图鉴/人物用 `bulkUpsertEntities` 更新状态

### 批量补人物/图鉴/素材

1. `searchAtlas` / `listEntitiesLite` 查重名
2. `bulkUpsertEntities` 一次传全部
3. 配图走 generateImage → uploadBookImage → 条目存 imageId

### 摆一整片新地图地点

1. `listMapMaterials` 查 key；`getMap` 看现有坐标避重叠
2. `bulkCreateFeatures` 一次落全部地点
3. `bulkCreateChapterLinks` 连路线；`bulkSetChapterPositions` 放人物
4. `createBackup` 留一份地图备份

### 删除

- 删书 `deleteBook`；删条目 `deleteEntity` / `bulkDeleteEntities`；
  删地点 `bulkDeleteFeatures`；删沙盒元素 `bulkDeleteSandboxElements`
- 只是暂时不用就归档（`bulkSetArchived`），不要真删

## 6. 铁律（违反会出事）

1. **原书是命根子**：复制/导入/导出测试用副本，原书只读；删改前确认 bookId
2. 素材归属不混库（见 §2）；服务端会整批拒绝，不要绕
3. 设定/大纲/伏笔/时间线是 Markdown 文档，不要用旧 kind 新建散条目
4. `updateEntity` 全字段覆盖，改前必读原值；锁定设定改动自动留版本
5. 图片只存 imageId；新图压缩登记、不留原图；删图先确认无引用
6. 批量接口整批校验：报错后改完重跑即可（幂等），不要拆成一条条试
7. 地图章号 ≤ 小说已写章数；三态只进不退
8. 查数据先轻后重，不要动不动 `getBook` 全量
9. 一次性迁移接口（mergeActions/luoxiaActions/expandedChapterActions 里的）
   都已跑过且幂等标记防重复，不要对新书乱跑；新功能不要往里加

## 7. 源码地图

| 文件 | 管什么 |
|---|---|
| `server/src/actions.ts` | 书架/条目/章节/图片入口/API 目录（API_CATALOG） |
| `server/src/aiActions.ts` | AI 批量接口 + aiGuide 指南正文 |
| `server/src/mapActions.ts` | 世界地图/沙盒/备份全部接口 |
| `server/src/imageRegistry.ts` | 图片登记、整书包导出/导入/复制/对照 |
| `server/src/imageRetention.ts` | 相片保留档、统一上传、原图清理 |
| `server/src/materialOwnership.ts` | 素材归属注册表（place/svg/figure） |
| `server/src/worldComposition.ts` | 主世界九宫格构图数据单源 |
| `server/src/schema.ts` | 全部表结构（每张表有注释） |
| `client/src/Bookshelf.tsx` | 书架（导入/导出/复制/对照/删除入口） |
| `client/src/BookView.tsx` | 书内边栏与模块分发 |
| `client/src/MarkdownDocs.tsx` | Markdown 文档墙 + 所见即所得编辑 |
| `client/src/Reader.tsx` | 章节阅读/编辑 |
| `client/src/Characters.tsx` / `Atlas.tsx` / `RelationshipGraph.tsx` | 人物/图鉴/关系图 |
| `client/src/map/` | 相片地图（Leaflet）、沙盒地图、世界地图外壳 |
| `client/src/bookPackage.ts` | 整书包打包/解包通用多线程管线 |
| `client/src/ApiCatalog.tsx` | 页面内 API 目录（数据来自 apiCatalog 接口） |

## 8. 从 GitHub 恢复（给拿到仓库链接的 Muse）

三仓库分工（Wong 定）：元信息仓库说明哪个仓库装什么、怎么原样放回；
文件仓库装本软件源码；数据仓库装书架数据与每本书的整书包。
恢复顺序：先读元信息仓库 README → 用文件仓库源码建 Space →
在书架「导入书包」逐本导入数据仓库的整书包 → `compareBooks` 或
`getBookOverview` 核对计数（章节数/字数/条目/地图地点/图片登记）。
导入重复不怕：自动编号成新的一本，对照确认无误后删掉多余的即可。
