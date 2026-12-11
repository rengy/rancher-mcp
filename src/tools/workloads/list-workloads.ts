import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asRecord, asString } from '../../rancher/projections.js';
import { WORKLOAD_KINDS, type WorkloadKind } from '../../rancher/runtime.js';
import { stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  kind: z.enum(WORKLOAD_KINDS).default('deployment'),
  namespace: z.string().optional().describe('命名空间'),
  project: z.string().optional().describe('项目 id 或显示名；与 namespace 互斥'),
  allNamespaces: z.boolean().default(false).describe('扫描全部命名空间（可能较慢）'),
  nameContains: z.string().optional().describe('名称包含'),
  labelSelector: z.string().optional().describe('标签选择器，如 app=api,tier=web'),
  ...pageShape,
});

export const listWorkloadsTool: ToolDefinition = {
  name: 'rancher_list_workloads',
  title: '列出工作负载',
  description: '列出工作负载及就绪状态（Deployment/StatefulSet 等）。',
  toolset: 'workloads',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const kind = (typeof args.kind === 'string' ? args.kind : 'deployment') as WorkloadKind;
      let items = await ctx.workloads.listWorkloads(
        resolved.clusterId,
        kind,
        {
          namespace: stringArg(args, 'namespace'),
          project: stringArg(args, 'project'),
          allNamespaces: args.allNamespaces === true,
        },
        environment,
      );
      const nameContains = (stringArg(args, 'nameContains') ?? '').toLowerCase();
      if (nameContains) {
        items = items.filter((item) => (asString(item.name) ?? '').toLowerCase().includes(nameContains));
      }
      if (stringArg(args, 'labelSelector')) {
        const selector = parseSelector(stringArg(args, 'labelSelector') ?? '');
        items = items.filter((item) => {
          const labels = asRecord(item.labels);
          return selector.every(([key, value]) => (value === undefined ? key in labels : labels[key] === value));
        });
      }
      const page = paginate(items, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const broken = page.items.filter(
        (item) => (asNumber(item.desired) ?? 0) > 0 && (asNumber(item.ready) ?? 0) === 0,
      );
      const lines = [
        `${kind} 共 ${page.total} 个${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}${
          broken.length > 0 ? `；其中 ${broken.length} 个 0 Ready` : ''
        }`,
      ];
      for (const item of page.items) {
        lines.push(
          `- ${asString(item.namespace) ?? '?'}/${asString(item.name) ?? '?'} ready ${asNumber(item.ready) ?? 0}/${asNumber(item.desired) ?? 0} · updated ${asNumber(item.updated) ?? 0} · unavailable ${asNumber(item.unavailable) ?? 0}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, kind, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};

function parseSelector(selector: string): Array<[string, string | undefined]> {
  return selector
    .split(',')
    .map((pair) => pair.trim())
    .filter(Boolean)
    .map((pair) => {
      const index = pair.indexOf('=');
      return index === -1 ? [pair, undefined] : [pair.slice(0, index), pair.slice(index + 1)];
    });
}
