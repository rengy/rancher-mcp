# tool-spec 评审单（R1–R19）

> 设计基线文档；示例中的地址、集群与工作负载均为占位，最终行为以代码和 README 为准。

> 用途：记录 [`tool-spec.md`](./tool-spec.md) 的评审结论。
> 状态：**R1–R12、R18、R19 均已确认**；下文“待确认/建议”为评审过程记录，最终以 §0 状态总览为准。
> 关联：[`design.md`](./design.md) §14.2、[`api-compatibility.md`](./api-compatibility.md)

## 0. 状态总览

| # | 主题 | 状态 | 结论/建议 |
|:--|:--|:--:|:--|
| R1 | 工作负载工具形态 | ✅ 已确认（2026-12-11） | `kind` 枚举 |
| R2 | v1 是否支持多环境 | ✅ 已确认（2026-12-11） | 支持多 Rancher 端点 |
| R3 | 默认集群 | ✅ 已确认 | 支持 `RANCHER_MCP_DEFAULT_CLUSTER`，未配置时工具需显式传 cluster |
| R4 | 通用资源与敏感内容 | ✅ 已确认 | 只读提供；Secret 永远拒绝，ConfigMap 默认只返回 key |
| R5 | 列表默认值与作用域 | ✅ 已确认 | limit 100；namespace/project/allNamespaces 三选一 |
| R6 | 日志默认值与落盘 | ✅ 已确认 | 500 行 / 256 KB / 不落盘 |
| R7 | `diagnose_workload` 结论边界 | ✅ 已确认 | 事实 + 可能原因 + 建议，结论必须带证据 |
| R8 | 写操作范围与边界 | ✅ 已确认 | restart 三类、scale Deploy/StatefulSet 0–500，仅 standard |
| R9 | 确认令牌参数 | ✅ 已确认（2026-12-11） | 300 s、无 nonce、随机密钥 |
| R10 | 受保护集群/命名空间名单 | ✅ 已确认 | v1 不做，预留 |
| R11 | metrics 默认行为 | ✅ 已确认 | `get_pod` 默认不带，`includeMetrics=true` 开启 |
| R12 | 输出格式 | ✅ 已确认 | 中文摘要 + 结构化 JSON |
| R18 | Helm 操作记录 | ✅ 已确认 | 新增 list/get 两个只读工具，get 默认带日志 |
| R19 | Pending Pod 等待原因 | ✅ 已确认 | `get_pod` 返回 scheduling + 自动 Warning 事件 |

---

## R1 工作负载工具形态 ✅

**问题**：Deployment/StatefulSet/DaemonSet/Job/CronJob 是共用一个 `kind` 枚举，还是每类一个独立工具？

| 选项 | 工具数 | 优点 | 缺点 |
|:--|--:|:--|:--|
| **A. `kind` 枚举** | 20 | 工具少、模型选择成本低、新增类型不改工具面 | 参数多一个枚举 |
| B. 每类独立 | 26 | 工具名直白（`list_deployments`） | 工具面膨胀，模型易在相似工具间选错 |
| C. 枚举 + 常用独立 | 22 | 兼顾直白与通用 | 两套入口，文档/测试成本翻倍 |

**结论**：A。`list_workloads` / `get_workload` 两个工具覆盖 5 类；`kind` 默认 `deployment`。
**影响**：`tool-spec` §3、`design` §8.3；`--print-tools` 总数 20。
**若改选 B/C**：需重写 §3、§8 速查、§9 端点映射，并调整测试用例（约 +0.5 d）。

---

## R2 多环境 ✅

**问题**：是否在 v1 支持多个 Rancher 端点（如 dev / 预发 / 生产）？

| 选项 | 成本 | 优点 | 缺点 |
|:--|--:|:--|:--|
| **A. 支持多环境** | +0.5 d | 与 jenkins 同构，未来接生产不用改协议 | 配置项增多 |
| B. 仅单端点 | 0 | 最简单 | 接第二个 Rancher 时要改配置结构 |
| C. 无环境概念 | 0 | 工具参数更少 | 无法区分多端点，命名冲突 |

**结论**：A。环境注册表 + `environment` 可选参数 + `list_environments`。

**落地细节（需在 M0 固化）**：

1. 环境变量：`RANCHER_MCP_{ENV}_BASE_URL` / `_TOKEN`；默认环境用 `RANCHER_MCP_BASE_URL`（环境名 `default`）；
2. 默认端点选择：`RANCHER_MCP_DEFAULT_ENV` → 唯一端点 → 多个端点且未指定则 `ENV_REQUIRED`；
3. 保留名：`default/http/server/config/log/tools/limits/tls/proxy/env` 不能作为自定义环境名（照抄 jenkins）；
4. 工具参数 `environment?: string` 出现在除 `list_environments` 外的所有工具；
5. 配置校验失败在启动阶段一次性报错（退出码 2），不等到调用时。

