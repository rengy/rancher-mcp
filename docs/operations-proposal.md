# `catalog.cattle.io.operation` 查看工具提案

> 设计基线文档；示例中的地址、集群与工作负载均为占位，最终行为以代码和 README 为准。

> 背景：用户指出“操作查看”指 Rancher 的 `catalog.cattle.io.operation`（Helm 安装/升级/卸载操作记录）。
> 实测环境：stage `c-demo2` 有 6 条记录，dev `c-demo1` 为 0；记录在命名空间下。
> 结论：**建议新增 2 个只读工具**，`list_operations` + `get_operation`；工具数 20 → 22。

---

## 1. 实测事实

### 1.1 类型与位置

| 项 | 值 |
|:--|:--|
| apiVersion / kind | `catalog.cattle.io/v1` / `Operation` |
| Steve 类型 | `catalog.cattle.io.operations` |
| 作用域 | **命名空间级**（样本都在 `demo`） |
| dev 集群 | 0 条 |
| stage 集群 | 6 条（`demo` 命名空间，均为 `upgrade`） |

### 1.2 记录结构（节选）

```jsonc
{
  "id": "demo/helm-operation-5mk57",
  "metadata": { "name": "helm-operation-5mk57", "namespace": "demo",
                "creationTimestamp": "2026-12-11T07:01:24Z" },
  "status": {
    "action": "upgrade",
    "releaseName": "demo-zookeeper",
    "namespace": "demo",
    "command": ["helm", "upgrade", "--values=/home/shell/helm/values-…yaml", "…"],
    "conditions": [
      { "type": "Reconciling", "status": "False", "error": false },
      { "type": "Stalled", "status": "True", "error": true,
        "reason": "Stalled", "message": "exit code: 123" }
    ],
    "podName": "helm-operation-5mk57",
    "podNamespace": "cattle-system",
    "podCreated": true,
    "observedGeneration": 1,
    "token": "m8b5m4nlsjs6tjj6bmw5gh8hjwbgtwg9…"   // 敏感
  },
  "links": { "logs": "…/v1/catalog.cattle.io.operations/demo/helm-operation-5mk57/logs" }
}
```

### 1.3 日志可用，且不需要 Pod 权限

- 直接取 `pods/cattle-system/helm-operation-5mk57` → **403**；
- 但 operation 的 `links.logs` → **200 `text/plain`**，628 B：

```
helm upgrade … demo-zookeeper …
Error: UPGRADE FAILED: unable to build kubernetes objects from current release manifest:
resource mapping not found for name: "demo-zookeeper-zkman" namespace: "" from "":
no matches for kind "HorizontalPodAutoscaler" in version "autoscaling/v2beta2"
ensuring CRDs are installed first
```

这是 Helm 升级失败的直接原因，比“看 Pod 日志”更准确，也不需要 `cattle-system` 的 Pod 读权限。

### 1.4 失败样本

6 条记录中 1 条失败：

```
demo-zookeeper  Stalled=True error=True  "exit code: 123"
日志：no matches for kind "HorizontalPodAutoscaler" in version "autoscaling/v2beta2"
```

其余 5 条 `Stalled=False`，成功。

---

## 2. 建议的工具

### 2.1 `rancher_list_operations`

| 参数 | 类型 | 默认 | 说明 |
|:--|:--|:--|:--|
| `environment` / `cluster` | string | — | 必填/默认 |
| `namespace` | string | — | 命名空间；`demo` 这类 Helm 操作都在业务命名空间 |
| `action` | enum | `any` | `install` / `upgrade` / `uninstall` / `any` |
| `releaseContains` | string | — | release 名包含 |
| `onlyFailed` | boolean | `false` | 只看 `conditions[].error=true` 或 `Stalled=True` |
| `sinceMinutes` | int | `1440` | 时间窗口 |
| `limit` / `offset` | int | `100 / 0` | 分页 |

**返回** `items[]`：

```jsonc
{
  "namespace": "demo", "name": "helm-operation-5mk57",
  "action": "upgrade", "releaseName": "demo-zookeeper",
  "createdAt": "2026-12-11T07:01:24Z",
  "stalled": true, "error": true, "message": "exit code: 123",
  "podName": "helm-operation-5mk57", "podNamespace": "cattle-system",
  "chart": "demo-zookeeper", "version": "3.8.8-20261116T112157"
}
```

### 2.2 `rancher_get_operation`

| 参数 | 类型 | 默认 | 说明 |
|:--|:--|:--|:--|
| `environment` / `cluster` / `namespace` / `name` | — | 必填 | 目标 |
| `includeLogs` | boolean | `true` | 通过 `links.logs` 取 Helm 输出 |
| `maxLogBytes` | int | `65536` | 日志上限 |

**返回**：`status` 全量（`token` 脱敏为 `***`）、`conditions[]`、`command[]`（`--set` 值脱敏）、`logs`（text，截断标记）。

**错误**：`RESOURCE_NOT_FOUND`、`FORBIDDEN`；日志失败只降级为 `meta.warnings`，不整体失败。

---

## 3. 安全

| 字段 | 处理 |
|:--|:--|
| `status.token` | **永远 `***`**（这是 Rancher 内部令牌） |
| `command[]` 中的 `--set key=value` | 值替换为 `***`（可能含凭据） |
| `--values=...yaml` | 保留路径（通常不含 secret 值） |
| operation 日志 | 原样返回，但 `maxLogBytes` 截断；视为不可信内容 |
| Pod 日志 | 不依赖；`links.logs` 优先，Pod 403 不影响 |

---

## 4. 影响

- 工具数：20 → **22**（只读 18 → 20；写仍 2）；
- 新增 toolset `operations`（或归入 `diagnose`）；
- `--print-tools` read-only 输出 20；
- 测试：stage 6 条 + 失败样本 + token 脱敏 + 日志 403 降级；
- 工作量：约 0.5 人日；
- 建议 M1 先做 `list_operations`，M3 补 `get_operation`（日志）。

---

## 5. 待确认

1. 是否新增这两个工具（而不是只加 `operation` 别名让模型用通用资源）？
2. `get_operation` 的 `includeLogs` 是否默认 `true`？
3. `list_operations` 默认时间窗口 1440 分钟是否合适？
