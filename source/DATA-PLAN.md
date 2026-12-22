# Data Plan

Core content is user/agent-entered through the artifact's own actions (books, settings, characters, atlases, chapters, inspirations). No live external feeds.

## 写作提示词库 (added 2026-12-21)

Bookshelf-level page 「怎么写修仙小说 · 写作提示词」 (kind=`writing_prompt`, bookId=null, editable entries).
Preset entries are a synthesis provided in the build brief, attributed in-page per entry as:
番茄官方作家课堂/作者创作指南的公开要点 + 各网文平台通用教学共识整理；平台规则类（签约/推荐/活动）注明以番茄作家后台当期提示为准，不写死数字。
No external URLs are embedded: a web search on 2026-12-21 for official Fanqie writer-classroom pages returned only unverified third-party pages, so none were cited. Entries are stored as data and can be added/edited/deleted in the UI; `seedWritingPrompts` loads presets once, idempotently, without overwriting user edits.

## 世界地图合并 + 设定整理 (2026-12-21)

Wong 确认：世界地图试验空间（slug `shi-jie-di-tu-shi-yan-kong-jian`，保留不动）整套复制合并进本书「世界地图」，
旧三世界（玄苍/恒沙/太初）地图与标记删除。迁入数据：试验空间现存 37 个地点、主世界九宫格相片、
地点小图/人物小人素材、已保存 SVG 快照九格（图片复制为 build-time assets，首次打开快照页自动存入本书 blobs）。
地图表 maps/map_features/map_chapters/chapter_points/chapter_links/feature_state_changes/map_snapshot/map_backups
（maps.book_id 归属到书）；地图 API 并入 API 目录「世界地图」分组。
尺度同步：公里制新版（青崖距管辖宗门中心约30万公里等，源文件
`~/workspace/your_files/金丹遗府-距离速度与宗门辖境设定-新版.md`）写入设定区，旧里制全废；
距离与境界不再单设页，测距工具仍用 client/src/map/distance.ts 公里表。
设定合并、新八篇大纲、专用写作提示词（源文件 `~/workspace/your_files/金丹遗府-专用写作提示词.md`，
含可违抗性第零条）由幂等 action `mergeMapSettingsOutline` 一次性整理（post-submit 执行，标记防重复）。

## 功法天梯评级 (added 2026-12-21)

Wong 当面定的设定（非外部来源）：功法评级采用天梯——黄阶最低，玄/地/天/仙阶往上，帝阶最高，
每阶分下/中/上品（六阶十八品）；第一层世界（玄苍界）上限天阶下品，第二层世界（大界域）上限仙阶中品，
第三层世界（真仙界）补全到帝阶；另有一种特殊功法与帝阶同级，由世界初开时世界本身孕育而成
（类名暂定「界生功法」，具体名称/数量/形态/谁能修/现世条件未定）。
由幂等 action `applyTechniqueGradeLadder` 写入「品阶与器物」设定（post-submit 执行，标记防重复，锁定设定留版本历史）；
功法图鉴现有条目未逐条换算定阶，旧标注仍是境界/完整度说明。

## 世界地图重排（2026-12-21 Wong 反馈）

去掉地图页中间栏：地图选择/新建地图与观看/编辑/编辑章节/主角视角/作者全图同在顶部工具栏；
备份/SVG快照/SVG素材/方案/API 说明及地点图/人物图作为缩进二级菜单归一级菜单「世界地图」下，
地点图/人物图为浮窗（常用/最近用排序，记录于新表 map_material_usage），长按拖出浮窗松手定点。
章节进度条与小说正文章数绑定（上限=最大章号，旧预置第 10/20 章空行由幂等 action
cleanupLegacyMapChapters 一次性清理，post-submit 执行）；拉到第 N 章显示截至该章人物位置与
带顺序号的连线路线，人物在秘境地图时自动切图、离开切回。写地图章节状态时服务端校验
章号不超过小说已写章数。地点编辑改主动保存；移动图标名字强制跟随显示。

