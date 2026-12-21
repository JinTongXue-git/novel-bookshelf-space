# 小说素材空间（原版）图片管理彻查报告

时间：2026-12-21 23:31 CST 起实测。对象：原版「小说素材空间」
（slug `xiao-shuo-su-cai-kong-jian`），不是复刻的「书架空间」。
本次不改 UI、不改现有数据、不改数据结构，只复制源码 + 实测报告。

## 0. 先回答用户的问题

理解你要的：像素级复刻 = 原代码原样搬过去，不是照文字描述重写一个像的；
图片必须进统一数据结构管理，导出整本书时照片本体要跟着走，不能只剩一条
链接/引用，换个空间就丢图。

实测结论：**你的担心成立。** 图片本体在原版空间里存得好好的（见 §2），
但「导出整本书」这一步把图片全丢了（见 §3）：导出的 Markdown 里连图片
引用都没有，更没有本体。之前数据包里那 133 张图只有引用、克隆空间显示
不出来，就是这么丢的——不是图片没存，是导出没带。

## 1. 源码复制（像素级克隆的真正源头）

- 已把原版完整源码树原样复制到 `file/source-original/`，保持相对路径。
- 范围：全部源码与 build-time 素材（`client/src` 含 assets/map 图片、
  `server/src`、`drizzle`、根配置、AGENTS.md、DATA-PLAN.md）。
- 排除：构建产物（client/dist、client/dist-cvm、server/dist、*.tsbuildinfo）、
  运行数据（app.db*、blobs/、audits/、node_modules/、.harness/、
  .space-build*/）、外壳身份文件（icon.webp、.xmds-icon，克隆保留自己的）。
- 结果：**202 个文件，9,731,658 字节，逐文件 `cmp` 202/202 字节一致**，
  清单在 `file/SOURCE-ORIGINAL-MANIFEST.txt`（路径 + 字节数 + sha256）。
  其中图片素材 149 个文件、8,602,167 字节；代码/配置 53 个文件。
- 对照：之前文件仓 `file/source/` 是书架空间（复刻版）的源码，只有
  36 个文件、565,384 字节，**一张图片素材都没有**（art.ts 是 399 字节
  空壳，原版 8,045 字节；地图是单个 WorldMap.tsx，原版是
  map/WorldMapMerged.tsx 121,708 字节 + 整套地图素材）。
  这就是它只能「像」、不能像素级的原因：代码不同 + 素材缺席。
- 注意：`space.json` 原样复制，克隆时须改 name/slug 为克隆空间自己的身份。

## 2. 图片本体存哪、记录里存什么

图片分三类，管理方式各不相同，没有一张统一图片登记表：

### A. 数据库图片（封面/人物/图鉴）——本体在 blobs，记录存 key 不是链接

- 本体：空间的 blob 存储 `blobs/objects/`（实测 918 个对象、372,359,640
  字节，含下面所有类别与孤儿文件），`blobs/index.sqlite` 做 key→对象映射。
  不在 app.db 里，app.db 只存 key。
- 记录：`books.cover_key`、`entities.image_key` 存的是 blob key 字符串，
  如封面 `generated/913eee16-….webp`、上传图 `uploads/<时间戳>-<随机>.<ext>`。
  **不是 URL、不是外链。** URL 是读取时现生成的相对地址
  `./blobs/<base64(key)>`（actions.ts `blobUrl`/`toBook`/`toEntity`），
  只在本空间内有效，搬到别的空间毫无意义。
- 派生图：`image_variants` 表登记原图→thumb/medium 派生图的 key 映射
  （派生图本体也在 blobs，key 形如 `variants/<base64>/thumb.webp`），
  外加 blur 占位（data URI 存表里）、宽高、各档字节数。
  这是目前最接近「图片表」的东西，但它只是**压缩派生映射**，不是统一
  登记表：没有归属（哪本书/哪条记录）、没有 mime/sha256/来源/创建时间
  之外的管理字段，原图上传/生成时也不登记（uploadImage/generateImage
  只 put 本体、返回 key，靠调用方把 key 写进记录；调用方失败就成孤儿）。
