# Building this web artifact

This directory is a web artifact — a TypeScript space: a React client in
`client/`, server actions in `server/src/actions.ts`, the schema in
`server/src/schema.ts`, and Drizzle SQL migrations in `drizzle/` (see
`space.json` for its runtime and slug).

Build, audit, and ship it only through the web-artifact tools your builder
instructions describe. Do not hand-edit the built bundle under
`~/workspace/ts-spaces/<slug>/.space-build/`, and do not `bun run build`:
neither publishes the artifact.

If you are not the builder subagent (for example, the main assistant landed
here), do not build from this directory. List the existing artifacts and
request a change by describing the edit — that spawns a builder to do the
work.

## This artifact's data

This artifact's data lives in `~/workspace/ts-spaces/<slug>/app.db`, managed by
the app. If you are the main agent, follow your own Artifacts instructions for
reading and changing a web artifact's records. Do not run sqlite or scripts
against `~/workspace/ts-spaces/<slug>/app.db`.

## AI 操作手册

操作本空间数据（写章、改设定、批量增删条目/地图素材、导出导入）前先读
`AI-GUIDE.md`（与源码绑定，随仓库走），或调 `aiGuide` / `apiCatalog` 接口。
批量接口在 `server/src/aiActions.ts`；接口或数据模型变化时同步更新
AI-GUIDE.md、aiActions 指南正文与 actions.ts 的 API_CATALOG。