## 地点名字消失根因修复（2026-12-21 Wong 反馈）

根因：updateFeature 旧 schema 用 z.object(editable).partial()，editable 字段带 .default()，
Zod 的 .partial() 只变可选、默认值仍在缺失时注入——拖动只传坐标时名字/势力/备注被空串覆盖，
改名保存只传表单字段时坐标被打回 0,0。已改为无默认值的 editablePatch 部分更新 schema，
只更新实际传入字段；前端用服务端返回的完整记录合并本地缓存。
已被抹掉的地点名由幂等 action repairWipedFeatureNames 一次性修复（post-submit 执行，
按迁移种子顺序+素材类型核对恢复原名/势力/备注，保留用户拖动坐标；沙箱验证恢复青崖镇/青石坊市/落霞瀑）。
新增 Alt+点击快捷删除：编辑章节 Alt+点击小人/连线删除（可撤销，小人从该章起隐藏），
编辑模式 Alt+点击地点删除（确认后）；工具栏/状态栏明示提示，Shift 连线保留。

## 前段定稿 + 落霞福地地图（2026-12-21 Wong 修订）

源稿 `~/workspace/your_files/金丹遗府-前段大纲重排与设定补全.md`（MD 保留）与参考
`~/workspace/your_files/落霞秘境地图.svg`。幂等 action `applyLuoxiaFrontRevision`
（post-submit 执行，标记防重复、删章只在首次）：灵根/青云宗/沈家筑基大后期/
晏家金丹初期/炼气打斗/炼丹线/落霞福地写入现有 7 条大设定（保留锁定与版本历史，
旧矛盾口径替换）；大纲前段换两卷 24 章、灭门起骨架保留；赤髓芝改火灵芝
（筑基丹辅材）、残塔改道器碎片口径（保留原图）；落霞秘境地图（已有空骨架）
建 8 地点；旧 19 章正文全删（连带批注/版本/阅读进度），地图章节/人物位置/
连线/三态残留清理、地点保留。
落霞福地相片为本机构图生成（无外部来源）：干净地貌底图
`client/src/map/assets/luoxia-plate-1600.webp`（无文字无图标，名字后叠）+
8 张地点相片 sprite（两张四格图集抠透明底切分，256/128 两档，
`luoxia-*` 素材 key）；SVG 快照由 `renderLuoxiaSnapshot` 按地貌分区/主角路线/
打斗点标注渲染，首次打开快照页自动保存到该地图。

## 第一卷扩充版章节导入（2026-12-21）

源文件 `~/workspace/your_files/金丹遗府-第一卷正文备份/扩充版/` 第07/08/09/11/12/13/14/15/16章.md
+ 同目录扩充清单.json（no/title/summary/reviewNote）。正文去掉首行标题后存入
`server/src/expandedChaptersVol1.ts`，由幂等 action `importExpandedChaptersVol1`（post-submit 执行）
逐章替换 bookId=1 对应章号，status 保持待审，替换前正文存章节版本；1–6、10 章、地图、图鉴不动。
每章 data.expandedVol1_20261221 标记防重复、不覆盖之后手改；导入前校验 9 章字数均在 3200–4000。

## 图片统一登记 + 整本书包 (2026-12-21 Wong 批准)

每本书自包含：新表 `images` 统一登记图片编号/所属书/文件名/尺寸/用途/
三档变体（原图+thumb+medium，本体在 blobs）；记录只存图片编号
（books.cover_image_id / entities.image_id，cover_key/image_key 为本体 key 镜像）。
`registerExistingImages` 先备份登记引用清单（image_registry_backups）再逐张
收编并 head 核对本体；已知孤儿图《青崖剑诀》·沈临渊所修
（generated/9ce93489-…，旧清单 133 张中引用被清掉的一张）一并登记恢复引用，
使《金丹遗府》登记 133 张。`exportBookPackage` 出自包含清单，页面一键打包
zip（manifest/book/entities/maps/images-manifest + images/ 三档照片本体 +
地图快照本体）；`putImageBody`+`importBookPackage` 导入原样恢复、编号不变、
引用自动对上，按 packageId 幂等。地图地点图/地形相片为代码内置素材，
随源码 source-original 走，不进登记表。

