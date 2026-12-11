# Rancher API 兼容性分析（真机实测）

> 设计基线文档；示例中的地址、集群与工作负载均为占位，最终行为以代码和 README 为准。

> 目标：`https://rancher.example.com`（Rancher **v2.13.1**）
> 探测时间：2026-12-11 10:53–11:02（Asia/Shanghai）
> 身份：`u-demo`（持有者令牌，**临时测试令牌**，不写入仓库）
> 用途：为 [`design.md`](./design.md) 的查询策略、错误映射、体积预算提供证据
> 复现方式：`TOKEN` 从环境变量读取，本文所有命令用 `$RANCHER_MCP_TOKEN` 占位

---

## 0. 探测环境

| 项 | 值 |
|:--|:--|
| Rancher 版本 | `v2.13.1`（`GET /v3/settings/server-version`） |
| API 根 | `/v3`（Norman，`apiVersion` = `management.cattle.io/v3`，288 个 schema） |
| 集群代理 | `/k8s/clusters/{clusterId}/v1/...`（Steve）、`/k8s/clusters/{clusterId}/api/v1/...`（原生 K8s） |
| 集群 | 4 个，全部 `active`，K8s `v1.34.3` |
| 认证 | `Authorization: Bearer token-xxx:secret` |

---

## 1. 认证与身份

| 请求 | 结果 |
|:--|:--|
| `GET /v3/clusters` + 有效令牌 | 200，4 个集群，45 KB，0.24 s |
| `GET /v3/users?me=true` | 200，返回 1 个用户（`u-demo`） |
| `GET /v3/clusters` + `token-xxx:yyy`（伪造） | **401** `{"type":"error","status":"401","message":"Unauthorized 401: must authenticate"}` |
| `GET /k8s/clusters/c-nope/v1/pods` | **401（空 body）** —— 未知集群不是 404 |

**结论**：401 有两种语义，必须结合请求路径判断；令牌与集群都不可缓存“可用性”结论。

---

## 2. API 映射

| 资源 | 端点 | 标识形态 | 备注 |
|:--|:--|:--|:--|
| 集群列表 | `GET /v3/clusters` | `c-demo1` | Norman，字段含 `state/nodeCount/version/allocatable/requested` |
| 集群详情 | `GET /v3/clusters/{id}` | 同上 | `links` 含 `projects/namespaces/nodes` 等 |
| 项目列表 | `GET /v3/clusters/{id}/projects` 或 `GET /v3/projects?limit=200` | `c-demo1:p-lcmg8` | Norman；`pagination.total` 有效 |
| 项目详情 | `GET /v3/projects/{id}`（含 `:` 时需编码） | 同上 | 不可见项目会 403/404 |
| 命名空间列表 | `GET /k8s/clusters/{id}/v1/namespaces` | `demo` | Steve 一次 207 条 / 472 KB |
| 命名空间列表（Norman） | `GET /v3/clusters/{id}/namespaces?limit=100&marker=...` | 同上 | 100/页，3 页 1.44 s，`projectId` 是完整 id |
| Deployment | `/v1/apps.deployments`、`/v1/apps.deployments/{ns}/{name}` | `ns/name` | 695 条 / 7.16 MB |
| StatefulSet | `/v1/apps.statefulsets` | `ns/name` | 187 条 / 2.24 MB |
| DaemonSet | `/v1/apps.daemonsets` | `ns/name` | 同构 |
| Job/CronJob | `/v1/batch.jobs`、`/v1/batch.cronjobs` | `ns/name` | 同构 |
| ReplicaSet | `/v1/apps.replicasets` | `ns/name` | 83 条 / 759 KB（单命名空间） |
| Pod | `/v1/pods`、`/v1/pods/{ns}/{name}` | `ns/name` | 741 条 / 9.46 MB |
| 事件 | `/v1/events` | `ns/name` | 单命名空间 14 条 / 35 KB |
| 节点 | `/v1/nodes` | 名称 | 61 条 / 984 KB |
| 节点指标 | `/v1/metrics.k8s.io.nodes` | 名称 | metrics-server 可用，53 KB |
| Pod 指标 | `/v1/metrics.k8s.io.pods` | `ns/name` | 单命名空间 22 条 / 22 KB |
| Pod 日志 | `/k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log` | — | **原生代理**，`text/plain` |
| 服务/Ingress/ConfigMap/PVC | `/v1/services`、`/v1/ingresses`、`/v1/configmaps`、`/v1/persistentvolumeclaims` | `ns/name` | 通用资源工具覆盖 |

---

## 3. 实测数据

