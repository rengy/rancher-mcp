# Rancher MCP 服务设计方案

> 设计基线文档；示例中的地址、集群与工作负载均为占位，最终行为以代码和 README 为准。

> 版本：**v0.1（设计草案，待确认后进入编码）**
> 目标环境：`https://rancher.example.com`（Rancher **v2.13.1**，实测于 2026-12-11）
> 参考实现：`../jenkins-mcp`（多环境、confirm-token、模式闸门）、`../redmine-mcp`（分层、分页信封、配置校验）、`../exchange-owa-mcp`（传输层测试、错误嵌套、脱敏）
> 前置产物：**[`api-compatibility.md`](./api-compatibility.md)**（真机实测证据）、**[`tool-spec.md`](./tool-spec.md)**（22 个工具的参数契约）

---

## 1. 目标与非目标

### 1.1 目标

1. **一个可发布的 npm 包 `rancher-mcp`**：`rancher-mcp` 命令直接启动，`npx -y rancher-mcp` 零安装启动（npm 上该名字截至 2026-12-11 **未被占用**，见 §2.1）；
2. **stdio 与 streamable-http 双传输**，同一份代码运行时二选一；
3. **面向运维排障的只读工具集**：集群 → 项目 → 命名空间 → Deployment/StatefulSet → Pod → 日志 → 事件 → 诊断，覆盖“看状态、看日志、查问题”的主路径；
4. **对 Rancher 2.x（重点 2.13）多集群环境稳定可用**，差异收敛在 client 与 DTO 层；
5. **架构与团队三个 MCP 仓库同构**，复用既有配置、日志、错误、测试、发布约定；
6. **默认只读、默认拒绝大响应**：单次工具调用响应有明确体积预算，绝不把 Rancher 的 7–9 MB 原始列表直接丢给模型。

### 1.2 非目标

- 不做 Harvester、Fleet、Helm、Rancher 用户/令牌/角色管理等管理面功能（`rancher-mcp-server` 做了，但对本团队场景是噪声）；
- 不在 v1 做写操作（重启/扩缩容/删除），M5 可选，需单独确认；
- 不做 `kubectl exec`、端口转发、文件上传下载、Pod 交互式 attach；
- 不做 Web UI、不做持久化数据库、不做跨集群审计；
- 不做 OAuth2 代理透传（v1 用静态 Bearer Token；后续可移植 `request-context` 模式）。

---

## 2. 命名与发布形态

### 2.1 包与命令（需求 1 的落地方式）

| 项 | 值 | 说明 |
|:--|:--|:--|
| 包名 | **`rancher-mcp`** | 实测 `npm view rancher-mcp` 返回 `E404`，名字可用 |
| `bin` | `{"rancher-mcp": "dist/index.js"}` | 单 bin，名即命令 |
| `mcpName` | `io.github.fzdz/rancher-mcp` | MCP Registry 标识（与 exchange-owa 一致；如统一到 `fzdz` 需确认） |
| 服务名（`McpServer.name`） | `rancher-mcp` | 与主 bin 一致 |
| 默认 HTTP 端口 | **8973** | 避开 jenkins 8971、redmine 8972、owa 3000 |
| Node 引擎 | `>=22.19.0` | 与 jenkins/redmine 对齐；`npx` 用户需 Node 22+ |
| 版本 | `0.1.0` | 首个可发布版本 |

启动形态：

```bash
rancher-mcp                                  # 默认 stdio，读环境变量/配置文件
rancher-mcp --transport http --port 8973     # streamable-http
npx -y rancher-mcp                           # 零安装（npx 直接命中包名）
npx -y rancher-mcp --print-tools             # 输出工具清单，不联网
npx -y rancher-mcp --probe-env default       # 真机连通性/身份自检后退出
```

> **决策记录**：需求写的是 `npx rancher-mcp`，这要求 npm 包名就是 `rancher-mcp`（`npx @fzdz/rancher-mcp` 是另一条命令）。两者只能二选一；若团队要求统一 `@fzdz` 作用域，则需求 1 的写法要相应改为 `npx @fzdz/rancher-mcp`。本方案默认取 `rancher-mcp`。

### 2.2 运行形态

```
redmine-mcp 的形态 + jenkins-mcp 的模式闸门：
  --transport stdio|http     传输二选一
  --mode read-only|standard
  --toolsets discovery,inventory,workloads,pods,diagnose,generic
```

`--print-tools`、`--dry-run`、`--probe-env` 都在传输启动前完成，stdout 输出、退出码 `0/1/2`（正常/探测失败/配置错误）。

---

## 3. 与流行 Rancher MCP 实现的对比（需求 3）