## 同空间导入夺图 + 复制不带地图修复 (2026-12-22 Wong 反馈)

根因：importBookPackage 编号冲突时 update 现有登记行改指新书（夺走原书
133 张登记）；duplicateBook 只复制条目+登记，不复制地图表；页面导入 zip
把本体按原 key 存回、快照按原 key 覆盖。修复后隔离铁律：
登记行只属于一本书，冲突换新编号并改写封面/条目/data 深层引用，
绝不 update 别的书的行（resolveImageRef 跨书引用同样复制登记）；
putImageBody 发现 key 已被登记/派生图占用或为已有快照 key 时自动换
新 key 存（绝不覆盖原书本体），页面传 imageKeyMap 给导入；
duplicateBook 整套复制地图/地点/章节/位置点/连线/三态/快照引用并返回
bodyCopyPlan+snapshotTargets，书架「复制一本」逐张把本体复制到副本
专属 key（books/<bookId>/images/<imageId>.*）后 rebindImageBodies 换绑；
服务端读不到 blob 字节（getUrl 相对路径，签名参数亦然，2026-12-22 实测），
纯 action 导入/复制先分离登记、共享本体 key 并如实报 sharedBlobKeys，
planBookBodyCopy 可查共享清单、页面补齐。新增 compareBooks 逐项对照与
verifyCopyRoundTrip（导出→导入副本→对照，幂等，post-submit 对 bookId=1
执行，副本保留等 Wong 决定）。deleteBook 连带删本书地图全表。
沙盒验收：往返与复制对照均 ok——条目 191、章节 16/55299 字、地图 2 张
43+8 地点、位置点 16、图片登记/引用 133、共用编号 0、原书 133→133 不变。
本体复制实测：大原图（约800KB–1.16MB）单次 base64 存入会确认超时，
改为分块存入（putImageBodyChunk + body_upload_chunks 暂存拼装，
页面 putBody 大图切 400K 字符块）；探针实测补齐 398 份三档本体
约 30 秒完成，副本共享数 132→0，封面正常显示，原书不动。

## Leaflet 原型合并 + 关系图画布技术 (2026-12-22 Wong 确认)

原型 Space `shi-jie-di-tu-gong-neng-leaflet-yuan-xing` 最终形态合并进本空间，
完整增量规格 `~/workspace/your_files/世界地图功能-命名与Leaflet原型方案.md` §一–§十三。
只换显示/交互层：五层页面（背景→网格二维画布→地图对象自由缩放拖动→半透明操作浮层→弹窗）、
左侧圆球组（三态/地点图/人物图）素材弹窗长按拖放、左键选中右键编辑、沙盒地图同构五层、
边栏二级栏目顶部「地图编辑」普通页（增删改名、新增追加栏目、切地图只走边栏）、
边栏地点图/人物图/沙盒构图素材纯展示页、ZOOM_MAP 缩放分级表（最大档约 1.8 倍）、
顶栏一行、保存定基准/还原全部（走现有数据库接口真保存）、小说地图时间线底部渐变+编辑按钮、
连线两端绑定直线跟随+17px 半透明顺序数字牌缩远隐藏、无青崖一带、无地图内切换钮。
关系图只借二维画布技术（网格画布、自由缩放拖动、半透明浮层控件），不搬地图功能。
Leaflet 1.9.4 本地打包（npm leaflet + @types/leaflet，经 add_dependencies 批准），不走 CDN。
增量 schema（迁移 0008）：chapter_links.color（默认朱红）、sandbox_maps/sandbox_elements 新表；
连线颜色与沙盒随书包导出/导入/复制、删书连带清理。原书数据与现有 API 不变。

## 设定/大纲/伏笔/时间线改 Markdown 文档存储 (2026-12-22 Wong 定)