| 请求 | HTTP | 条数 | 体积 | 耗时 |
|:--|--:|--:|--:|--:|
| `/v3` | 200 | — | 2 135 B | 0.24 s |
| `/v3/schemas?limit=1` | 200 | total 288 | 10 778 B | — |
| `/v3/clusters` | 200 | 4 | 45 390 B | 0.24 s |
| `/v3/users?me=true` | 200 | 1 | 2 344 B | 1.18 s（冷启动） |
| `/v3/projects?limit=200` | 200 | 9 | 45 758 B | ~0.3 s |
| `/v3/clusters/c-demo1/projects?limit=100` | 200 | 3 | 16 757 B | ~0.3 s |
| `/v1/namespaces`（c-demo1） | 200 | 207 | 472 357 B | 0.38 s |
| `/v1/apps.deployments`（c-demo1） | 200 | 695 | 7 156 304 B | 2.67 s |
| `/v1/apps.statefulsets`（c-demo1） | 200 | 187 | 2 238 336 B | 1.10 s |
| `/v1/pods`（c-demo1） | 200 | 741 | 9 457 135 B | 3.58 s |
| `/v1/nodes`（c-demo1） | 200 | 61 | 984 002 B | 0.50 s |
| `/v1/events?filter=metadata.namespace=demo` | 200 | 14 | 34 943 B | 0.30 s |
| `/v1/metrics.k8s.io.nodes` | 200 | 61 | 53 118 B | 0.75 s |
| `/v1/metrics.k8s.io.pods?filter=metadata.namespace=demo` | 200 | 22 | 21 706 B | — |
| `/v1/apps.deployments?filter=metadata.namespace=demo` | 200 | 21 | 182 093 B | 0.26 s |
| `/v1/pods?filter=metadata.namespace=demo` | 200 | 37 | 405 836 B | 0.46 s |
| `/v1/apps.statefulsets?filter=metadata.namespace=demo` | 200 | 4 | 42 966 B | 0.24 s |
| Pod 日志 `?tailLines=5` | 200 | 5 行 | 872 B | 0.29 s |

单条体积构成（Pod）：原始 ~10 KB，其中 `metadata.managedFields` 4.8 KB、`metadata.relationships` 与注解若干；投影后 200–400 B。

---

## 4. 兼容性坑（按影响排序）

### Q1 Steve 的 `limit` / `continue` / `sort` 全部被忽略

```
GET /k8s/clusters/c-demo1/v1/apps.deployments?limit=3
→ 200, 7 156 304 B, items = 695（不是 3）
GET ...?limit=3&sort=metadata.name        → 695，顺序不变
GET ...?limit=3&continue=                 → 695
GET ...?namespaces=adcs                   → 695（参数被忽略）
GET ...?projects=p-dztdf                  → 695（参数被忽略）
```

对比：Norman 的 `?limit=1` 有效（`/v3/schemas?limit=1` 只回 1 条，`pagination.total=288`）。

**影响**：不能依赖服务端分页；列表体积与模型上下文直接相关。
**对策**：MCP 层做 `offset/limit`（作用在投影后的数组），并强制命名空间作用域。

### Q2 Steve 多字段 `filter` 结果不可预测

```
filter=metadata.namespace=demo                          → 21（Deployment，正确）
filter=metadata.namespace=demo,metadata.name=demo-api    → 21（name 未生效）
filter=metadata.name=ai-llm-knowledge-integration,metadata.namespace=demo → 21（name 未生效）
filter=metadata.name=ai-llm-knowledge-integration            → 1（单独用有效）
filter=metadata.namespace=demo,metadata.state.name=running → 163（Pod；demo 只有 37 个）
filter=metadata.state.name=running                           → 131
filter=metadata.namespace=demo,metadata.labels.app=demo  → 37（label 未生效）
filter=metadata.labels.app=demo                              → 0（label 过滤不支持）
```

**影响**：多条件组合会静默返回错误集合，是最危险的一类问题（不报错、结果错）。
**对策**：**每次请求只用一个 filter 字段**（`metadata.namespace` 优先，其次 `metadata.name`），其余条件客户端过滤；DTO 层做最终断言。

### Q3 其它被忽略/不支持的参数

| 参数 | 结果 |
|:--|:--|
| `labelSelector=app=demo` | 被忽略（返回全部 741 Pod） |
| `fieldSelector=metadata.namespace=adcs` | 被忽略 |
| `excludeFields=metadata.annotations` | 被忽略（体积不变） |
| `projects=p-dztdf` | 被忽略 |
| `/v1/namespaces/{ns}/apps.deployments`（命名空间子路径） | **404** |
| `/v3/namespaces?clusterId=...`（全局命名空间） | **404**，必须用 `/v3/clusters/{id}/namespaces` |

**对策**：不要在 client 里“顺手加参数”，参数白名单只允许 `filter`（单字段）；项目筛选解析为命名空间集合。

### Q4 Pod 日志不在 Steve