| 维度 | `@futuretea/rancher-mcp-server`（Go，0.9.x） | `rancher-mcp-server`（mrostamii，Go，0.10.x） | `mcp-rancher-log`（0.1.0） | **本方案（TS）** |
|:--|:--|:--|:--|:--|
| 传输 | stdio + SSE + streamable-http，OAuth 透传 | stdio + streamable-http（容器） | stdio | stdio + streamable-http |
| 工具面 | Steve 通用 CRUD + Norman 集群/项目；table/yaml/json | 4 大 toolset（harvester/rancher/kubernetes/helm/fleet），50+ 工具 | 仅 Pod 日志 | **22 个场景化工具**，只读 20 + 写 2（默认不注册） |
| 多集群 | 强（cluster 参数 + kubeconfig 直连） | 强（cluster 参数） | 弱 | 强（cluster id/name 解析 + 默认集群） |
| 项目/命名空间 | 弱（只有列表） | 中 | 无 | **强**（项目↔命名空间双向、不可见项目兜底） |
| 日志 | `kubernetes_logs`，tail/since，无 grep，无体积预算 | 有，限制多 | 专精 | **tail/since/previous/grep/字节预算/截断游标** |
| 排障编排 | 无（模型自己拼） | 有 describe/events/capacity | 无 | **`diagnose_workload` 一次拿全**（状态+Pod+事件+失败容器日志+节点） |
| 输出控制 | output_filters 去 managedFields | mask 敏感字段 | 无 | 投影 DTO + 256 KB 响应预算 + 列表分页 |
| 安全默认 | 只读默认、写开关 | 只读默认、destructive 闸门 | — | 只读默认 + 模式闸门 + Secret 脱敏 + 令牌只从 env/file |
| 生态适配 | 英文、通用 | 英文、通用 | 英文 | **中文摘要 + 团队仓库同构 + 内网 Rancher 实测** |

**采纳**：只读默认、`--read-only` 式模式闸门、cluster 必填参数、Steve（`/v1`）+ Norman（`/v3`）双 API、`--print-tools`、stdio/HTTP 双传输、敏感字段脱敏。

**不采纳**：通用 CRUD/Helm/Fleet/Harvester 大而全工具面（工具越多，模型选错概率越高）；table/yaml 多格式输出（结构化 JSON + 中文摘要足够）；OAuth 透传（v1 复杂度不划算）。

**差异化**：以“一次调用回答一个排障问题”为目标设计工具，而不是把 kubectl 子命令逐条翻译。

---

## 4. 目标环境实测画像（需求 4）

### 4.1 基本事实

| 项 | 实测值 |
|:--|:--|
| Rancher 版本 | **v2.13.1**（`/v3/settings/server-version`） |
| API 根 | `/v3`（Norman，288 个 schema）+ `/k8s/clusters/{id}/v1`（Steve） |
| 当前身份 | `u-demo`（`/v3/users?me=true`） |
| 集群 | 4 个：`c-demo2`(stage)、`c-demo3`(test)、`c-demo1`(dev)、`c-demo4`(dev-kunpeng)，全部 `active`，K8s v1.34.3 |
| 项目 | 当前身份可见 9 个（4 集群合计）；dev 集群 3 个，但命名空间引用了 16 个 projectId（**项目可见性 ≠ 命名空间可见性**） |
| 命名空间 | dev 集群 207 个 |
| 工作负载 | dev 集群 695 Deployment、187 StatefulSet、741 Pod |
| 节点 | dev 集群 61 个 |
| metrics-server | **可用**（`/v1/metrics.k8s.io.nodes`、`/v1/metrics.k8s.io.pods`） |
| Pod 日志 | 走 `/k8s/clusters/{id}/api/v1/.../log`，`text/plain` 正常 |

### 4.2 体积与耗时（设计预算的依据）

| 调用 | 条数 | 响应体积 | 耗时 |
|:--|--:|--:|--:|
| `/v3/clusters` | 4 | 45 KB | 0.24 s |
| `/v3/projects?limit=200` | 9 | 46 KB | ~0.3 s |
| `/v3/clusters/c-demo1/projects` | 3 | 17 KB | ~0.3 s |
| `/v1/namespaces`（dev） | 207 | **472 KB** | 0.38 s |
| `/v1/apps.deployments`（dev，全命名空间） | 695 | **7.16 MB** | 2.67 s |
| `/v1/apps.statefulsets`（dev，全命名空间） | 187 | 2.24 MB | 1.10 s |
| `/v1/pods`（dev，全命名空间） | 741 | **9.46 MB** | 3.58 s |
| `/v1/pods?filter=metadata.namespace=demo` | 37 | 406 KB | 0.46 s |
| `/v1/apps.deployments?filter=metadata.namespace=demo` | 21 | 182 KB | 0.26 s |
| `/v1/nodes`（dev） | 61 | 984 KB | 0.50 s |
| `/v1/events?filter=metadata.namespace=demo` | 14 | 35 KB | 0.30 s |
| `/v1/metrics.k8s.io.nodes` | 61 | 53 KB | 0.75 s |
| Pod 日志 `tailLines=5` | 5 行 | 0.9 KB | 0.29 s |

**三个直接结论**：

1. **必须默认限定命名空间**。全命名空间列表 7–9 MB，虽然不会压垮进程，但会挤爆模型上下文，且 2.7–3.6 s 的延迟对多轮排障不可接受。全命名空间必须显式 `allNamespaces: true`。
2. **必须投影 DTO**。单条 Pod 原始 JSON 约 10 KB，其中 `metadata.managedFields` 就占 4.8 KB；投影后单条 200–400 B，207 个命名空间从 493 KB 压到 13.5 KB。
3. **必须有短 TTL 缓存**。模型排障时常连续调用“列表 → 详情 → 日志 → 事件”，同一份列表在 10 s 内复用的收益极高。