显示与底层一起改：四模块不再是条目卡片墙，底层就是 Markdown 文档——
每篇文档一条 `kind=markdown_doc` 记录，category=模块名（设定/大纲/伏笔/时间线），
body=含「# 标题」的完整 Markdown 原文，data.module 标模块、data.category 标
二级分类/层级（总纲/卷纲/章纲）。页面为资源库式文档墙（预览卡片：正文小字预览+
文件名.md+文本·相对时间，点开看渲染好的文档，可编辑 Markdown 原文/预览/下载 .md）。
迁移由幂等 action `migrateMarkdownDocs` 一次性执行（post-submit）：旧
setting/outline/foreshadow/foreshadowing/timeline 条目逐字转入文档，
伏笔多条合并为《伏笔台账》一篇（每条 ## 小节+> 状态/埋设/计划回收），
短卷纲（正文<300字且≥3篇）合并为《后续卷纲骨架》，设定大篇与长卷纲各一篇；
原创建时间保留，data.legacyKind/legacyId 留痕。顺带修复伏笔 kind 存成
foreshadowing 导致伏笔页为空的旧 bug。整书包导出/导入/复制随 entities 整套走，
文档天然兼容；exportBook 整书 Markdown 按文档原文导出；未回收伏笔数按台账
「状态：未回收」小节计数。章节/人物/图鉴/地图/图片登记不动。

## 相片保留档 + 统一上传 (2026-12-22 Wong 确认梳理后开工)

保留规则：第一类（人物+全部图鉴+素材）只保留 thumb 档宽320 WebP q72，
原图与 medium 删除，放大弹窗也看 thumb；封面单独保留宽800 WebP q80；
地图类要放大看的相片保留 medium 宽800 WebP q80；透明地点图维持
256/128 带透明不动（代码内置素材）；SVG 原生不压。
上传统一走 `uploadBookImage`：手动上传与 AI 生成同一套——先按分类
压缩到保留档，接口存本体到书专属 key、登记编号绑定到书，导出按登记
打包；AI 生成的临时原图压缩登记后 `discardTempImage` 删除。旧
uploadImage/registerImageVariants 散落路径页面停用。
存量清理 `getImagePrunePlan`/`pruneImageTiers`：删原图不可逆，
书架「相片保留档」面板强制先导出整书包（含原图）留底、确认后才清理；
服务端记录留底清单、核对保留档本体存在、只删全局无其他引用的本体
（别的书/副本共用保留）。显示：人物/图鉴/封面点相片进弹窗看保留档。

## 素材归属分离 + 沙盒快照并入沙盒地图 + 备份重做 (2026-12-22 Wong 纠正口径)

素材归属注册表 `server/src/materialOwnership.ts` 为单一真相源（服务端落点校验与
客户端弹窗/展示页同一份）：地点图素材 26（透明精灵含落霞专用）、沙盒构图 SVG
素材 86、人物图 3。铁律：相片地图只用地点图+人物图，SVG 绝不进相片地图
（截图 bug：地点图弹窗混入小山丘/高山等 SVG）；沙盒地图两种都能摆——SVG
画地图底、地点图摆位置辅助 AI 生成相片地图，弹窗分两组，元素存
`sandbox_elements.material_kind`（svg/place）标归属，同 key 靠归属区分资产。
`createFeature/updateFeature/recordMaterialUse/saveSandboxMap` 服务端按注册表校验；
存量区域名地点保持原素材不变可更新。

沙盒快照并入沙盒地图：边栏入口删除；九宫格构图数据单源移至
`server/src/worldComposition.ts`（九格/散布 2833/边界锚点 103/过渡带，
客户端 mapRender 只负责画）。`sandbox_maps` 新增 base_kind/source_map_id/
composition/composition_saved_at（迁移 0009）；幂等 action
`migrateSnapshotToSandboxAndRefreshBackups`（post-submit，标记防重复）把构图
写进「主世界沙盒」底图构图层、删空测试沙盒「555」、建新模型当前备份并核对
计数后删试验空间迁入的 3 份旧备份。沙盒内可刷新构图（干净构图分格图存
`sandbox-{id}-composition-cell-{i}`）与导出干净构图整图（无地名无标记，
两类元素都画）；每张沙盒可改名/删除（二次确认，删空可新建）。