- 实测数量（getImagePipeline + searchAtlas + listBooks）：
  - 被引用原图 **132 张** = 封面 1 + 人物 33（33/33 有图）+
    七图鉴 98（104 条中 98 有图，6 条无图）。
    （之前说的 133 应是早先计数；现在实测 132。）
  - 原图总字节 103,040,454（约 98.3MB，平均约 762KB/张）；
    thumb 合计 5,762,600；medium 合计 26,141,130。
  - 派生齐全：optimized 132/132，missing []。
  - `image_variants` 表实际 240 行，即 **108 行是已不被引用的旧图派生
    记录**（重生图后旧 key 没人清理）；blobs 里 918 个对象远多于
    132×3=396，差额是旧图/快照/备份/孤儿。**没有任何垃圾回收。**
  - 删书/删记录不删 blob 本体（deleteBook 只删 entities+books 行；
    全代码只有删地图备份时删 backup- 前缀 blob）。
- 逐张取回验证的边界（如实说明）：现有动作里没有「逐张 head 原图」的
  接口。getImagePipeline 对已有派生记录的图**不查原图本体是否存在**，
  missing [] 只证明派生图齐全；派生图是浏览器当初抓取原图本体后生成的
  （images.ts ensureVariants/backfill），证明登记当时 132 张本体都在；
  本次审计打开书架封面图正常加载、无破图。要做到「现在逐张证明本体
  可取回」，需新增校验动作（见 §4 方案第 4 条），本次未擅自加。

### B. 代码内置图片（build-time 素材）——本体在源码树，记录只存名字/key

- `client/src/art.ts`：封面 + 36 张定妆图（33 人物 + 3 图鉴）按**名称**
  匹配的默认图，数据库有 image_key 时优先用数据库图，没有才用它兜底。
  本体在 `client/src/assets/`（portraits/thumbs/medium）。
- 地图素材：`client/src/map/assets/`——主世界九宫格地形相片、落霞底图、
  52 个地点 sprite 文件、人物小人、快照九格图。地图地点记录
  `map_features.material` 存的是素材 key 字符串（如 `luoxia-camp`），
  靠前端素材表映射到打包进代码的图片文件。
- 这类图**不进数据库、不进 blobs**，只随源码走。所以只导出数据包、
  不带源码时，这类图必丢；带上 `source-original/` 就齐全（149 张都在）。

### C. 地图快照与备份图——本体在 blobs，备份包只带快照本体

- 快照本体在 blobs，key 为 `snapshot-cell-0..8`（主世界九格）、
  `snapshot-<mapId>-cell-0`（秘境）；`map_snapshot` 表只存保存时间。
- 地图备份（map_backups.payload）里快照存的是 blobKey 引用；页面
  「下载备份包」时客户端逐张抓取快照本体、以 base64 嵌入 JSON 的
  `snapshotImageData`——**这一条链是带本体的**。但备份清单里的
  `aiImages`（地形相片/地点小图/人物小人）只存引用 URL，不带本体
  （它们属于 B 类，随源码走）。

## 3. 导出整本书：丢图，丢在导出动作这一步

实测 `exportBook({bookId:1})`（《金丹遗府》）：

- 返回 `金丹遗府-备份.md`，Markdown 89,230 字符。
- 全文计数：`imageKey` 0、`coverKey` 0、`blobs` 0、`.webp/.jpg/.png` 0、
  `generated/` 0、`uploads/` 0、`http(s)://` 0、`![` 0、「封面」0、「图片」0。
- 代码原因（server/src/actions.ts exportBook）：它只拼文字段落
  （设定/人物/关系/大纲/图鉴/章节/伏笔/时间线等），从头到尾不读
  `cover_key`、`image_key`、`image_variants`，也不含地图数据与
  char_image 人物图集。**引用和本体一起丢，不是只丢本体。**
- `exportManuscript` 只导正文，本就无图（发平台用，合理）。
- `duplicateBook`（空间内复制一本书）把 image_key 原样抄给副本，
  同一空间内共用同一本体，能显示；但 key 出了本空间无意义。