### 4.3 关键兼容性坑（详见 `api-compatibility.md`）

| # | 现象 | 对设计的影响 |
|:--|:--|:--|
| Q1 | Steve 的 `limit`/`continue`/`sort` 被忽略：`?limit=3` 仍返回 695 条 | 分页只能由 MCP 自己做（`limit`+`offset` 作用在投影后的数组上） |
| Q2 | Steve 多字段 `filter` 不可靠：`namespace+name` 返回整个命名空间；`namespace+state` 返回 163（既不是 37 也不是 131） | **每次只用一个 filter 字段**，其余条件客户端过滤 |
| Q3 | `labelSelector`/`fieldSelector`/`projects=`/`excludeFields`/命名空间子路径全部无效或 404 | 标签筛选在客户端做；项目筛选先解析成命名空间 |
| Q4 | Pod 日志不在 Steve：`/v1/pods/{ns}/{name}/log` 返回 Pod 对象（200 JSON） | 日志走原生代理 `/api/v1/.../log`（`text/plain`） |
| Q5 | 原生代理的 RBAC 与 Steve 不一致：Steve 能列 Pod，原生代理 `list pods` 403，但读日志 200 | 每个操作独立降级，不能假设“能列就能读日志” |
| Q6 | 不存在的集群返回 **401**（空 body）而不是 404；不存在的命名空间/Pod 返回 **403**（RBAC 先于存在性） | 错误映射要按 `code+路径` 区分，不能只看状态码 |
| Q7 | Norman 的 `limit`+`marker` 分页有效（100/页），Steve 无效 | 集群/项目/命名空间用 Norman 或一次性 Steve，分页逻辑分两条路径 |
| Q8 | 项目可见性受限：dev 集群只可见 3 个项目，但命名空间引用 16 个 projectId | `list_projects` 要并上“命名空间里出现但不可见”的项目，标记 `accessible:false` |
| Q9 | 命名空间的 projectId 有两处：label 里是 `p-xxx`，annotation 里是 `c-xxx:p-xxx` | 统一归一化为 `c-xxx:p-xxx` |
| Q10 | 响应里 `metadata.managedFields`、`kubectl.kubernetes.io/last-applied-configuration` 占比极高 | 投影时统一剔除 |

---

## 5. 总体架构

### 5.1 分层

```
┌──────────────────────────────────────────────────────────────┐
│ transports/  stdio.ts | http.ts                              │ ← 只依赖 server + app
├──────────────────────────────────────────────────────────────┤
│ server.ts    McpServer + instructions + registerTools        │
│ tools/       registry.ts + <toolset>/*.ts（22 个，一文件一工具）│ ← 只依赖 AppContext
├──────────────────────────────────────────────────────────────┤
│ services/    cluster | project | namespace | workload | pod |│ ← 策略、编排、投影、缓存
│              log | event | diagnose | resource | write       │
├──────────────────────────────────────────────────────────────┤
│ rancher/     client.ts | steve.ts | norman.ts | dto.ts |     │ ← 协议适配，不含业务语义
│              errors.ts | paths.ts | resolve.ts | metrics.ts  │
├──────────────────────────────────────────────────────────────┤
│ config/      schema.ts | load.ts | secrets.ts                │
│ infra/       logger | redact | version | time | cache |      │
│              confirm-token | async | size                    │
└──────────────────────────────────────────────────────────────┘
```

三条强约束（照抄参考仓库）：

1. `tools/` 不 import 任何 transport；
2. `services/` 不 import `CallToolResult`；
3. `transports/` 不 import 具体工具。

### 5.2 调用链

```
index.ts → main.ts → cli.parse + config.loadConfig
                   → createLogger + createAppContext
                   → transports/{stdio|http}.start(ctx)
                        → server.createMcpServer(ctx)           // 每会话/请求新建
                             → registry.registerTools(selectTools(cfg))
                                  → tool.handler(args, ctx)
                                       → services/* → rancher/{steve|norman}.ts
                                            → https://rancher.example.com/{k8s/clusters/{id}/v1|v3}/...
```

### 5.3 目录骨架

```
rancher-mcp/
├── src/
│   ├── index.ts                 # bin 壳：shebang + main() + 退出码
│   ├── main.ts                  # CLI → 配置 → 日志 → 传输 → 信号
│   ├── app.ts                   # AppContext（config/logger/envs/cache/startedAt）
│   ├── server.ts                # McpServer + instructions + registerTools
│   ├── cli.ts                   # node:util parseArgs
│   ├── instructions.ts          # 给模型的服务端说明（12~16 行）
│   ├── config/  schema.ts load.ts secrets.ts
│   ├── infra/   logger.ts redact.ts version.ts time.ts async.ts cache.ts confirm-token.ts
│   ├── rancher/ client.ts http.ts norman.ts steve.ts metrics.ts dto.ts errors.ts paths.ts resolve.ts
│   ├── services/ cluster-service.ts project-service.ts namespace-service.ts
│   │             workload-service.ts pod-service.ts log-service.ts event-service.ts
│   │             diagnose-service.ts resource-service.ts write-service.ts
│   ├── tools/
│   │   ├── types.ts registry.ts
│   │   ├── shared/ args.ts pagination.ts result.ts
│   │   ├── discovery/*.ts  inventory/*.ts  workloads/*.ts
│   │   ├── pods/*.ts  diagnose/*.ts  generic/*.ts
│   └── transports/ stdio.ts http.ts
├── test/
│   └── unit/        config · probe · projections · runtime · inventory · http · write · registry
├── docs/            design · tool-spec · review · compatibility · instructions · operations
└── package.json tsconfig.json biome.json vitest.config.ts AGENTS.md CHANGELOG.md README.md LICENSE
```

