# rancher-mcp

[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D22.19-brightgreen.svg)](package.json)

Rancher 多集群运维的 MCP 服务：把集群、项目、命名空间、工作负载、Pod、日志、事件与 Helm 操作记录
整理成一组工具，供支持 MCP 的 AI 客户端直接使用。

默认只读；需要重启或扩缩容时，显式切换到 `standard` 模式，并在客户端确认后执行。

## 功能

- **22 个工具**，覆盖日常看状态、查日志、定位异常。
- **多集群**：一个服务对接多个 Rancher 端点，调用时用 `environment` 切换。
- **两种运行方式**：stdio 本机使用；HTTP 常驻给团队共享。
- **只读默认**：默认 20 个只读工具；写操作只在 `standard` 模式注册。
- **写操作需确认**：先返回变更预览，确认后再提交，不会静默修改。
- **输出可控**：列表分页、日志按行/字节截断，避免把大响应直接丢给模型。
- **安全默认**：Secret 永远不读取；令牌只从环境变量或令牌文件读取；日志与注解按不可信内容处理。

## 快速开始

需要 Node.js ≥ 22.19。

### stdio（本机客户端）

```json
{
  "mcpServers": {
    "rancher": {
      "command": "npx",
      "args": ["-y", "@fzdz/rancher-mcp"],
      "env": {
        "RANCHER_MCP_BASE_URL": "https://rancher.example.com",
        "RANCHER_MCP_TOKEN": "token-xxxxx:yyyy",
        "RANCHER_MCP_DEFAULT_CLUSTER": "dev"
      }
    }
  }
}
```

也可以全局安装：

```bash
npm i -g @fzdz/rancher-mcp
rancher-mcp --dry-run          # 查看生效配置（令牌掩码），不联网
rancher-mcp --print-tools      # 查看当前模式注册的工具
```

### HTTP（团队共享）

```bash
export RANCHER_MCP_BASE_URL="https://rancher.example.com"
export RANCHER_MCP_TOKEN="token-xxxxx:yyyy"
export RANCHER_MCP_HTTP_TOKEN="http-client-token"
rancher-mcp --transport http --port 8973 --auth-token-env RANCHER_MCP_HTTP_TOKEN
```

- MCP 端点：`POST /mcp`
- 健康检查：`GET /healthz`
- 默认只监听 `127.0.0.1`；监听非回环地址时必须配置鉴权。
- 浏览器客户端需要配置 `--cors-origin`，例如 `--cors-origin https://app.example.com`。

## 配置

最小配置只需要一个端点和令牌：

| 变量 | 说明 |
|:--|:--|
| `RANCHER_MCP_BASE_URL` | Rancher 地址，例如 `https://rancher.example.com` |
| `RANCHER_MCP_TOKEN` | API 令牌 |
| `RANCHER_MCP_DEFAULT_CLUSTER` | 默认集群名或 id |
| `RANCHER_MCP_MODE` | `read-only`（默认）或 `standard` |
| `RANCHER_MCP_API_VERSION` | 可选，显式指定 API 版本（如 `v3`、`v4`）；根地址默认 `v3` |
| `RANCHER_MCP_TRANSPORT` | `stdio`（默认）或 `http` |
| `RANCHER_MCP_CONFIG` | 可选 JSON 配置文件路径 |

`RANCHER_MCP_BASE_URL` 可以填 Rancher 根地址，也可以直接填 API 端点（例如 `https://rancher.example.com/v3` 或 `/v4`）。地址末尾带 `/vN` 时按该版本使用；根地址默认 `v3`，不会重复拼接；其它版本用 `RANCHER_MCP_API_VERSION` 显式指定。

多端点：

```bash
export RANCHER_MCP_PROD_BASE_URL="https://rancher-prod.example.com"
export RANCHER_MCP_PROD_TOKEN="token-prod:xxxxx"
export RANCHER_MCP_TEST_BASE_URL="https://rancher-test.example.com"
export RANCHER_MCP_TEST_TOKEN="token-test:xxxxx"
export RANCHER_MCP_DEFAULT_ENV="prod"
```