```
GET /k8s/clusters/c-demo1/v1/pods/demo/demo-api-0/log?tailLines=5
→ 200，JSON —— 返回的是 Pod 对象（20 627 B），不是日志
```

Pod 的 `links` 里只有 `patch/remove/self/update/view`，**没有 `log`**。

**对策**：日志端点固定为原生代理：

```
GET /k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log
    ?container=demo-api&tailLines=200&timestamps=true
→ 200, content-type: text/plain
```

参数实测：`tailLines`、`sinceSeconds`、`container`、`timestamps` 有效；`previous=true` 在没有上一实例时 **400**；`tailLines=0` 返回空；`container=nope` **400** `container nope is not valid for pod demo-api-0`。

注意：给该端点加 `Accept: text/plain` 会得到 **406**（
`only the following media types are accepted: application/json...` 来自普通 API 路径），日志请求保持默认头即可。

### Q5 原生代理与 Steve 的 RBAC 不一致

```
GET /k8s/clusters/c-demo1/api/v1/namespaces/adcs/pods
→ 403 pods is forbidden: User "u-demo" cannot list resource "pods" ... namespace "adcs"

GET /k8s/clusters/c-demo1/v1/pods?filter=metadata.namespace=demo
→ 200（37 条）

GET /k8s/clusters/c-demo1/api/v1/namespaces/demo/pods/demo-api-0/log?tailLines=5
→ 200（text/plain）
```

**影响**：不能假设“Steve 能列 = 原生能列”，也不能假设“能列 = 能看日志”。
**对策**：每个操作独立错误映射；日志失败时返回 `FORBIDDEN` + 上游 message，并建议改用 `rancher_get_pod` 的容器状态判断。

### Q6 未知资源的状态码语义

| 场景 | 状态码 | body |
|:--|:--|:--|
| 未知集群 | **401** | 空 |
| 不存在的命名空间/Pod（被 RBAC 先拦） | **403** | `pods "x" is forbidden: User ... cannot get resource "pods" ...` |
| 有权限但不存在 | **404** | `{"code":"NotFound","message":"deployments.apps \"no-such\" not found"}` |
| 无效容器名 | **400** | `{"code":"BadRequest","message":"container nope is not valid for pod demo-api-0"}` |

**对策**：错误映射按 `路径 + 状态码 + body` 三元组判定，见 `design.md` §9.7。

### Q7 项目可见性 ≠ 命名空间可见性

```
GET /v3/projects?limit=200                → 9 个（4 集群）
GET /v3/clusters/c-demo1/projects         → 3 个（全媒体/大数据/融媒体）
GET /k8s/clusters/c-demo1/v1/namespaces    → 207 个，引用 16 个不同 projectId
```

命名空间上的 projectId 出现在两处：

```
metadata.labels["field.cattle.io/projectId"]      = "p-lcmg8"        （短）
metadata.annotations["field.cattle.io/projectId"] = "c-demo1:p-lcmg8"（完整）
```

Norman 命名空间对象的 `projectId` 字段是完整 id（`c-demo1:p-lcmg8`）。

**对策**：`list_projects` 合并“命名空间中出现但不可见”的项目（`accessible:false`，仅有 id 与命名空间数）；`get_project` 对不可见项目降级为命名空间聚合，不报错。

### Q8 冗余字段占比极高

- `metadata.managedFields`：单 Pod 4.8 KB；
- `metadata.annotations["kubectl.kubernetes.io/last-applied-configuration"]`：Deployment 上常见 3–8 KB；
- `metadata.relationships`：Steve 额外注入的对象关系。

**对策**：投影 DTO 统一剔除三者；`get_resource` 默认不带注解，需要时用 `includeAnnotations`。

### Q9 metrics-server 可用，但需按集群探测

`/v1/metrics.k8s.io.nodes` 与 `/v1/metrics.k8s.io.pods` 在 dev 集群均 200。不同集群可能未装 metrics-server，必须按集群探测并降级（`supported:false`），不能整体失败。

### Q10 Steve 项目的 `projects` 类型不存在

```
GET /k8s/clusters/c-demo1/v1/projects → 404（0 B）
GET /k8s/clusters/c-demo1/v1/projects/c-demo1:p-lcmg8 → 404
```

项目只能走 Norman（`/v3/...`），且受 RBAC 限制。

### Q11 Norman 分页有效但要注意 marker

`/v3/clusters/c-demo1/namespaces?limit=3` 返回 `pagination.next`（含 `marker`），按下一页 URL 取即可；三页共 207 条、约 301 KB、总耗时 1.44 s。与 Steve 一次性 472 KB/0.38 s 相比，**Steve 更快**，因此命名空间列表优先走 Steve，仅项目详情里的配额用 Norman 字段。

### Q12 名称唯一性