备份 v3：相片地图全表 + 沙盒地图全表（底图构图层+元素标归属）+ 素材归属
清单 + 快照图/构图图副本（addBackupCompositionImage）；恢复只动地图与沙盒表，
不误伤章节正文/Markdown 文档/人物图鉴/图片登记，旧 v2 备份无沙盒段时沙盒不动。
整书包导出/导入/复制带沙盒 composition 与构图图（compositionTargets，
zip 内 images/sandbox-composition/），compareBooks 对照沙盒/元素/散布/锚点。
无新增外部来源。

## 整书包融合 + 分层格式 v2 + 重复导入判重 (2026-12-22 Wong 确认)

地图后合并与书包融合不够，本次整齐化：地图相片收进书包登记绑书
（purpose=map-plate 底图10/map-marker 地点标记52档/map-figure 人物标记3，
共65份资产；软件自带素材只作新建书默认库，首次打开地图或导出书包时
页面 ensureBookMapAssets 存入书专属 key 并登记，地图显示优先用书自己的图，
透明标记保 Alpha）。书包格式 v2 分层：manifest.json 根目录（bookUuid+
内容指纹 SHA-256+schemaVersion/schemaNote+分类注册表快照+素材库清单+
excluded 明说不进包项：阅读进度/书架层灵感与提示词/派生图登记/上传暂存），
data/{book,entities,maps,images-manifest}.json，images/cover、characters、
atlas/{法宝,功法,植物,符箓,丹药,传承,宗门}、map/{地图名}/{底图,沙盒构图}、
materials/{人物素材,SVG构图素材,地点图素材,其他素材}；素材库是可复用零件
本体只存一份，地图标记引用编号不在每张地图复制；每份资产记
assetId/category/materialKind/scope/相对路径/hash/字节/尺寸/透明/被谁引用，
分类注册表驱动（PACKAGE_CATEGORY_REGISTRY），新分类只加注册表条目；
未知分类导入归 materials/其他素材并在报告注明。v1 平铺包导入兼容
（按旧路径读）。maps 段补地图备份+素材使用记录，整书全覆盖。
重复导入判重：books.book_uuid/content_fingerprint（迁移0010）；
checkBookPackageImport 按 uuid+指纹判 identical（提示无需重复导入）/
different（差异摘要弹窗：覆盖更新保留位置+覆盖前自动留可恢复备份/
另存副本新 uuid 编号重映射/取消）/same-title（自动加后缀）/new；
导入先整包校验（计数/引用/缺文件列清单）不产生半本书。prune 未执行、
原图未删。无新增外部来源。

## 书架导出入口 + 复制走导出→导入管线 + 完整性对照 (2026-12-22 Wong 要求)

书架每本书 ⋯ 菜单新增「导出整本书」（v2 分层 zip 下载，文件名书名+日期，
书架常驻进度横幅+完成提示）与「完整性对照…」（选另一本书一键出结论先行
报告弹窗）。「复制一本」改走同一条导出书包→导入(mode=copy)管线，不落
下载、不维护两套复制逻辑；大书 manifest 分块上传（putManifestChunk，
导入时拼装，暂存清理），导入请求先瘦身（去 URL/模糊占位/注册表快照）。
compareBooks 升级为省 token 对照程序：逐项计数（条目按 kind、章节数/
总字数/每章字数+hash 摘要、Markdown 文档、地图/地点/位置点/连线/三态、
沙盒散布锚点、图片按分类计数+本体存在数、共用编号/共享本体），只列
mismatches。实测修复两处导入缺陷：重映射编号时保留原 filename（否则
ensureServerMapAssets 认不出已绑书地图资产会重复播种 65 张）、地图资产
ownerId 不经实体 idMap 误映射（导入后按 mapIdMap 修正归属地图）。
无新增外部来源；原图未删、prune 未执行。