---

## 6. 配置系统

### 6.1 加载顺序

`默认值 < 配置文件 < 环境变量 < CLI`；配置文件仅从 `--config` / `RANCHER_MCP_CONFIG` 加载，不再隐式读取当前目录或 home。未提供路径视为 `{}`；显式路径不存在直接报错。配置错误一次性全量收集后 `exit 2`，不做“改一个报一个”。

### 6.2 环境变量（与 `rancher-mcp-server` 的命名保持兼容）

| 变量 | 默认 | 说明 |
|:--|:--|:--|
| `RANCHER_MCP_BASE_URL` | `https://rancher.example.com` | Rancher 地址（必须 https，本机可放宽） |
| `RANCHER_MCP_TOKEN` | — | 持有者令牌 `token-xxx:secret` |
| `RANCHER_MCP_TOKEN_FILE` | — | 从文件读令牌（权限建议 600） |
| `RANCHER_MCP_TOKEN_ENV` | — | 间接引用另一个环境变量名 |
| `RANCHER_MCP_DEFAULT_CLUSTER` | 空 | 默认集群（id 或 name），省略时工具必须显式传 `cluster` |
| `RANCHER_MCP_TRANSPORT` | `stdio` | `stdio` / `http` |
| `RANCHER_MCP_MODE` | `read-only` | `read-only` / `standard` |
| `RANCHER_MCP_API_VERSION` | — | 显式 API 版本（`v3` / `v4` / `v5`…）；地址带版本时以地址为准，根地址默认 `v3` |
| `RANCHER_MCP_TOOLSETS` | 全部只读 | 逗号分隔 |
| `RANCHER_MCP_TIMEOUT_MS` | `30000` | 单请求超时（5 000–120 000） |
| `RANCHER_MCP_CONCURRENCY` | `6` | 每集群并发（1–16） |
| `RANCHER_MCP_CACHE_TTL_MS` | `10000` | 列表缓存 TTL，`0` 关闭 |
| `RANCHER_MCP_MAX_RESPONSE_BYTES` | `262144` | 单次响应预算（64 KB–1 MB） |
| `RANCHER_MCP_MAX_LIST_ITEMS` | `200` | 列表上限 |
| `RANCHER_MCP_LOG_BYTES` | `262144` | 单次日志上限 |
| `RANCHER_MCP_TLS_INSECURE` | `false` | 跳过证书校验（会打印警告） |
| `RANCHER_MCP_CA_FILE` | — | 自定义 CA |
| `RANCHER_MCP_HTTP_HOST` / `_PORT` / `_PATH` | `127.0.0.1` / `8973` / `/mcp` | HTTP 监听 |
| `RANCHER_MCP_HTTP_TOKEN` / `_HTTP_TOKEN_ENV` | — | HTTP 入口 Bearer 鉴权 |
| `RANCHER_MCP_HTTP_CORS_ORIGINS` | 空 | CORS 白名单 |
| `RANCHER_MCP_LOG_LEVEL` / `_LOG_FORMAT` | `info` / `pretty` | 日志 |
| `RANCHER_MCP_CONFIRM_SECRET` | 随机 | 写操作确认令牌签名密钥 |

多环境：`RANCHER_MCP_{ENV}_BASE_URL` / `_TOKEN`，例如 `RANCHER_MCP_PROD_BASE_URL`；`RANCHER_MCP_ENVIRONMENTS=dev,prod` 可限制加载的端点。单环境时环境名固定 `default`。

### 6.3 配置文件样例

```json
{
  "transport": "stdio",
  "mode": "read-only",
  "toolsets": ["discovery", "inventory", "workloads", "pods", "diagnose", "generic"],
  "endpoints": {
    "default": {
      "label": "开发环境",
      "baseUrl": "https://rancher.example.com",
      "tokenEnv": "RANCHER_MCP_TOKEN",
      "defaultCluster": "dev",
      "tls": { "verify": true },
      "timeoutMs": 30000,
      "concurrency": 6
    }
  },
  "limits": { "maxResponseBytes": 262144, "maxListItems": 200, "logBytes": 262144 },
  "cache": { "ttlMs": 10000, "maxEntries": 300 },
  "log": { "level": "info", "format": "pretty" }
}
```

`--dry-run` 输出生效配置，令牌经 `maskSecret()` 处理为 `token-xxx…xxxx`。

---

## 7. 传输层（需求 2）

### 7.1 选择机制

`--transport <stdio|http>` > `RANCHER_MCP_TRANSPORT` > 配置文件 > 默认 `stdio`。`main.ts` 只有一处分叉，两种实现同一 `RunningTransport { close(): Promise<void> }` 接口。

### 7.2 stdio

```ts
const handle = serveStdio(() => createMcpServer(ctx), { onerror: ... });
```