**影响**：`config/schema.ts` 用 `endpoints: Record<string, EndpointConfig>`；`AppContext` 里放 `EnvironmentResolver`；测试增加环境解析与保留名用例。

---

## R3 默认集群 ⏳

**问题**：用户不传 `cluster` 时怎么办？

| 选项 | 行为 | 风险 |
|:--|:--|:--|
| **A. 可配置默认集群** | `RANCHER_MCP_DEFAULT_CLUSTER` 生效；未配置则 `CLUSTER_REQUIRED` | 低；默认值可审计 |
| B. 永远必填 | 每次调用都必须写 `cluster` | 最安全，但模型常忘，排障轮次变长 |
| C. 未配置时自动取第一个 active 集群 | 零参数 | **高**：可能误操作非预期集群 |

**建议**：A。
**细节**：默认值接受 id 或 name；解析失败时启动即报错（fail fast），不留到调用时；`probe_environment` 返回 `defaultCluster`，方便模型确认。
**需要确认**：默认集群是否按**名称**配置更符合团队习惯（如 `RANCHER_MCP_DEFAULT_CLUSTER=dev`），还是按 id（`c-demo1`）？当前设计两者都接受，文档示例用 `dev`。

---

## R4 通用资源与敏感内容 ⏳

**问题**：是否提供 `rancher_list_resources` / `rancher_get_resource`？ConfigMap/Secret 的内容如何暴露？

| 选项 | 覆盖 | 安全 | 工具数 |
|:--|:--|:--|--:|
| **A. 只读通用工具 + Secret 永远拒绝 + ConfigMap 只返回 key** | 长尾资源全覆盖 | 高 | 20 |
| B. 通用工具 + `allowSensitive=true` 可读 Secret | 最全 | 低（敏感数据进模型上下文） | 20 |
| C. 不做通用工具，只固定 5 类资源 | 窄 | 高 | 18 |

**建议**：A。
**理由**：排障 90% 的场景是“看看 Service/Ingress/PVC/ConfigMap 元数据”，不需要 value；Secret 一旦进上下文就无法撤回，且模型可能把它写进回答。
**需要确认**：ConfigMap 排障时是否确实需要看 value（比如启动参数配错）？若需要，可加 `includeData=true`（默认 false，且只对 ConfigMap 生效，Secret 仍拒绝）。

---

## R5 列表默认值与命名空间必填 ⏳

**问题**：列表默认 `limit=50`、必须给 `namespace` 或 `allNamespaces=true`，是否过于严格？

| 选项 | 默认 limit | 命名空间 | 风险 |
|:--|--:|:--|:--|
| **A. 当前设计** | 50 | 必填或显式 `allNamespaces` | 低；全局扫描多一个参数 |
| B. 放宽条数 | 100 | 同上 | 中；上下文压力 ↑ |
| C. 允许无命名空间 | 10 | 可省略 | 高；模型易触发 7–9 MB 查询 |

**建议**：A。
**理由**：dev 集群全命名空间列表实测 7.16 MB / 9.46 MB；一次误触发就会挤爆上下文并拖慢 3 s+。50 条足够覆盖单命名空间的常见工作负载。
**需要确认**：`allNamespaces=true` 是否需要再加一个 `confirmAllNamespaces=true` 双保险？建议**不加**（一个参数已足够显式）。

---

## R6 日志默认值与落盘 ⏳

**问题**：日志默认取多少、是否支持落盘？

| 选项 | 默认 | 落盘 | 上下文压力 |
|:--|:--|:--|:--|
| **A. 当前设计** | 200 行 / 128 KB | 不支持 | 低 |
| B. 加 `saveTo` | 200 行 / 128 KB | 白名单目录 | 低，但引入路径/清理问题 |
| C. 更大默认 | 500 行 / 256 KB | 不支持 | 中 |

**建议**：A。日志是排障高频操作，200 行足够定位异常；需要更多时模型可以带 `sinceSeconds`/`grep` 二次取。
**需要确认**：
1. 是否需要 `container=all` 聚合多容器日志？建议**不做**（逐容器更清晰，避免日志交错）；
2. `grep` 最多返回 50 条匹配是否够用？
3. `saveTo` 是否留到后续版本（建议 M6 可选）？

---

## R7 `diagnose_workload` 结论边界 ⏳

**问题**：诊断结果能不能给“原因”？

| 选项 | 输出 | 风险 |
|:--|:--|:--|
| **A. 事实 + 可能原因 + confidence** | 证据、可能原因、建议动作 | 中；需约束措辞 |
| B. 只给事实 | 状态、事件、日志原文 | 低；模型帮助有限 |
| C. 给明确根因 | “根因是数据库连接失败” | 高；容易幻觉 |

