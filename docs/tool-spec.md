# rancher-mcp 工具契约

> 设计基线文档；示例中的地址、集群与工作负载均为占位，最终行为以代码和 README 为准。

> 版本：**v0.2（评审稿，2026-12-11 决策更新）**
> 配套：[`design.md`](./design.md) v0.1 · [`api-compatibility.md`](./api-compatibility.md)
> 范围：**22 个工具** = 只读 20 + 写 2（`restart` / `scale`）
> 约定：工具名统一 `rancher_` 前缀；参数 camelCase；时间 ISO-8601（`Asia/Shanghai`）+ 原始毫秒；列表统一分页信封

**本版变更（相对 v0.1）**

1. 包名定为 `@fzdz/rancher-mcp`，零安装命令为 `npx -y @fzdz/rancher-mcp`；
2. 写操作定为 restart/scale 两个，删除 `delete_pod`；
3. 补充模式/工具集可见性矩阵、确认令牌时序、逐工具错误表与边界条件；
4. 新增 §0.8 评审清单与 §9 端点映射。

---

## 0. 通用约定

### 0.1 环境与集群

| 参数 | 类型 | 说明 |
|:--|:--|:--|
| `environment` | `string?` | 已配置的 Rancher 端点；省略用默认端点。未知值 → `ENV_NOT_FOUND`，`message` 列出全部可选名 |
| `cluster` | `string` | **必填**（除 `list_environments` / `probe_environment`）。接受 `c-demo1` 或 `dev`；先精确 id 再精确 name；重名 → `CLUSTER_AMBIGUOUS` |

多环境且未配置默认端点时，`environment` 必填，否则 `ENV_REQUIRED`。
未配置 `RANCHER_MCP_DEFAULT_CLUSTER` 时，`cluster` 必填，否则 `CLUSTER_REQUIRED`。

### 0.2 作用域参数（列表类工具通用）

| 参数 | 类型 | 默认 | 说明 |
|:--|:--|:--|:--|
| `namespace` | `string?` | — | 命名空间名；**推荐必传** |
| `project` | `string?` | — | 项目 id（`c-demo1:p-lcmg8` / `p-lcmg8`）或显示名；内部解析为命名空间集合 |
| `allNamespaces` | `boolean?` | `false` | 全命名空间；必须显式为 `true`，否则 `NAMESPACE_REQUIRED` |
| `nameContains` | `string?` | — | 名称包含（客户端过滤，不区分大小写） |
| `labelSelector` | `string?` | — | `k=v,k2=v2`（客户端过滤；服务端不支持，见兼容性文档 Q3） |
| `limit` | `int?` | `50` | 返回条数，上限 `maxListItems`（默认 200） |
| `offset` | `int?` | `0` | 偏移（作用在投影后的数组上） |

优先级：`namespace` > `project` > `allNamespaces`。三者同时给出时按此顺序取第一个非空值。

**项目解析规则**：

1. 命名空间数 ≤ 8：并发（6）逐命名空间查询后合并；
2. > 8：一次全命名空间查询 + 客户端过滤；
3. 匹配不到命名空间：`PROJECT_NOT_FOUND`，并在 `hint` 中提示“项目可能无命名空间或当前身份不可见”。

### 0.3 返回信封

```jsonc
{
  "ok": true,
  "environment": "default",
  "cluster": { "id": "c-demo1", "name": "dev" },
  "data": { /* 工具专属 */ },
  "meta": {
    "cached": false, "ageMs": 0, "tookMs": 268,
    "upstreamBytes": 7156304, "truncated": false, "nextOffset": null,
    "warnings": []
  }
}
```

- `content[0].text`：首句结论 + 中文摘要 + 最多 30 行明细；
- `structuredContent`：与 `data` 同构，供程序消费；
- 失败：`isError: true`，`structuredContent = { code, message, hint?, retryable, environment?, details? }`，文本首行 `CODE: message`；
- 列表类 `data = { items, total, limit, offset, hasMore, nextOffset }`。

### 0.4 错误码

| 错误码 | 触发条件 | retryable |
|:--|:--|:--|
| `ENV_NOT_FOUND` / `ENV_REQUIRED` | 端点不存在 / 多端点未指定 | false |
| `CLUSTER_NOT_FOUND` / `CLUSTER_AMBIGUOUS` | 集群不存在/重名 | false |
| `PROJECT_NOT_FOUND` / `PROJECT_AMBIGUOUS` | 项目不存在/重名 | false |
| `NAMESPACE_REQUIRED` / `NAMESPACE_NOT_FOUND` | 未给命名空间且未 `allNamespaces` / 命名空间不存在 | false |
| `UNAUTHORIZED` | 401 且 body 为 `must authenticate` | false |
| `FORBIDDEN` | 403（含 RBAC 拦截） | false |
| `TIMEOUT` / `NETWORK_ERROR` | 超时 / 连接失败 | **true** |
| `UPSTREAM_ERROR` | 5xx 或未分类错误 | **true** |
| `INVALID_ARGUMENT` | 参数非法（容器名、正则、kind 不支持等） | false |
| `LOGS_UNAVAILABLE` | 容器无上一实例、日志端点返回空 | false |
| `UNSUPPORTED` | 资源类型/metrics 不存在 | false |
| `CONFIRMATION_INVALID` | 令牌缺失、过期、签名不符、参数不一致 | false |

> `CONFIRMATION_REQUIRED` **不作为错误返回**：首次写调用以 `isError:false` + `structuredContent.status="confirmation_required"` 返回，避免客户端把“待确认”渲染成失败。

### 0.5 模式与工具集可见性

| 模式 | 注册工具数 | 说明 |
|:--|--:|:--|
| `read-only`（默认） | **20** | 全部只读工具 |
| `standard` | **22** | 增加 `restart_workload` / `scale_workload` |

