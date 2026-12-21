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