**硬约束**：stdout 只留给 JSON-RPC；日志、警告、探测输出一律 stderr；`--help/--version/--print-tools/--dry-run` 的 stdout 输出发生在传输启动之前。

### 7.3 streamable-http

- 路径 `/mcp`，端口 `8973`，默认绑定 `127.0.0.1`（容器里显式 `0.0.0.0`）；
- `GET /healthz` 免鉴权：`{status, version, transport, uptime_s, endpoints, defaultCluster, tools, lastProbe}`（不主动探测，避免健康检查拖慢）；
- 可选 Bearer 鉴权（`timingSafeEqual`），失败 401 + `WWW-Authenticate: Bearer error="invalid_token"`；
- CORS 白名单回显 `Origin` + `Vary: Origin`，`OPTIONS` 204，暴露 `MCP-Session-Id`；
- 无应用层 session 状态（`createMcpHandler` 每次新建 `McpServer`），进程重启即断连；
- 非回环监听且未配置鉴权时**拒绝启动**，需显式 `--allow-insecure-http`（照抄 jenkins）。

### 7.4 客户端配置示例

```json
{
  "mcpServers": {
    "rancher": {
      "command": "npx",
      "args": ["-y", "rancher-mcp"],
      "env": {
        "RANCHER_MCP_BASE_URL": "https://rancher.example.com",
        "RANCHER_MCP_TOKEN": "token-xxxxx:yyyy",
        "RANCHER_MCP_DEFAULT_CLUSTER": "dev"
      }
    }
  }
}
```

---

## 8. 工具清单（需求 5）

前缀统一 `rancher_`；参数 camelCase；时间 ISO-8601（`Asia/Shanghai`）并保留毫秒原值；列表统一 `{items,total,limit,offset,hasMore,nextOffset}` 信封。完整参数契约见 [`tool-spec.md`](./tool-spec.md)。

### 8.1 发现类（2）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_environments` | 列出已配置的 Rancher 端点（不联网） |
| `rancher_probe_environment` | 版本、身份、默认集群、集群数、metrics/日志能力、延迟、问题清单 |

### 8.2 清单类（7）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_clusters` | 集群列表：状态、K8s 版本、节点数、CPU/内存 分配 vs 可分配 |
| `rancher_get_cluster` | 集群详情：conditions、项目/命名空间计数、容量、UI 链接 |
| `rancher_list_projects` | 项目列表：显示名、命名空间数、资源配额、`accessible` |
| `rancher_get_project` | 项目详情 + 命名空间清单 + 配额 |
| `rancher_list_namespaces` | 命名空间列表：所属项目、状态、配额 |
| `rancher_get_namespace` | 命名空间详情 + 配额 + 可选资源计数 |
| `rancher_list_nodes` | 节点：Ready、压力条件、角色、容量、Pod 数、Kubelet 版本 |

### 8.3 工作负载（2）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_workloads` | `kind=deployment\|statefulset\|daemonset\|job\|cronjob`，按命名空间/项目/名称过滤；返回期望/就绪/更新/可用、镜像、条件 |
| `rancher_get_workload` | 单工作负载详情：状态、conditions、容器（镜像/资源/探针）、更新策略、可选 Pod 列表与事件 |

### 8.4 Pod（3）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_pods` | 按命名空间/项目/工作负载/节点/阶段/健康状态过滤；返回 `ready`、重启数、容器状态原因、所属控制器 |
| `rancher_get_pod` | 单 Pod 详情：状态、条件、容器状态（waiting/terminated/lastState）、资源、节点、owner 链、可选事件与 metrics |
| `rancher_get_pod_logs` | 日志：`container`/`tailLines`/`sinceSeconds`/`sinceTime`/`previous`/`timestamps`/`grep`，带字节预算与截断标记 |

### 8.5 事件与诊断（4）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_events` | 事件：按命名空间/项目/对象/类型/时间过滤，按 `lastTimestamp` 倒序，Warning 优先 |
| `rancher_diagnose_workload` | **一次调用完成排障**：工作负载状态 → Pod 健康 → Warning 事件 → 失败容器最近日志 → 节点压力 → 结论清单 |
| `rancher_list_operations` | Helm 安装/升级/卸载操作记录：动作、release、失败与否、时间 |
| `rancher_get_operation` | 单条操作详情 + Helm 输出，回答“升级卡在哪一步” |

### 8.6 通用资源（2，只读）

| 工具 | 作用 |
|:--|:--|
| `rancher_list_resources` | 任意 Steve 类型的列表（services、ingresses、configmaps、pvc 等），投影 + 分页；`secrets` 默认拒绝 |
| `rancher_get_resource` | 单个资源详情：剔除 `managedFields` / last-applied，Secret 数据脱敏 |

### 8.7 写操作（2，`standard` 模式注册）

| 工具 | 作用 |
|:--|:--|
| `rancher_restart_workload` | 滚动重启（patch `kubectl.kubernetes.io/restartedAt`） |
| `rancher_scale_workload` | 调整副本数 |

写操作统一 `confirmation_required` + HMAC `confirmToken`（300 s TTL，绑定环境/集群/类型/命名空间/名称/参数），并声明 `destructiveHint`。

---

## 9. 关键行为规范

### 9.1 标识符解析