**建议**：A。
**约束**：
- `summary` 每条 = 现象 + 证据，根因类结论必须带“可能”；
- `confidence` 三档：`high`（状态+事件+日志齐全）、`medium`（缺日志或事件）、`low`（只有状态）；
- 不跨命名空间推断（如下游服务在别的 ns），需要时提示模型另查；
- 无异常时明确说“未发现异常”，不硬凑。
**需要确认**：是否接受“可能原因”出现在 `summary`？还是只放在单独的 `possibleCauses[]` 字段里（更醒目、便于程序消费）？

---

## R8 写操作范围与边界 ⏳

**子项**：

| 子项 | 建议 | 备选 |
|:--|:--|:--|
| restart 支持的 kind | `deployment/statefulset/daemonset` | 仅前两类 |
| scale 支持的 kind | `deployment/statefulset` | 仅 deployment |
| scale 允许 0 副本 | 允许（preview 强提示） | 禁止，最小 1 |
| replicas 上限 | 100 | 50 / 500 |
| Job/CronJob 的 suspend/resume | v1 不做 | 作为第三/第四个写工具 |

**建议**：按左列。理由：restart 对 DaemonSet 是“逐个节点重建”，有现实排障价值；scale=0 是临时止损的常见手段，但必须强提示；100 足以覆盖常规服务，防止误传大数。
**需要确认**：是否需要在 `preview` 中显示“当前副本 / 目标副本 / 命名空间配额余量”？配额余量需要额外查询，建议 v1 只显示副本变化与影响文案。

---

## R9 确认令牌参数 ⏳

| 选项 | TTL | 状态 | 安全 | 复杂度 |
|:--|--:|:--|:--|:--|
| **A. 无状态 HMAC** | 300 s | 无 | 中（防误触，不防重放） | 低 |
| B. 更长 TTL | 300 s | 无 | 中 | 低 |
| C. 一次性 nonce | 120 s | 需存储 | 高 | 中（多实例需共享存储） |

**建议**：A。令牌绑定 `env/cluster/kind/ns/name/paramsHash`，改任何参数都会失效；TTL 够用户确认。
**需要确认**：未配置 `policy.confirmSecret` 时随机生成（进程重启后旧令牌失效）是否接受？还是要求必须配置固定密钥（多副本部署时一致）？

---

## R10 受保护集群/命名空间名单 ⏳

| 选项 | 行为 | 配置复杂度 |
|:--|:--|:--|
| **A. v1 不做** | 仅靠 `read-only` 默认与确认令牌 | 0 |
| B. 只读配置 `protectedClusters` | 命中即 `POLICY_DENIED` | 低 |
| C. B + 需要额外 flag 才能写 | 双重开关 | 中 |

**建议**：A。当前只有一个开发环境；等接入生产 Rancher 时再加，错误码 `POLICY_DENIED` 已预留。
**需要确认**：是否现在就设计成“只要集群名包含 `prod` 就默认保护”？建议不引入隐式规则（隐式规则比没有规则更危险）。

---

## R11 metrics 默认行为 ⏳

| 选项 | 额外请求 | 体验 |
|:--|:--|:--|
| **A. 默认不带，显式 `includeMetrics`** | 0 | 需要时多一次 22 KB 请求 |
| B. `get_pod` 默认带 | 1 | 详情更完整，但 metrics-server 不可用时多一次失败 |
| C. 列表也带 | N（按命名空间） | 上下文与延迟都上升 |

**建议**：A。
**需要确认**：`list_pods` 是否需要 `includeMetrics`（按命名空间一次请求，37 条 22 KB）？建议 v1 不支持，先做详情；列表看 CPU/内存用 `list_nodes` + 集群容量。

---

## R12 输出格式 ⏳

| 选项 | 形式 | 可读性 | token |
|:--|:--|:--|:--|
| **A. 中文摘要短列表 + 结构化 JSON** | 首句结论 + ≤30 行 | 高 | 低 |
| B. Markdown 表格 | 宽表 | 高 | 中高 |
| C. 纯文本 | 无结构 | 中 | 低 |

**建议**：A。宽表在窄屏客户端会折行，且列对齐消耗 token；结构化数据放 `structuredContent`，需要表格时客户端自己渲染。
**需要确认**：
1. 摘要首句用“结论：…”还是“共 N 个…”？建议按场景：诊断类用“结论”，列表类用“共 N 个”；
2. 时间显示：`2026-12-11 11:43:59 +08:00` + 原值毫秒，是否合适？

---

## 评审节奏

| 轮次 | 条目 | 状态 |
|:--|:--|:--|
| 第 1 轮 | R1、R2 | ✅ 已完成 |
| 第 2 轮 | R3、R4、R5、R6 | ⏳ 本轮 |
| 第 3 轮 | R7、R8、R9、R10 | 待开始 |
| 第 4 轮 | R11、R12 + 定稿 | 待开始 |

评审完成后：

1. 把结论回填到 [`tool-spec.md`](./tool-spec.md) §0.8 与 [`design.md`](./design.md) §14.2；
2. 关闭 `tool-spec` 的“评审稿”标记，版本升到 v1.0；
3. 进入 M0 编码。
