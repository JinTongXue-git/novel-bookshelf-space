# novel-bookshelf-space（代码仓）

小说素材空间（书架软件）的**当前源码**，2026-12-22 覆盖更新，旧版（source-original-repo / 复刻版 source）已删除，不再保留。

## 结构

```
README.md                 本说明
SOURCE-MANIFEST.json      每个源文件的字节数与 sha256（文本/二进制标注）
SOURCE-MANIFEST.txt       同上，纯文本版
restore-binaries.py       把 .b64 还原成二进制文件（见下）
source/                   空间源码根目录（原样放回 Muse 空间目录即可）
  AI-GUIDE.md             AI 操作手册（接手先读，与源码绑定）
  AGENTS.md / DATA-PLAN.md
  space.json / package.json / bun.lock / bunfig.toml / tsconfig.base.json
  client/                 React 客户端（src/ 源码，build.mjs，index.html）
  server/src/             server actions（actions.ts 接口、aiActions.ts 批量接口与指南、schema.ts 表结构）
  drizzle/                数据库迁移 SQL
  icon.webp.b64           空间图标（二进制，base64 存）
```

## 为什么有 .b64 文件

GitHub 快照推送只能传 UTF-8 文本，二进制文件（地图底图、地点标记、人物图等
webp/jpg 资产，共 150 个）以 `<原文件名>.b64` 的 base64 文本入仓，内容与原文件
逐字节一致。还原：

```bash
python3 restore-binaries.py source   # 把 source/ 下所有 .b64 解码回原文件名
```

解码后用 SOURCE-MANIFEST.json 里的 sha256 逐个核对即可确认无损。

## 不入仓的东西

node_modules、构建产物（client/dist、server/dist）、数据库（app.db）、
图片本体 blobs、审计截图、任何密钥——都不在仓里，也不需要：
依赖按 package.json 装，数据从 novel-data 仓导入书包恢复。

## 怎么重建空间

见元信息仓 wong-muse-handoff 的 README（一步步流程）。要点：新建 TypeScript
空间 → 把 source/ 内容原样放进空间目录 → 解码 .b64 → 构建 →
从 novel-data 仓组装书包 zip 导入 → compareBooks 对照验证。
操作数据前先读 source/AI-GUIDE.md，或调 aiGuide / apiCatalog 接口。