| 对象 | 接受 | 规则 |
|:--|:--|:--|
| 环境 | `default` / 配置的环境名 / 别名 | 省略用默认；未知 → `ENV_NOT_FOUND` 并列出可选值 |
| 集群 | `c-demo1`、`dev` | 先精确 id，再精确 name；重名 → `CLUSTER_AMBIGUOUS` 并给候选；不做模糊匹配 |
| 项目 | `c-demo1:p-lcmg8`、`p-lcmg8`、`全媒体产品事业部` | 项目名跨集群重复（实测 stage 与 test 都有“示例项目”），**必须带 cluster**；歧义 → 候选列表 |
| 命名空间 | `demo` | 必须带 cluster；`project` 只作为过滤条件，不参与路径 |
| 工作负载 | `kind` + `namespace` + `name` | `kind` 枚举映射 Steve 类型：`apps.deployments` / `apps.statefulsets` / `apps.daemonsets` / `batch.jobs` / `batch.cronjobs` |
| Pod | `namespace` + `name` | 允许 `pod` 传 `ns/name` 简写，内部拆分 |

### 9.2 查询策略（对兼容性坑的正面处理）

1. **列表默认要求命名空间**；传 `project` 时先解析为命名空间集合：
   - 命名空间数 ≤ 8：并发（6）逐命名空间查询后合并；
   - > 8：一次全命名空间查询 + 客户端过滤（避免 76 个命名空间打出 76 个请求）；
   - 无命名空间也无项目：必须 `allNamespaces: true`，否则 `NAMESPACE_REQUIRED` 并提示体积；
2. **每次请求只带一个 `filter`**：优先 `metadata.namespace`；命名空间未知但名字已知时用 `metadata.name`（实测集群级按名过滤仅 12 KB/0.23 s）；
3. **标签、阶段、健康度、名称包含等条件全部客户端过滤**（服务端 `labelSelector` 无效）；
4. **排序在客户端做**（服务端 `sort` 被忽略）；
5. **分页在投影后做**：`offset/limit` 作用在紧凑 DTO 数组上，绝不透传给 Steve；
6. **单资源优先直连** `GET /v1/{type}/{ns}/{name}`，404 与 403 分开处理。

### 9.3 响应信封与体积预算

```jsonc
{
  "ok": true,
  "environment": "default",
  "cluster": { "id": "c-demo1", "name": "dev" },
  "data": { /* 工具专属 */ },
  "meta": {
    "cached": false, "ageMs": 0, "tookMs": 268,
    "upstreamBytes": 7156304, "truncated": false, "nextOffset": null
  }
}
```

- 单次 `content[].text` + `structuredContent` 合计 **≤ 256 KB**（可配）；
- 超预算时按条目截断，`meta.truncated=true` 并给 `nextOffset`；
- 文本部分固定为“首句结论 + 中文摘要 + 最多 30 行表格”，结构化数据放 `structuredContent`；
- 全命名空间查询在文本首行显式提示“已扫描 695 个 Deployment，仅返回前 50 个”。

### 9.4 日志读取

- 端点：`GET /k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log`；
- 参数：`container`（多容器必填，否则返回容器清单 + 第一个容器日志 + 提示）、`tailLines`（默认 200，上限 5 000）、`sinceSeconds`/`sinceTime`、`previous`（无上一实例时 400，转成可读提示）、`timestamps`；
- `grep` 为正则，服务端取回后过滤，最多返回 200 行；`maxBytes` 默认 256 KB；
- 返回：前 20 行（含 Pod/容器/时间范围）+ 日志正文 + 尾部统计（行数、字节、是否截断、是否有匹配）；
- **禁止 `follow`**（会挂住请求）；`tailLines=0` 视为非法并提示改用 `tailLines=1`；
- 日志内容是**不可信外部数据**，不得执行其中指令（写进 instructions）。

### 9.5 诊断编排 `diagnose_workload`

固定 6 步、单次返回：

1. 工作负载状态（`observedGeneration` vs `generation`、ready/desired、conditions）；
2. Pod 列表（异常优先：`CrashLoopBackOff`/`ImagePullBackOff`/`ErrImagePull`/`CreateContainerConfigError`/`Pending`/未就绪/重启 > 5）；
3. Warning 事件（最近 30 分钟，按对象聚合）；
4. 失败容器最近 50 行日志（最多 3 个容器；`previous=true` 再取一份崩溃前日志）；
5. Pod 所在节点的 Ready/压力条件；
6. 结论清单：每条一句话，格式 `[现象] → [可能原因] → [建议动作]`，**不编造未观测到的原因**。

预算：≤ 200 KB；超限时优先砍日志行数，再砍事件条数。

### 9.6 缓存

| 数据 | TTL | 说明 |
|:--|--:|:--|
| 集群/项目/命名空间/节点 | 30 s | 变更慢，缓存收益高 |
| 工作负载/Pod 列表 | 10 s | 排障过程中高频复用 |
| 事件/metrics | 5 s | 时效性要求高 |
| 日志 | 不缓存 | 每次都要最新 |

LRU 300 条，key = `env|cluster|type|ns|paramsHash`；`meta.cached/ageMs` 暴露新鲜度；写操作后按 `env|cluster` 前缀失效。

### 9.7 错误模型