- 原版**没有整书数据包导出/导入动作**（动作清单里无 import 类）。
  之前克隆验证用的数据包是外部组装的，只带了 imageKey 引用、没带
  blobs 本体，所以克隆空间 133 张图显示不出来。丢图点精确定位：
  **导出/组装数据包时没有把 blobs 本体一起打包**，存储层本身没丢。

## 4. 最小改造方案（先报告，未实施，等确认）

目标：统一图片登记 + 导出带本体 + 导入恢复，改动尽量小、不动现有 UI。

1. **统一图片登记表 `images`**（新表，不改旧字段）：
   `id`(uuid)、`book_id`、`owner_kind`/`owner_id`（book/entity/map）、
   `role`（cover/main/char_image/snapshot/…）、`blob_key`（唯一）、
   `mime`、`bytes`、`width`/`height`、`sha256`、`source`
   （upload/generated/build-asset）、`thumb_key`/`medium_key`、
   `created_at`。一次性回填：从 books.cover_key、entities.image_key、
   image_variants、快照 key 逐张登记并 head 校验本体；B 类内置图登记
   为 source=build-asset + 素材路径（本体随源码），或迁入 blobs 统一。
   之后 uploadImage/generateImage 必须先登记再返回 key。
2. **整书包导出 `exportBookPackage`**：包 = manifest.json（书 + 全部
   entities + 地图全表 + images 登记表）+ `images/` 本体文件。
   原图共约 98MB，单次动作返回装不下，按图分页：导出清单动作 +
   `getImageBody(key)` 逐张取 base64（带 sha256 校验），由页面或
   agent 组装成 zip/目录。可选只带 medium（约 25MB）或带原图；
   thumb/medium 可导入后重新派生，不必带。地图快照本体一并带。
3. **整书包导入 `importBookPackage`**：先逐张 put 本体（可沿用原 key
   或生成新 key 并建映射），再写书/entities/地图行并回填
   cover_key/image_key，登记 images 表，最后按清单核对张数 +
   sha256，缺一张明确报错不静默。按包 id/sha 幂等，重复导入不重复建。
4. **校验与清理**：`auditImages` 逐张 head 全部被引用原图+派生图，
   报告缺失与孤儿（当前已知 108 行旧派生记录 + 大量孤儿 blob）；
   清理只删确认无引用的，删书/删图改为引用计数归零才删本体。

实施顺序建议：先 4 的校验（只读）→ 1 登记表回填 → 2/3 导出导入 →
用克隆空间做「原版导出包 → 克隆导入 → 逐张核对显示」的闭环验证。

## 5. 改造实施结果（2026-12-21 23:38 CST，Wong 批准后）

- 新表 `images` 统一登记：编号/所属书/文件名/尺寸/用途/三档变体；
  记录存图片编号（books.cover_image_id / entities.image_id），
  cover_key/image_key 保留为本体 key 镜像（兼容旧代码路径，登记表为准）。
- 收编：先备份登记引用清单（image_registry_backups），再逐张登记。
  当前引用 132 张 + 恢复孤儿图 1 张（《青崖剑诀》·沈临渊所修，
  generated/9ce93489-…，22:42 旧清单 133 张中引用被清掉的一张）
  = **133 张全部收编**，原图总字节 103,863,960 与旧清单完全一致；
  auditImages 逐张 head：原图/thumb/medium 三档各 133/133，缺失 0。
- 整书包：书内「导出整本书包（含照片）」一键打包 zip
  （manifest/book/entities/maps/images-manifest + images/ 三档照片本体
  + 地图快照本体），实测《金丹遗府》导出成功提示「含 133 张照片本体
  与对照表」；书架「导入书包」逐张存回本体后导入，编号不变、引用
  自动对上，按 packageId 幂等。删书导回往返已用带图测试书验收
  （编号不变、imagesPresent 2/2、封面/人物图引用对上）。
- 服务端 getImageBody 因 blob URL 为相对路径取不到字节，已明确报错
  指向页面一键打包；agent 组装走 exportBookPackage 清单 + 页面 zip。
- source-original 已刷新为改造后源码（逐文件 cmp 一致，见清单）。
