# Changelog

## 0.1.1

### Changed

- 通过 GitHub Actions OIDC 可信发布，npm 包带 provenance。
- 写操作统一使用命名空间原生路径，修复部分环境下 PATCH 被按集群级鉴权的问题。
- 文档脱敏与契约校对；发布说明、CI、CodeQL 与依赖审查流程补齐。

### Fixed

- 显式配置 `RANCHER_MCP_HTTP_TOKEN_ENV` 但变量缺失时不再静默启动。
- 通用资源只接受白名单类型，Secret 始终拒绝。

## 0.1.0

### Added

- Rancher MCP 服务，支持 stdio 与 Streamable HTTP。
- 22 个工具：端点探测、集群/项目/命名空间/节点、工作负载、Pod、日志、事件、诊断、
  Helm 操作记录、通用资源，以及受控的重启与扩缩容。
- 多端点配置、令牌文件、只读默认模式与写操作确认流程。
- 单元测试与 CI。