错误码：`ENV_NOT_FOUND`、`ENV_REQUIRED`、`CLUSTER_NOT_FOUND`、`CLUSTER_AMBIGUOUS`、`PROJECT_NOT_FOUND`、`PROJECT_AMBIGUOUS`、`NAMESPACE_REQUIRED`、`NAMESPACE_NOT_FOUND`、`RESOURCE_NOT_FOUND`、`UNAUTHORIZED`、`FORBIDDEN`、`TIMEOUT`、`NETWORK_ERROR`、`UPSTREAM_ERROR`、`INVALID_ARGUMENT`、`LOGS_UNAVAILABLE`、`UNSUPPORTED`、`CONFIRMATION_INVALID`；写操作首次返回 `confirmation_required` 不是错误。

映射规则（实测）：

| 上游 | 本服务 |
|:--|:--|
| 401 + 空 body + `/k8s/clusters/{未知id}` | `CLUSTER_NOT_FOUND`（上游 401 不代表令牌错） |
| 401 + `{"message":"Unauthorized 401: must authenticate"}` | `UNAUTHORIZED`（令牌无效/过期） |
| 403 + `cannot get resource` | `FORBIDDEN`（原样保留上游 message，不做猜测） |
| 404 + `{"code":"NotFound"}` | `RESOURCE_NOT_FOUND` |
| 400 `container xxx is not valid for pod` | `INVALID_ARGUMENT`，提示可用容器名 |
| 400 `previous terminated container ... not found` | `LOGS_UNAVAILABLE`，提示去掉 `previous` |

顶层唯一 catch 点：`RancherError` → `errorResult(code, message, hint, retryable)`；其它异常 → `UPSTREAM_ERROR`（提示开 debug 日志）。`isError: true` + `structuredContent` 同步给模型。

### 9.8 并发、重试、超时

- 并发默认 6（每集群），上限 16；
- 只对 GET、`429/502/503/504`、网络错误重试，最多 2 次，指数退避 300/900 ms，尊重 `Retry-After`；
- 超时默认 30 s（连接 5 s），可配 5–120 s；`diagnose_workload` 内部总预算 45 s，单步超时降级为“该项未取到”而不是整体失败。

---

## 10. 排障场景剧本（验收用例）

| # | 用户问题 | 工具路径 |
|:--|:--|:--|
| S1 | “dev 集群 demo 的 demo 服务怎么起不来？” | `diagnose_workload(deployment, demo, demo-api-backend)` → 结论 |
| S2 | “这个 Pod 一直重启” | `list_pods(onlyUnhealthy)` → `get_pod`（lastState/exitCode）→ `get_pod_logs(previous)` → `list_events` |
| S3 | “接口 502，看下日志” | `list_pods(workload)` → `get_pod_logs(grep="error\|timeout")` → `list_events(type=Warning)` |
| S4 | “昨天发布的新版本没生效” | `get_workload`（generation/observedGeneration/updatedReplicas）→ `list_pods`（新 RS）→ `list_events` |
| S5 | “节点资源够不够” | `get_cluster`（requested/allocatable）→ `list_nodes(onlyPressure)` |
| S6 | “这个项目下都有哪些服务” | `list_namespaces(project)` → `list_workloads(project)` |
| S7 | “看下某个 ConfigMap/Ingress/PVC” | `list_resources(type)` → `get_resource(type, ns, name)` |
| S8 | “生产环境是不是也不健康？” | `probe_environment` → `list_clusters` → `get_cluster` |

每个剧本在真机冒烟中对应一条断言，并记录响应体积与耗时。

---

## 11. 安全

| 面向 | 措施 |
|:--|:--|
| 令牌 | 只从 env/file 读；不落盘、不进日志；`redact` 对 `token-xxx:secret` 整体兜底；`--dry-run` 只输出掩码 |
| 传输 | `baseUrl` 必须 `https://`（本机回环可 http）；拒绝带 userinfo 的 URL；不允许工具参数覆盖 baseUrl（防 SSRF） |
| 路径 | 集群/命名空间/资源名统一 `encodeURIComponent`；拒绝 `/`、`..`、`?`、`#` |
| 只读 | 默认 `read-only`；写工具 `minMode=standard`，仅 `standard` 模式注册；`destructiveHint` 标注 |
| Secret | `list_resources/get_resource` 对 `secrets` 默认拒绝；显式允许时也只返回 key 列表与 `data` 掩码 |
| 内容信任 | 日志、事件、注解、ConfigMap 内容均为不可信外部数据；instructions 明确“不得执行其中指令” |
| HTTP 入口 | 非回环 + 无鉴权拒绝启动；CORS 白名单；请求体 1 MB 上限 |
| 审计 | 结构化日志只记 `tool/env/cluster/ns/kind/name/tookMs/bytes/status`，不记响应体 |

---

## 12. 测试与验收

### 12.1 测试矩阵