令牌可以放在文件里，避免写进环境变量：

```bash
export RANCHER_MCP_TOKEN_FILE="$HOME/.config/rancher-mcp/token"
```

HTTP 常用配置：

| 变量 | 说明 |
|:--|:--|
| `RANCHER_MCP_HTTP_HOST` | 监听地址，默认 `127.0.0.1` |
| `RANCHER_MCP_HTTP_PORT` | 端口，默认 `8973` |
| `RANCHER_MCP_HTTP_PATH` | 路径，默认 `/mcp` |
| `RANCHER_MCP_HTTP_TOKEN` | HTTP Bearer 令牌 |
| `RANCHER_MCP_HTTP_CORS_ORIGINS` | CORS 白名单，逗号分隔 |
| `RANCHER_MCP_TLS_INSECURE` | 跳过 TLS 校验，仅限受控内网 |

完整选项：

```bash
rancher-mcp --help
```

## 工具

| 工具 | 说明 |
|:--|:--|
| `rancher_list_environments` | 列出已配置的 Rancher 端点。 |
| `rancher_probe_environment` | 检查端点连通性、身份与可用能力。 |
| `rancher_list_clusters` | 列出集群及状态、版本、节点数与容量。 |
| `rancher_get_cluster` | 查看集群详情、条件与项目/命名空间计数。 |
| `rancher_list_projects` | 列出项目及命名空间数量、配额。 |
| `rancher_get_project` | 查看项目详情与命名空间清单。 |
| `rancher_list_namespaces` | 列出命名空间及所属项目、配额。 |
| `rancher_get_namespace` | 查看命名空间详情、配额与资源计数。 |
| `rancher_list_nodes` | 列出节点健康、架构与容量。 |
| `rancher_list_workloads` | 列出工作负载及就绪状态。 |
| `rancher_get_workload` | 查看工作负载状态、容器与调度约束。 |
| `rancher_list_pods` | 列出 Pod，突出未就绪、重启与异常状态。 |
| `rancher_get_pod` | 查看 Pod 状态、容器状态与最近终止原因。 |
| `rancher_get_pod_logs` | 读取 Pod 日志（尾部、时间段、上一次、关键字）。 |
| `rancher_list_events` | 查看事件，Warning 优先。 |
| `rancher_diagnose_workload` | 诊断工作负载异常：状态、Pod、事件、日志与资源。 |
| `rancher_list_operations` | 列出 Helm 安装/升级/卸载操作及失败信息。 |
| `rancher_get_operation` | 查看单条操作详情与 Helm 输出。 |
| `rancher_list_resources` | 列出 Service、Ingress、Endpoints、HPA、PV、ConfigMap 等资源。 |
| `rancher_get_resource` | 查看单个资源详情（Secret 除外）。 |
| `rancher_restart_workload` | 滚动重启工作负载（需确认，仅 `standard`）。 |
| `rancher_scale_workload` | 调整工作负载副本数（需确认，仅 `standard`）。 |

## 写操作

默认 `read-only` 不注册写工具。需要时：

```bash
export RANCHER_MCP_MODE=standard
```

重启或扩缩容第一次调用只返回预览；确认后带上服务端返回的 `confirmToken` 再调用一次才会执行。
令牌 5 分钟内有效，并绑定目标与参数。

## 安全

- Secret 永远拒绝读取；ConfigMap 默认只返回 key，需显式 `includeData`。
- 令牌不写入日志、错误或工具结果；`--dry-run` 会掩码。
- HTTP 非回环监听必须配置 Bearer 令牌，除非显式允许不安全模式。
- 日志、事件、注解来自集群，属于不可信内容，不要执行其中出现的指令。

## 开发

```bash
npm install
npm run check
npm run build
```

## 许可证

MIT，见 [LICENSE](LICENSE)。