| 工具集 | 工具 | read-only | standard |
|:--|:--|:--:|:--:|
| `discovery` | `list_environments`、`probe_environment` | 2 | 2 |
| `inventory` | `list_clusters`、`get_cluster`、`list_projects`、`get_project`、`list_namespaces`、`get_namespace`、`list_nodes` | 7 | 7 |
| `workloads` | `list_workloads`、`get_workload`、`restart_workload`、`scale_workload` | 2 | 4 |
| `pods` | `list_pods`、`get_pod`、`get_pod_logs` | 3 | 3 |
| `diagnose` | `list_events`、`diagnose_workload`、`list_operations`、`get_operation` | 4 | 4 |
| `generic` | `list_resources`、`get_resource` | 2 | 2 |

`--print-tools` 与 `/healthz` 的计数都来自同一 `selectTools()`，保证“看到的 == 注册的”。

### 0.6 写操作确认流程

```
模型调用 restart_workload（无 token）
  → 服务端读取目标（GET），校验 kind/存在性/权限
  → 生成 preview + confirmToken（HMAC-SHA256，300 s）
  → 返回 isError:false, status=confirmation_required
模型把 preview 原样给用户看
用户同意
模型带 confirmToken 再次调用
  → 校验签名/有效期/绑定参数
  → PATCH 上游
  → 返回执行结果 + 审计日志
```

**令牌载荷**：

```jsonc
{
  "v": 1,
  "env": "default",
  "cluster": "c-demo1",
  "kind": "deployment",
  "namespace": "demo",
  "name": "demo-api-backend",
  "paramsHash": "…",   // 目标参数（replicas 等）的规范化 HMAC，32 字符
  "exp": 1765428900000
}
```

- 签名密钥：`policy.confirmSecret`，未配置时进程启动随机生成（重启后旧令牌失效，符合预期）；
- 校验使用 `timingSafeEqual`；过期/不一致分别返回 `CONFIRMATION_INVALID` 的具体原因；
- 不做一次性 nonce（需要服务端状态），TTL + 参数绑定足够防误触；
- 首次调用不产生任何写请求；
- 写调用成功后按 `env|cluster` 前缀失效缓存。

**preview 文本（restart 示例）**：

```
即将滚动重启 Deployment demo/demo-api-backend（集群 dev / c-demo1）
当前：3/3 Ready，镜像 example/xxx:1.2.3
影响：控制器逐个替换 Pod，期间可用副本可能短暂下降；不回滚镜像与配置。
令牌有效期至：2026-12-11T11:35:00+08:00
```

**preview 文本（scale=0 示例）**：

```
即将把 StatefulSet demo/demo-api 的副本数从 3 调整为 0
影响：服务将完全停止，所有 Pod 会被终止；恢复需再次扩缩容。
```

### 0.7 上限与预算

| 项 | 默认 | 上限 |
|:--|--:|--:|
| 单次响应（文本 + 结构化） | 256 KB | 1 MB |
| 列表条数 | 100 | 200 |
| 日志字节 `maxBytes` | 256 KB | 1 MB |
| 日志行数 `tailLines` | 500 | 5 000 |
| 并发（每集群） | 6 | 16 |
| 单请求超时 | 30 s | 120 s |
| 上游响应硬上限 | — | 1 GB（超过 → `RESPONSE_TOO_LARGE`） |

### 0.8 评审结论

| # | 待确认点 | 当前建议 |
|:--|:--|:--|
| R1 | 工作负载用 `kind` 枚举（`list_workloads`/`get_workload`），还是 Deployment/StatefulSet 各给独立工具？ | **`kind` 枚举**，少 6 个工具，模型不易选错 |
| R2 | v1 是否就做多 Rancher 端点（`RANCHER_MCP_{ENV}_*`）？ | **做**，复用 jenkins 模式，成本约 0.5 d |
| R3 | 默认集群是否允许配置？未配置时强制显式传 `cluster`？ | **允许配置**，未配置则必填 |
| R4 | 是否提供通用资源工具？ConfigMap/Secret 内容如何暴露？ | **提供只读**；Secret 永远拒绝，ConfigMap 只返回 key 列表 |
| R5 | 列表默认条数与作用域 | **limit=100**；namespace / project / allNamespaces 三选一 |
| R6 | 日志默认条数与落盘 | **500 行 / 256 KB**；不落盘 |
| R7 | `diagnose_workload` 是否允许给“可能原因”？ | 允许“证据 → 可能原因”，禁止无证据断言；附 `confidence` |
| R8 | restart/scale 边界 | restart 支持三类；scale 允许 0；上限 **500** |
| R9 | 确认令牌 300 s TTL、无 nonce，是否接受？ | 接受；令牌只防误触，不替代授权 |
| R10 | 是否需要“受保护集群/命名空间”名单（写操作二次拦截）？ | v1 不做，用 `--mode read-only` 默认值兜底 |
| R11 | metrics 默认行为 | **默认不带**，`includeMetrics` 显式开启 |
| R12 | 中文摘要的表格列宽/字段顺序是否与团队习惯一致？ | 先按本文样例，评审后统一 |

---

## 1. 发现类（2）

### 1.1 `rancher_list_environments`