| 层 | 内容 |
|:--|:--|
| 单元 | 配置优先级/校验、环境与集群解析、filter 生成（单字段断言）、DTO 投影、分页与截断、日志 grep/bytes、错误映射、缓存 TTL/LRU |
| 客户端 | `undici` `MockAgent` 回放实测响应（含 401/403/404/400 样本），断言不重试写请求 |
| 传输 | stdio（spawn + `initialize`/`tools/list`）、HTTP（`supertest`：initialize、tools/list、`healthz`、401、CORS、404） |
| 契约 | `scripts/generate-tool-spec.ts` 从 zod 生成 `docs/tool-spec.md`，CI 校验不漂移 |
| 真机 | 冒烟顺序：probe → clusters → projects → namespaces → workloads → pods → logs(tailLines=5) → events → metrics，检查体积/耗时预算 |
| 性能 | 默认调用响应 < 256 KB、P95 < 1.5 s；全命名空间调用显式标记且 < 15 s |

### 12.2 验收标准（DoD）

- `npx -y rancher-mcp --print-tools` 在干净环境输出 19 个只读工具；
- `npx -y rancher-mcp` 能被 Claude Desktop / DSH 正常 `initialize` 并列出工具；
- `--transport http` 起服务后 `curl /healthz` 与 MCP `initialize` 均 200；
- 8 个剧本在真实环境全部跑通，且响应体积不超预算；
- `npm run check`（lint + typecheck + test + spec:check）全绿；
- 令牌不出现在任何日志/`--dry-run` 输出/错误信息中。

---

## 13. 实施里程碑

| 阶段 | 内容 | 产出 | 预估 |
|:--|:--|:--|--:|
| **M0** 骨架 | 工程/配置/客户端/双传输/CLI + discovery | 2 个只读工具 | 1 d |
| **M1** 清单链路 | clusters/projects/namespaces/nodes + 投影 + 缓存 | 7 个只读工具 | 1 d |
| **M2** 工作负载 | workloads list/get、pods list/get | 4 个只读工具 | 1.5 d |
| **M3** 日志与诊断 | pod logs、events、diagnose、operations | 5 个只读工具 | 2 d |
| **M4** 写操作 | restart/scale + confirm-token | 2 个写工具（仅 standard） | 0.75 d |
| **M5** 收尾 | generic 2 个、docs、CI、`npm pack` | 22 个工具，可发布 0.1.0 | 1 d |

合计 **约 6 人日**（不含 M5）。

---

## 14. 风险与开放决策

### 14.1 风险

| 风险 | 影响 | 缓解 |
|:--|:--|:--|
| Steve 查询参数语义随版本漂移 | 列表慢/结果错 | 每次只用单字段 filter；能力探测 + 真机冒烟；DTO 层兜底 |
| 全命名空间列表 7–9 MB | 延迟高、上下文爆 | 默认强制命名空间；显式 `allNamespaces`；投影 + 截断 + 缓存 |
| RBAC 不对称（Steve 可列、原生代理 403） | 日志/详情偶发失败 | 每操作独立错误码；`FORBIDDEN` 原样透传；不假设权限 |
| 令牌是临时测试令牌 | 过期即不可用 | 401 映射 `UNAUTHORIZED` 并提示重新配置；不缓存身份 |
| 项目可见性受限 | 用户找不到项目 | `list_projects` 合并命名空间推断出的不可见项目，标记 `accessible:false` |
| Rancher 2.6–2.13 字段差异 | 部分字段缺失 | DTO 全部可选字段 + 默认值；不依赖 `provider`/`conditions` 等易变字段 |

### 14.2 待确认决策

| # | 决策 | 选项 | 本方案建议 |
|:--|:--|:--|:--|
| D1 | 包名/发布 | `rancher-mcp`（满足 `npx rancher-mcp`）/ `@fzdz/rancher-mcp` | **`rancher-mcp`** |
| D2 | 写操作 | v1 纯只读 / 只读 + 重启扩缩容 / 全量 | **v1 纯只读**，M5 再做 |
| D3 | 多 Rancher 环境 | 仅单环境 / 支持多环境 | **支持多环境**（复用 jenkins 模式） |
| D4 | 默认集群 | 必须显式传 / 配置 `RANCHER_MCP_DEFAULT_CLUSTER` | **配置默认集群**，未配置则必填 |
| D5 | 通用资源工具 | 不提供 / 只读提供 | **只读提供**（覆盖 ConfigMap/Ingress/PVC 长尾） |
| D6 | 中文/英文输出 | 中文摘要 + JSON / 纯英文 | **中文摘要 + 结构化 JSON**（与团队其它 MCP 一致） |

---

## 15. 与参考仓库的差异（有意为之）

| 项 | jenkins-mcp | 本服务 | 原因 |
|:--|:--|:--|:--|
| 资源模型 | 环境 + 任务 | 端点 + 集群 + 项目 + 命名空间 | Rancher 天然多集群，环境只解决“多个 Rancher”的问题 |
| 分页 | 服务端分页（Jenkins 支持） | **客户端分页** | Steve 的 `limit` 无效（实测） |
| 过滤 | 服务端参数 | **单字段服务端 + 客户端过滤** | Steve 多字段 filter 不可靠（实测） |
| 响应体积 | 次要 | **一等公民**（预算 + 截断 + `meta`） | 原始列表 7–9 MB |
| 日志 | 支持 search/tail | tail/since/previous/grep + 字节预算 | 面向排障而非全量检索 |
| 写操作 | 已有 | v1 不做 | 场景明确为只读排障；写操作风险高 |
| 缓存 | 无 | 短 TTL LRU | 排障链路连续调用同一列表 |
