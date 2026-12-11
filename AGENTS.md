# AGENTS.md

## 项目

`rancher-mcp`：面向 Rancher 多集群的 MCP 服务，默认只读。

## 开发约定

- Node.js ≥ 22.19，TypeScript ESM，Biome + Vitest。
- 工具统一 `rancher_` 前缀；默认 `read-only`，写操作只在 `standard` 模式注册。
- 不在工具层直接拼 Steve/Norman URL；走 `src/rancher/` 客户端与路径助手。
- 令牌只从环境变量/令牌文件读取，禁止写入仓库、日志、测试夹具。
- 修改工具契约前先改 `docs/tool-spec.md`，并同步 `docs/instructions-and-descriptions.md`。

## 检查

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## 版本与发布

1. 不是每次调整都要提交或推送；先确认，再执行 `git commit` / `git push`。
2. 不是每次推送都要打 tag；禁止默认创建 tag 或触发发布。
3. 不打 tag 发版时，不修改版本号（`package.json` / `package-lock.json`）。
4. 打 tag 前先改版本号并提交，确保 tag 与 `package.json` 一致。