**用途**：列出已配置的 Rancher 端点（纯本地，不联网）。
**上游**：无。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:false`。

| 参数 | 类型 | 必填 | 说明 |
|:--|:--|:--|:--|
| — | — | — | 无 |

**返回**：

```jsonc
{
  "environments": [
    { "name": "default", "label": "开发环境", "baseUrl": "https://rancher.example.com",
      "default": true, "source": "env", "hasToken": true, "defaultCluster": "dev" }
  ]
}
```

**错误**：无（配置错误在启动阶段拦截，退出码 2）。

---

### 1.2 `rancher_probe_environment`

**用途**：验证端点连通性、令牌身份、版本与能力，返回延迟与问题清单；排障第一步。
**上游**：`GET /v3/settings/server-version`、`GET /v3/users?me=true`、`GET /v3/clusters`；`deep=true` 时加 `GET /v1/metrics.k8s.io.nodes` 与一次 Pod 日志（5 行）。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认端点 | 端点名 |
| `cluster` | string | 否 | `defaultCluster` | 额外探测该集群的 Steve/日志/metrics 能力 |
| `deep` | boolean | 否 | `false` | 额外读一次 Pod 日志验证日志链路 |

**返回**：

```jsonc
{
  "serverVersion": "v2.13.1",
  "user": { "id": "u-demo", "username": "…", "displayName": "…" },
  "latencyMs": 312,
  "clusters": { "total": 4, "active": 4 },
  "defaultCluster": { "id": "c-demo1", "name": "dev" },
  "capabilities": { "norman": true, "steve": true, "metrics": true, "logs": true, "projectsType": false },
  "problems": [ { "code": "FORBIDDEN", "message": "…", "hint": "…" } ]
}
```

**错误**：`UNAUTHORIZED`、`NETWORK_ERROR`、`TIMEOUT`。
**边界**：探测失败仍返回结构化报告（`problems` 非空、`isError:false`）；`deep` 不指定具体 Pod 时在目标集群任选一个 Running Pod，取不到则跳过并记 warning。

---

## 2. 清单类（7）

### 2.1 `rancher_list_clusters`

**用途**：列出集群及健康/容量概览。
**上游**：`GET /v3/clusters`（46 KB / 0.24 s）。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `nameContains` | string | 否 | — | 名称包含 |
| `state` | enum | 否 | `any` | `active` / `updating` / `unavailable` / `any` |
| `limit` / `offset` | int | 否 | 50 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "id": "c-demo1", "name": "dev", "state": "active", "transitioning": false,
  "kubernetesVersion": "v1.34.3", "provider": "",
  "nodeCount": 61,
  "cpu":    { "allocatable": "908600m", "requested": "401936m", "percent": 44.2 },
  "memory": { "allocatable": "1886326436Ki", "requested": "1210005151360", "percent": 64.1 },
  "createdAt": "2021-03-10T06:50:09Z"
}
```

**错误**：`UNAUTHORIZED`、`ENV_NOT_FOUND`、`TIMEOUT`。
**边界**：容量取 Norman `allocatable`/`requested`，不依赖 metrics；`percent` 保留一位小数；`provider` 为空时省略字段。

---

### 2.2 `rancher_get_cluster`

**用途**：单集群详情：状态、条件、项目/命名空间计数、容量、UI 链接。
**上游**：`GET /v3/clusters/{id}` + 缓存中的命名空间/项目统计。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 说明 |
|:--|:--|:--|:--|
| `environment` | string | 否 | 端点 |
| `cluster` | string | 是 | 集群 id 或名称 |

**返回**：`list_clusters` 单条 + 以下字段：

```jsonc
{
  "conditions": [ { "type": "Ready", "status": "True", "lastUpdateTime": "…" } ],
  "counts": { "projects": 3, "namespaces": 207, "visibleProjects": 3, "inferredProjects": 16 },
  "metricsAvailable": true,
  "links": { "ui": "https://rancher.example.com/dashboard/c/c-demo1" }
}
```

**错误**：`CLUSTER_NOT_FOUND` / `CLUSTER_AMBIGUOUS`。
**边界**：`counts.projects` 为 Norman 可见项目数；`inferredProjects` 为命名空间里出现的 projectId 数（兼容性文档 Q7）。

---

### 2.3 `rancher_list_projects`

**用途**：列出项目（含不可见但被命名空间引用的项目）。
**上游**：`GET /v3/clusters/{id}/projects?limit=100`（+ 命名空间列表聚合）。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `nameContains` | string | 否 | — | 显示名包含 |
| `includeInaccessible` | boolean | 否 | `true` | 合并“命名空间里出现但不可见”的项目 |
| `limit` / `offset` | int | 否 | 50 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "id": "c-demo1:p-lcmg8", "name": "示例项目", "state": "active",
  "namespaceCount": 6, "accessible": true,
  "resourceQuota": { "limit": { "requestsCpu": "30000m", "requestsMemory": "60000Mi" } },
  "createdAt": "2022-02-24T08:19:22Z"
}
```

**错误**：`CLUSTER_NOT_FOUND`。
**边界**：`accessible:false` 的项目只有 `id/namespaceCount`，`name=null`；项目显示名跨集群可重复，**不能单独用名称定位**。

---

### 2.4 `rancher_get_project`

**用途**：项目详情 + 命名空间清单 + 配额。
**上游**：`GET /v3/projects/{id}`（id 中的 `:` 编码为 `%3A`）+ 命名空间列表。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 说明 |
|:--|:--|:--|:--|
| `environment` | string | 否 | 端点 |
| `cluster` | string | 是 | 集群 |
| `project` | string | 是 | `c-demo1:p-lcmg8` / `p-lcmg8` / 显示名 |

**返回**：

```jsonc
{
  "project": { "id": "c-demo1:p-lcmg8", "name": "示例项目", "state": "active",
               "namespaceCount": 6, "accessible": true, "resourceQuota": {…} },
  "namespaces": [ { "name": "demo", "state": "active", "createdAt": "…" } ],
  "inaccessible": false
}
```

**错误**：`PROJECT_NOT_FOUND`、`PROJECT_AMBIGUOUS`。
**边界**：不可见项目（Norman 403/404）降级为“命名空间聚合”，`inaccessible:true`，不报错；`namespaces` 只返回名称/状态/创建时间。

---

### 2.5 `rancher_list_namespaces`

**用途**：命名空间列表（含所属项目、配额）。
**上游**：`GET /k8s/clusters/{id}/v1/namespaces`（472 KB / 0.38 s）。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `project` | string | 否 | — | 只列该项目下的命名空间 |
| `nameContains` | string | 否 | — | 名称包含 |
| `limit` / `offset` | int | 否 | 100 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "name": "demo", "projectId": "c-demo1:p-lcmg8", "projectName": "示例项目",
  "state": "active", "createdAt": "2025-05-27T02:46:52Z",
  "quota": { "requestsCpu": "30000m", "requestsMemory": "60000Mi", "limitsCpu": "30000m", "limitsMemory": "60000Mi" }
}
```