- 集群名唯一（`dev/stage/test/dev-kunpeng`），但集群 id 才是稳定标识；
- 项目显示名**跨集群重复**（`c-demo2`、`c-demo3`、`c-demo1` 都有“示例项目”/“全媒体产品事业部”），项目名不能单独定位；
- 命名空间名在集群内唯一，跨集群可能重复（如 `default`）。

---

## 5. 权限矩阵（当前临时令牌，仅代表这一次探测）

| 操作 | 结果 |
|:--|:--|
| 列集群 / 项目 / 命名空间 | ✅ |
| Steve 列 Deployment/StatefulSet/Pod（全集群、单命名空间） | ✅ |
| Steve 读单个 Deployment/Pod | ✅ |
| 原生代理 `list pods`（`adcs` 命名空间） | ❌ 403 |
| 原生代理 读 Pod 日志（`demo/demo-api-0`） | ✅ 200 |
| Steven `projects` 类型 | ❌ 404（类型不存在，不是权限问题） |
| metrics.k8s.io | ✅ |

> 该令牌是临时测试令牌，权限可能随时变化；服务必须按“每个调用都可能 403”来设计，而不是按这张表写死。

---

## 6. 对设计的硬约束（结论）

1. **列表必须有命名空间作用域**，全命名空间需显式开关并提示体积；
2. **分页、排序、标签过滤、健康度过滤全部在 MCP 侧完成**；
3. **每次 Steve 请求只带一个 filter**；
4. **日志走原生代理**，并单独处理 400/403/404；
5. **错误映射必须区分“未知集群 401”“令牌无效 401”“RBAC 403”“真 404”**；
6. **响应一律投影**，剔除 `managedFields`/last-applied/relationships；
7. **项目可见性要兜底**，不能因为 `/v3/projects` 少就认为项目不存在；
8. **metrics 能力按集群探测**，失败降级不影响主流程；
9. **短 TTL 缓存**（10 s 级）是排障体验的一部分，不是可选优化；
10. **令牌只在 env/file**，日志与错误信息必须脱敏。

---

## 7. 复现脚本（片段）

```bash
export RANCHER_MCP_BASE_URL='https://rancher.example.com'
export RANCHER_MCP_TOKEN='token-xxxxx:yyyy'   # 不要写进仓库

# 版本与身份
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" "$RANCHER_MCP_BASE_URL/v3/settings/server-version"
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" "$RANCHER_MCP_BASE_URL/v3/users?me=true"

# 集群 / 项目 / 命名空间
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" "$RANCHER_MCP_BASE_URL/v3/clusters"
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" "$RANCHER_MCP_BASE_URL/v3/clusters/c-demo1/projects"
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" "$RANCHER_MCP_BASE_URL/k8s/clusters/c-demo1/v1/namespaces"

# 工作负载与 Pod（注意：limit 无效，全命名空间 7–9 MB）
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" \
  "$RANCHER_MCP_BASE_URL/k8s/clusters/c-demo1/v1/apps.deployments?filter=metadata.namespace=demo"
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" \
  "$RANCHER_MCP_BASE_URL/k8s/clusters/c-demo1/v1/pods?filter=metadata.namespace=demo"

# 日志（原生代理）
curl -sS -H "Authorization: Bearer $RANCHER_MCP_TOKEN" \
  "$RANCHER_MCP_BASE_URL/k8s/clusters/c-demo1/api/v1/namespaces/demo/pods/demo-api-0/log?tailLines=5"
```

---

## 8. 实现对照（2026-12-11）

| 兼容性结论 | 实现位置 |
|:--|:--|
| 列表作用域必须显式 | `namespace` / `project` / `allNamespaces` 三选一；缺省报 `NAMESPACE_REQUIRED` |
| 分页、排序、标签、健康度在 MCP 侧 | 拉取后在服务内过滤、排序、分页；`limit` 默认 100、上限 200 |
| 项目不可见时用命名空间兜底 | 项目列表 403 降级为空，再由命名空间 `field.cattle.io/projectId` 聚合 |
| Pod 日志走原生代理 | `/k8s/clusters/{id}/api/v1/namespaces/{ns}/pods/{pod}/log` |
| 写操作走命名空间原生路径 | `/apis/apps/v1/namespaces/{ns}/{resource}/{name}` |
| metrics 按集群探测、失败降级 | `probe_environment` 与 `get_cluster` 探测；`get_pod` 按需 |
| 短 TTL 缓存 | 默认 10 s，按 endpoint + cluster 隔离 |
| 令牌只在 env/file | `RANCHER_MCP_TOKEN` / `_TOKEN_FILE`；错误与日志脱敏 |

> 本文 Q1–Q12 是 2026-12-11 的实测记录；实现按上述约束落地，未改变原始证据。