## 打包速度优化：通用并行管线 (2026-12-22 Wong 反馈)

根因不是压缩：zip 本来就是 STORE 不压缩（本体已是 WebP/JPEG，强压缩只烧 CPU
不省体积，整包约 7.7MB 传输本身很快）；慢在逐张串行请求来回。优化做成所有书
共用的通用管线（导出整本书/复制一本/导入书包同一套，不写死书名/bookId/相片数，
新建/导入的书自动受益）：客户端本体抓取 12 路并行、存入 6 路并行、清单分块
4 路、进度回调节流、JSON 紧凑写法、CRC slicing-by-8、zip 组装零拷贝；
服务端地图资产 65 份 head 核对并行、图片 URL 批量并行、putImageBody 占用
检查改定点查询（旧版每存一张全表拉登记表）、地图收集改 inArray 定点查+
快照/构图 head 并行、导入判重只取 key 列。书包格式不变（仍 STORE、v2 分层），
旧包照常导入。无新增外部来源；原书数据不动。
补：新增批量存本体接口 putImageBodiesBatch（一次请求一批、占用整批一次查清、
并行存入），导入/复制的本体存入与快照/构图目标都走它；导入落库改批量插入
（条目/图片登记/地图各表多行插入、本体 head 核对并行）。仍是同一通用管线。
补2：多线程并发打包——Web Worker 池（内嵌 Blob 源码，线程数=
min(8, hardwareConcurrency-1)，ping 验证失败自动退回主线程同逻辑）并行
CRC/文本 deflate 轻压缩·解压/base64；照片本体 STORE 直存不强压，文本
JSON 才轻压缩。网络抓取并发与 CPU 线程分开自适应（抓取上限16、批量
存入4批并发），抓取与入包流水线重叠，进度按真实完成条目报；导入
base64 分波（60份/波）限内存。同一通用管线，大书小书、新建/导入的书
自动受益；书包仍 v2 分层，deflate 条目旧导入器本就兼容。

## 重复导入递增编号 (2026-12-22 Wong 反馈)

书架已有同一本书/同名书不再拦截导入：重复导入成新的一本，书名后加
递增数字找第一个空位（金丹遗府→金丹遗府2→金丹遗府3…，书名以数字
结尾时递增该数字），换新 bookUuid、本体独立，原书不动。内容不同仍
先让用户选覆盖更新/另存编号新书/取消；复制一本统一用编号命名，
不再加「（副本）」。判重检查 identical 不再阻断页面导入。

## 删除修复 + AI 批量接口 + 操作手册绑源码 (2026-12-22 Wong 要求)

删除失效修复：deleteBook 旧实现逐地图/沙盒串行删十几趟、漏删 map_backups 与
image_registry_backups、书不存在也返回 ok。改为先核对存在（不存在明确报错），
inArray + db.batch 一次清完全部表并返回真实计数；deleteEntity 同理核对存在、
级联批量删。页面删书成功提示带计数，菜单项改「删除这本书」。
AI 接口扫全软件后补齐批量层 `server/src/aiActions.ts`：aiGuide（操作指南绑源码）、
getBookOverview/listEntitiesLite/getEntity 轻量查询、bulkUpsertEntities（按
kind+title 判重幂等、整批校验）、bulkDeleteEntities/bulkSetArchived、
listMapMaterials 素材清单、bulkCreate/Update/DeleteFeatures、
bulkCreate/DeleteChapterLinks、bulkSetChapterPositions、
bulkAdd/DeleteSandboxElements；素材归属铁律服务端整批校验不绕过。
操作手册 `AI-GUIDE.md` 写进仓库根目录（数据模型/查写顺序/工作流/铁律/源码地图/
GitHub 恢复），AGENTS.md 加指针，apiCatalog 同步收录；缺文件头注释的源码文件补齐。
无新增外部来源；原书数据不动，验证只在沙盒副本上做。