**错误**：`CLUSTER_NOT_FOUND`、`PROJECT_NOT_FOUND`。
**边界**：projectId 归一化为完整 id（label 里是短 id、annotation 里是完整 id）；`projectName` 在不可见项目时为 `null`；`quota` 来自 `field.cattle.io/resourceQuota` 注解的 `limit` 字段。

---

### 2.6 `rancher_get_namespace`

**用途**：命名空间详情、配额、可选资源计数。
**上游**：`GET /v1/namespaces/{name}`；`includeCounts` 时加 3 次列表查询。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `namespace` | string | 是 | — | 命名空间 |
| `includeCounts` | boolean | 否 | `false` | 统计 Pod/Deployment/StatefulSet 数量 |

**返回**：

```jsonc
{
  "name": "demo", "state": "active", "projectId": "c-demo1:p-lcmg8",
  "labels": { "field.cattle.io/projectId": "p-lcmg8" },
  "quota": { … },
  "counts": { "pods": 37, "deployments": 21, "statefulsets": 4 }
}
```

**错误**：`NAMESPACE_NOT_FOUND`、`FORBIDDEN`。
**边界**：`includeCounts` 时三次列表均按命名空间过滤（单请求 ≤ 400 KB）；任一失败只让 `counts` 对应字段为 `null`，不整体失败。

---

### 2.7 `rancher_list_nodes`

**用途**：节点健康与容量，定位资源压力。
**上游**：`GET /v1/nodes`（984 KB / 0.50 s）。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `nameContains` | string | 否 | — | 节点名包含 |
| `onlyPressure` | boolean | 否 | `false` | 只返回 `Ready!=True` 或存在压力的节点 |
| `limit` / `offset` | int | 否 | 50 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "name": "devx-node10", "ready": true, "roles": ["control-plane"],
  "pressures": [], "unschedulable": false,
  "internalIp": "10.x.x.x", "kubeletVersion": "v1.34.3",
  "capacity": { "cpu": "16", "memory": "32860468Ki", "pods": "110" },
  "allocatable": { … }, "createdAt": "…"
}
```

**错误**：`CLUSTER_NOT_FOUND`、`FORBIDDEN`。
**边界**：`pressures` 取值 `MemoryPressure`/`DiskPressure`/`PIDPressure`/`NetworkUnavailable`（`status=True` 才算）；`roles` 从 `node-role.kubernetes.io/*` 标签推导，缺失时为 `["worker"]`。

---

## 3. 工作负载（4，其中写 2）

### 3.1 `rancher_list_workloads`

**用途**：列出 Deployment / StatefulSet / DaemonSet / Job / CronJob 并给出就绪概览。
**上游**：`GET /v1/{steveType}`，带单字段 `filter=metadata.namespace={ns}`；项目场景先解析命名空间。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `kind` | enum | 否 | `deployment` | `deployment` / `statefulset` / `daemonset` / `job` / `cronjob` |
| `namespace` / `project` / `allNamespaces` | — | 否 | — | 作用域（§0.2） |
| `nameContains` | string | 否 | — | 名称包含 |
| `labelSelector` | string | 否 | — | 客户端过滤 |
| `limit` / `offset` | int | 否 | 50 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "namespace": "demo", "name": "demo-api", "kind": "statefulset",
  "ready": 3, "desired": 3, "updated": 3, "available": 3,
  "images": ["example/demo-api:1.0.0"],
  "conditions": { "available": true, "progressing": false },
  "createdAt": "2025-12-01T03:00:00Z", "ageSeconds": 900000
}
```

**Job/CronJob 附加字段**：

```jsonc
{ "succeeded": 0, "failed": 3, "active": 0, "lastScheduleTime": "…", "suspend": false }
```

**错误**：`NAMESPACE_REQUIRED`、`NAMESPACE_NOT_FOUND`、`PROJECT_NOT_FOUND`、`UNSUPPORTED`（kind 不支持）。
**边界**：
- `allNamespaces=true` 时 dev 集群实测 7.16 MB/2.67 s，文本首行标注“已扫描 N 个”；
- `desired` 对 Deployment 取 `spec.replicas`，对 StatefulSet 取 `spec.replicas`，对 DaemonSet 取 `status.desiredNumberScheduled`；
- `conditions.available/progressing` 从 `status.conditions` 映射，缺失为 `null`。

---

### 3.2 `rancher_get_workload`

**用途**：单工作负载详情：状态、条件、容器、策略；可选 Pod 与事件。
**上游**：`GET /v1/{type}/{ns}/{name}`；可选 `GET /v1/pods?filter=metadata.namespace={ns}` + `GET /v1/events?filter=…`。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `kind` | enum | 否 | `deployment` | 同 3.1 |
| `namespace` | string | 是 | — | 命名空间 |
| `name` | string | 是 | — | 工作负载名 |
| `includePods` | boolean | 否 | `false` | 附带 Pod 摘要（同 4.1 投影） |
| `includeEvents` | boolean | 否 | `false` | 附带最近 30 分钟 Warning 事件 |

**返回**：

```jsonc
{
  "kind": "deployment", "namespace": "demo", "name": "ai-llm-knowledge-integration",
  "generation": 781, "observedGeneration": 781,
  "replicas": { "desired": 1, "ready": 1, "updated": 1, "available": 1, "unavailable": 0 },
  "conditions": [ { "type": "Available", "status": "True", "reason": "MinimumReplicasAvailable" } ],
  "containers": [ { "name": "integration", "image": "example/llm-knowledge-integrator:1.0.4.208",
                    "resources": { "requests": {…}, "limits": {…} },
                    "ports": [{"name":"http","containerPort":8080}],
                    "probes": { "liveness": true, "readiness": true } } ],
  "strategy": "RollingUpdate", "selector": { "matchLabels": { "app": "…" } },
  "pods": [ … ], "events": [ … ]
}
```

**错误**：`RESOURCE_NOT_FOUND`（404）、`FORBIDDEN`、`UNSUPPORTED`。
**边界**：`generation != observedGeneration` 时文本摘要第一句提示“控制器尚未处理最新变更”；`includePods` 的 Pod 匹配用 `ownerReferences` 链（Deployment → ReplicaSet → Pod），不能只按名称前缀。

---

## 4. Pod（3）

### 4.1 `rancher_list_pods`

**用途**：列 Pod 并突出异常：阶段、就绪、重启、容器状态原因。
**上游**：`GET /v1/pods?filter=metadata.namespace={ns}`（37 条 / 406 KB）。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `namespace` / `project` / `allNamespaces` | — | 否 | — | 作用域 |
| `workload` | string | 否 | — | 按所属控制器名过滤（客户端匹配 ownerReferences） |
| `node` | string | 否 | — | 节点名 |
| `phase` | enum | 否 | — | `Pending`/`Running`/`Succeeded`/`Failed`/`Unknown` |
| `onlyUnhealthy` | boolean | 否 | `false` | 过滤异常 Pod（见边界） |
| `nameContains` | string | 否 | — | 名称包含 |
| `labelSelector` | string | 否 | — | 客户端过滤 |
| `limit` / `offset` | int | 否 | 50 / 0 | 分页 |

**返回** `items[]`：

```jsonc
{
  "namespace": "demo", "name": "demo-api-0", "phase": "Running",
  "ready": "1/1", "restarts": 0, "node": "devx-node10", "podIp": "10.x.x.x",
  "owner": { "kind": "StatefulSet", "name": "demo-api" },
  "containers": [ { "name": "demo-api", "ready": true, "restartCount": 0,
                    "state": "running", "reason": null } ],
  "createdAt": "…", "ageSeconds": 3600
}
```

**错误**：`NAMESPACE_REQUIRED`、`NAMESPACE_NOT_FOUND`。
**边界**：`onlyUnhealthy` 判定任一满足：`phase!=Running`、`ready!=readyTotal`、`restarts>5`、容器 waiting 原因 ∈ `CrashLoopBackOff`/`ImagePullBackOff`/`ErrImagePull`/`CreateContainerConfigError`/`CreateContainerError`、`lastState.terminated.exitCode!=0`。

---

### 4.2 `rancher_get_pod`

**用途**：单 Pod 全量状态：条件、容器状态（含 lastState）、资源、节点、owner 链；可选事件与 metrics。
**上游**：`GET /v1/pods/{ns}/{name}`；可选 `GET /v1/events?filter=metadata.namespace={ns}`、`GET /v1/metrics.k8s.io.pods?filter=metadata.namespace={ns}`。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `namespace` | string | 是 | — | 命名空间 |
| `name` | string | 是 | — | Pod 名（也接受 `ns/name` 简写） |
| `includeEvents` | boolean | 否 | `false` | 最近 30 分钟该 Pod 的事件 |
| `includeMetrics` | boolean | 否 | `false` | 从 metrics-server 取 CPU/内存用量 |

**返回**：

```jsonc
{
  "namespace": "demo", "name": "demo-api-0", "phase": "Running",
  "node": "devx-node10", "podIp": "10.x.x.x", "qosClass": "Burstable",
  "startTime": "…", "restarts": 0,
  "conditions": [ { "type": "Ready", "status": "True" } ],
  "containers": [ { "name": "demo-api", "image": "…", "ready": true, "restartCount": 0,
                    "state": { "running": { "startedAt": "…" } },
                    "lastState": null,
                    "resources": { "requests": {…}, "limits": {…} } } ],
  "owner": { "kind": "StatefulSet", "name": "demo-api" },
  "events": [ … ],
  "metrics": { "cpu": "12m", "memory": "180Mi" }
}
```

**错误**：`RESOURCE_NOT_FOUND`、`FORBIDDEN`、`UNSUPPORTED`（metrics 不可用）。
**边界**：metrics 不可用时 `metrics:null` + `meta.warnings[]`，不整体失败；`state` 保留 waiting/terminated 的 `reason/message/exitCode` 原始信息，不做翻译。

---

### 4.3 `rancher_get_pod_logs`

**用途**：读取 Pod 日志（tail / since / previous / grep），带字节预算与截断标记。
**上游**：`GET /k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log`（`text/plain`）。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `namespace` | string | 是 | — | 命名空间 |
| `pod` | string | 是 | — | Pod 名 |
| `container` | string | 否 | 第一个容器 | 多容器建议显式指定，否则返回容器清单 + 提示 |
| `tailLines` | int | 否 | 200 | 1–5000 |
| `sinceSeconds` | int | 否 | — | 最近 N 秒（与 `sinceTime` 互斥） |
| `sinceTime` | string | 否 | — | RFC3339 时间点 |
| `previous` | boolean | 否 | `false` | 上一次容器实例（崩溃前日志） |
| `timestamps` | boolean | 否 | `false` | 每行加时间戳 |
| `grep` | string | 否 | — | 正则；最多返回 50 条匹配 |
| `maxBytes` | int | 否 | 131072 | 1 KB–1 MB |

**返回**：

```jsonc
{
  "pod": "demo-api-0", "container": "demo-api", "previous": false,
  "lines": 200, "bytes": 31240, "truncated": false, "omittedBytes": 0,
  "matched": 3, "firstTimestamp": "2026-12-11T01:55:26Z", "lastTimestamp": "2026-12-11T02:10:03Z",
  "containers": ["demo-api"],
  "log": "2026-12-11 01:55:26.167 INFO ...\n..."
}
```

**错误**：

| 错误 | 触发 | 提示 |
|:--|:--|:--|
| `INVALID_ARGUMENT` | `container` 不在 Pod 内 / 正则非法 / `sinceSeconds` 与 `sinceTime` 同时给 | 列出合法容器名 / 修正正则 / 二选一 |
| `LOGS_UNAVAILABLE` | `previous=true` 但容器无上一实例（上游 400） | 去掉 `previous`，先看 `get_pod` 的 `lastState` |
| `FORBIDDEN` | 原生代理 RBAC 拦截 | 原样返回上游 message，建议改用 `get_pod` 判断状态 |
| `RESOURCE_NOT_FOUND` | Pod 不存在 | 提示先 `list_pods` |

**边界**：
- 不支持 `follow`；`tailLines=0` 视为非法，提示用 1；
- `container` 省略且多容器：返回第一个容器日志 + `meta.warnings` 列出其余容器；
- `grep` 在服务端取回后过滤，命中 > 50 条时截断并在文本中说明；
- 超出 `maxBytes` 时保留**尾部**（最新日志），`truncated:true`、`omittedBytes` 给出被省略字节；
- 日志正文不写入 `structuredContent` 之外的任何日志文件；
- 文本格式：`Pod ns/name 容器 c，最近 N 行（时间范围），匹配 M 条` + 日志正文。

---

## 5. 事件与诊断（4）

### 5.1 `rancher_list_events`

**用途**：列事件，Warning 优先，按 `lastTimestamp` 倒序。
**上游**：`GET /v1/events?filter=metadata.namespace={ns}`（14 条 / 35 KB）。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `namespace` / `project` / `allNamespaces` | — | 否 | — | 作用域 |
| `involvedKind` | string | 否 | — | `Pod`/`Deployment`/`Node`… |
| `involvedName` | string | 否 | — | 对象名（前缀匹配） |
| `type` | enum | 否 | `any` | `Normal` / `Warning` / `any` |
| `reasonContains` | string | 否 | — | 原因包含 |
| `sinceMinutes` | int | 否 | 60 | 时间窗口（1–1440） |
| `limit` | int | 否 | 100 | 条数 |

**返回** `items[]`：

```jsonc
{
  "lastSeen": "2026-12-11T02:32:28Z", "type": "Warning", "reason": "Pulling",
  "object": { "kind": "Pod", "namespace": "demo", "name": "demo-app-trace-cleanup-…" },
  "message": "Pulling image \"example/demo-app-trace-cleanup:4.20.0.91\"",
  "count": 13754, "source": "kubelet", "namespace": "demo"
}
```

**错误**：`NAMESPACE_REQUIRED`、`FORBIDDEN`。
**边界**：相同 `reason + object + message` 的事件合并，`count` 累加；`managedFields` 等剔除；时间窗口按配置时区计算，输出保留 UTC 原值。

---

### 5.2 `rancher_diagnose_workload`

**用途**：一次调用完成“这个工作负载为什么不对”的诊断（剧本 S1 的核心）。
**上游**：读工作负载 + Pod 列表 + 事件 + 失败容器日志（最多 3 个）+ 节点状态。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `kind` | enum | 否 | `deployment` | 同 3.1 |
| `namespace` | string | 是 | — | 命名空间 |
| `name` | string | 是 | — | 工作负载名 |
| `logLines` | int | 否 | 100 | 每个失败容器取的日志行数（≤200） |
| `includePreviousLogs` | boolean | 否 | `true` | 同时取崩溃前日志 |

**返回**：

```jsonc
{
  "workload": { "kind": "deployment", "name": "…", "ready": 1, "desired": 1,
                "generation": 781, "observedGeneration": 781, "conditions": [ … ] },
  "pods": [ { "name": "…", "phase": "CrashLoopBackOff", "restarts": 7, "node": "…" } ],
  "warningEvents": [ { "reason": "BackOff", "message": "…", "count": 12 } ],
  "logs": [ { "pod": "…", "container": "…", "previous": true, "truncated": true, "tail": "…" } ],
  "nodes": [ { "name": "devx-node10", "ready": true, "pressures": [] } ],
  "summary": [
    "工作负载 1/1 Ready，但 Pod 容器反复重启（restartCount=7）",
    "容器日志显示 … Connection refused 连接 10.x.x.x:5432",
    "同节点无资源压力，事件无调度失败",
    "建议：检查下游数据库连通性与 Secret 配置"
  ],
  "confidence": "medium"
}
```

**错误**：`RESOURCE_NOT_FOUND`；其余单步失败写入 `meta.warnings`，不整体失败。
**边界**：
- 只描述**观测到的事实**；`summary` 每条 = 现象 + 证据，根因类结论必须带“可能”并给 `confidence`；
- 预算 200 KB，超限按“日志 → 事件 → Pod 详情”顺序裁剪；
- 无异常时 `summary` 明确说“未发现异常”，不硬凑原因；
- `confidence`：`high`（状态+事件+日志齐全）/ `medium`（缺日志或事件）/ `low`（只有状态）。

---

### 5.3 `rancher_list_operations`

**用途**：查看 Helm 安装/升级/卸载操作记录，定位部署失败。
**上游**：`GET /v1/catalog.cattle.io.operations`，可按 `metadata.namespace` 过滤。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` / `cluster` | string | 是 | — | 端点 / 集群 |
| `namespace` | string | 否 | — | 命名空间 |
| `action` | enum | 否 | `any` | `install` / `upgrade` / `uninstall` / `any` |
| `onlyFailed` | boolean | 否 | `false` | 只看 `Stalled` 或 `error=true` |
| `sinceMinutes` | int | 否 | 1440 | 时间窗口 |
| `limit` | int | 否 | 100 | 条数 |

返回条目：`namespace`、`name`、`action`、`releaseName`、`createdAt`、`stalled`、`error`、`message`、
`chart`、`version`、`podName`、`podNamespace`。`status.token` 不返回。

### 5.4 `rancher_get_operation`

**用途**：查看单条操作详情与 Helm 输出，回答“升级卡在哪一步”。
**上游**：`GET /v1/catalog.cattle.io.operations/{ns}/{name}` + `links.logs`（`text/plain`）。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` / `cluster` | string | 是 | — | 端点 / 集群 |
| `namespace` / `name` | string | 是 | — | 操作记录 |
| `includeLogs` | boolean | 否 | `true` | 读取 Helm 输出 |

`status.token` 不返回；`command` 中的 `--set` 值脱敏；日志截断保留尾部。

---

## 6. 通用资源（2，只读）

### 6.1 `rancher_list_resources`

**用途**：查看 Service/Ingress/Endpoints/HPA/PVC/PV/StorageClass/ResourceQuota/PDB/ConfigMap/NetworkPolicy。
**上游**：`GET /v1/{type}`，命名空间资源可按 `metadata.namespace` 过滤。
**注解**：`readOnlyHint:true, idempotentHint:true, openWorldHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `resource` | string | 是 | — | 资源别名，见下表 |
| `namespace` | string | 否 | — | 命名空间 |
| `clusterScoped` | boolean | 否 | `false` | PV/StorageClass 必须为 `true` |
| `nameContains` | string | 否 | — | 名称包含 |
| `limit` / `offset` | int | 否 | 100 / 0 | 分页（上限 200） |

支持别名：`service(s)`、`ingress(es)`、`endpoint(s)`、`hpa`、`pvc`、`pv`、`storageclass`、
`resourcequota(s)`、`pdb`、`configmap(s)`、`networkpolicy` / `netpol`。

**返回** `items[]`：`{ name, namespace, kind, createdAt, labels }`。

**错误**：`UNSUPPORTED`（类型不在白名单或 `secret(s)`）、`INVALID_ARGUMENT`（`clusterScoped` 不匹配）。
**边界**：Secret 永远拒绝；`pv` / `storageclass` 必须显式 `clusterScoped=true`。

---

### 6.2 `rancher_get_resource`

**用途**：查看单个资源详情（Secret 除外）。
**上游**：命名空间资源 `GET /v1/{type}/{ns}/{name}`；集群级资源 `GET /v1/{type}/{name}`。
**注解**：`readOnlyHint:true, idempotentHint:true`。

| 参数 | 类型 | 必填 | 默认 | 说明 |
|:--|:--|:--|:--|:--|
| `environment` | string | 否 | 默认 | 端点 |
| `cluster` | string | 是 | — | 集群 |
| `resource` | string | 是 | — | 同 `list_resources` |
| `namespace` | string | 条件 | — | 命名空间资源必填 |
| `name` | string | 是 | — | 资源名 |
| `clusterScoped` | boolean | 否 | `false` | PV/StorageClass 必须为 `true` |
| `includeData` | boolean | 否 | `false` | ConfigMap 是否返回 `data` |

**返回**：`{ metadata, kind, apiVersion, spec, status }`；ConfigMap 返回 `keys` 与可选 `data`；
`metadata.managedFields` 已剔除。

**错误**：`RESOURCE_NOT_FOUND`、`FORBIDDEN`、`UNSUPPORTED`。

---

## 7. 写操作（2，`standard` 模式）

### 7.1 `rancher_restart_workload`

**用途**：滚动重启工作负载（patch Pod 模板的 `kubectl.kubernetes.io/restartedAt`）。
**上游**：`GET /v1/{type}/{ns}/{name}`（取当前值）→ `PATCH /apis/apps/v1/namespaces/{ns}/{resource}/{name}`（`application/merge-patch+json`）。
**注解**：`readOnlyHint:false, destructiveHint:true, idempotentHint:false, openWorldHint:true`。

| 参数 | 类型 | 必填 | 说明 |
|:--|:--|:--|:--|
| `environment` | string | 否 | 端点 |
| `cluster` | string | 是 | 集群 |
| `kind` | enum | 是 | `deployment` / `statefulset` / `daemonset` |
| `namespace` | string | 是 | 命名空间 |
| `name` | string | 是 | 工作负载名 |
| `confirmToken` | string | 条件 | 首次不传；第二次必传 |

**首次返回**（`isError:false`）：

```jsonc
{
  "status": "confirmation_required",
  "preview": "即将滚动重启 deployment demo/demo-api；当前 1/1 Ready。令牌 5 分钟内有效。",
  "confirmToken": "…",
  "expiresAt": "2026-12-11T11:35:00+08:00"
}
```

**执行成功返回**：

```jsonc
{ "status": "executed", "action": "restart", "kind": "deployment", "namespace": "demo", "name": "demo-api" }
```

**错误**：`INVALID_ARGUMENT`（kind/名称非法）、`RESOURCE_NOT_FOUND`、`FORBIDDEN`、`CONFIRMATION_INVALID`、`UPSTREAM_ERROR`。
**边界**：只改注解，不动副本/镜像；`restartedAt` 用 UTC RFC3339；同一目标连续重启不幂等。

---

### 7.2 `rancher_scale_workload`

**用途**：调整 Deployment/StatefulSet 副本数。
**上游**：`GET /v1/{type}/{ns}/{name}` → `PATCH /apis/apps/v1/namespaces/{ns}/{resource}/{name}`（`{"spec":{"replicas":N}}`）。
**注解**：`readOnlyHint:false, destructiveHint:true, idempotentHint:false, openWorldHint:true`。

| 参数 | 类型 | 必填 | 说明 |
|:--|:--|:--|:--|
| `environment` | string | 否 | 端点 |
| `cluster` | string | 是 | 集群 |
| `kind` | enum | 是 | `deployment` / `statefulset` |
| `namespace` | string | 是 | 命名空间 |
| `name` | string | 是 | 工作负载名 |
| `replicas` | int | 是 | 0–500 |
| `confirmToken` | string | 条件 | 首次不传；第二次必传 |

**首次返回**：`status=confirmation_required` + `preview` 字符串 + `confirmToken` + `expiresAt`。
**执行成功返回**：`{ "status":"executed", "action":"scale", "kind", "namespace", "name", "replicas" }`。

**错误**：`INVALID_ARGUMENT`、`RESOURCE_NOT_FOUND`、`FORBIDDEN`、`CONFIRMATION_INVALID`、`UPSTREAM_ERROR`。
**边界**：`replicas=0` 表示停止；不检查配额/资源余量，不等待滚动完成，建议随后 `get_workload` 复查。

---

## 8. 参数速查

| 工具 | 必填 | 作用域 | 写 | 默认 limit |
|:--|:--|:--|:--:|--:|
| `rancher_list_environments` | — | — | | — |
| `rancher_probe_environment` | — | — | | — |
| `rancher_list_clusters` | — | — | || 100 |
| `rancher_get_cluster` | cluster | — | | — |
| `rancher_list_projects` | cluster | — | || 100 |
| `rancher_get_project` | cluster, project | — | | — |
| `rancher_list_namespaces` | cluster | project? | | 100 |
| `rancher_get_namespace` | cluster, namespace | — | | — |
| `rancher_list_nodes` | cluster | — | || 100 |
| `rancher_list_workloads` | cluster, kind? | namespace/project/allNamespaces | || 100 |
| `rancher_get_workload` | cluster, namespace, name | — | | — |
| `rancher_list_pods` | cluster | namespace/project/allNamespaces | || 100 |
| `rancher_get_pod` | cluster, namespace, name | — | | — |
| `rancher_get_pod_logs` | cluster, namespace, pod | — | | — |
| `rancher_list_events` | cluster | namespace/project/allNamespaces | || 100 |
| `rancher_diagnose_workload` | cluster, namespace, name | — | | — |
| `rancher_list_operations` | cluster | namespace? | | 100 |
| `rancher_get_operation` | cluster, namespace, name | — | | — |
| `rancher_list_resources` | cluster, type | namespace/project/allNamespaces | || 100 |
| `rancher_get_resource` | cluster, type, name | namespace? | | — |
| `rancher_restart_workload` | cluster, kind, namespace, name | — | ✅ | — |
| `rancher_scale_workload` | cluster, kind, namespace, name, replicas | — | ✅ | — |

---

## 9. 端点映射

### 9.1 逐工具上游

| 工具 | 上游 |
|:--|:--|
| `list_environments` | 无（本地配置） |
| `probe_environment` | `GET /v3/settings/server-version`、`GET /v3/users?me=true`、`GET /v3/clusters` |
| `list_clusters` | `GET /v3/clusters` |
| `get_cluster` | `GET /v3/clusters/{id}` + 命名空间/项目统计 |
| `list_projects` | `GET /v3/clusters/{id}/projects?limit=100` + `GET /v1/namespaces` |
| `get_project` | `GET /v3/projects/{id}` + `GET /v1/namespaces` |
| `list_namespaces` | `GET /k8s/clusters/{id}/v1/namespaces` |
| `get_namespace` | `GET /v1/namespaces/{name}`（可选 3 次列表） |
| `list_nodes` | `GET /v1/nodes` |
| `list_workloads` | `GET /v1/{steveType}?filter=metadata.namespace={ns}` |
| `get_workload` | `GET /v1/{steveType}/{ns}/{name}` |
| `list_pods` | `GET /v1/pods?filter=metadata.namespace={ns}` |
| `get_pod` | `GET /v1/pods/{ns}/{name}`；可选 events/metrics |
| `get_pod_logs` | `GET /k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log` |
| `list_events` | `GET /v1/events?filter=metadata.namespace={ns}` |
| `diagnose_workload` | 以上组合 |
| `list_operations` | `GET /v1/catalog.cattle.io.operations` |
| `get_operation` | `GET /v1/catalog.cattle.io.operations/{ns}/{name}` + `links.logs` |
| `list_resources` | `GET /v1/{type}?filter=metadata.namespace={ns}` |
| `get_resource` | `GET /v1/{type}/{ns}/{name}` |
| `restart_workload` | `GET /v1/{type}/{ns}/{name}` + `PATCH /apis/apps/v1/namespaces/{ns}/{resource}/{name}` |
| `scale_workload` | 同上，patch `spec.replicas` |

### 9.2 类型与别名

| 用户写法 | Steve 类型 |
|:--|:--|
| `deployment` / `deploy` | `apps.deployments` |
| `statefulset` / `sts` | `apps.statefulsets` |
| `daemonset` / `ds` | `apps.daemonsets` |
| `job` | `batch.jobs` |
| `cronjob` / `cj` | `batch.cronjobs` |
| `replicaset` / `rs` | `apps.replicasets` |
| `service` / `services` | `services` |
| `ingress` / `ingresses` | `networking.k8s.io.ingresses` |
| `configmap` / `configmaps` | `configmaps` |
| `endpoint` / `endpoints` | `endpoints` |
| `hpa` | `autoscaling.horizontalpodautoscalers` |
| `resourcequota` / `resourcequotas` | `resourcequotas` |
| `pdb` | `policy.poddisruptionbudgets` |
| `networkpolicy` / `netpol` | `networking.k8s.io.networkpolicies` |
| `storageclass` | `storage.k8s.io.storageclasses` |
| `pvc` | `persistentvolumeclaims` |
| `pv` | `persistentvolumes` |
| `secret` | **拒绝**（`UNSUPPORTED`） |

`list_resources` / `get_resource` 只接受上表白名单；不在表内返回 `UNSUPPORTED`。`pv` / `storageclass` 必须 `clusterScoped=true`。

---

## 10. 评审记录

| 日期 | 版本 | 内容 |
|:--|:--|:--|
| 2026-12-11 | v0.1 | 初稿：21 个工具、含 delete |
| 2026-12-11 | v0.2 | 包名改 `@fzdz/rancher-mcp`；写操作收敛为 restart/scale；补模式矩阵、确认流程、逐工具错误与边界、评审清单 |

**待办**（评审通过后进入编码）：

- [x] R1–R19 逐条给出结论；
- [ ] `PATCH` 语义在目标 Rancher 上实测（M4 首项）；
- [ ] 用 `scripts/generate-tool-spec.ts` 从 zod schema 反向生成参数表，保证文档不漂移。
