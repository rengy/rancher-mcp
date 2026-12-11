import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asString } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { pageShape, paginate } from '../shared/pagination.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  project: z.string().optional().describe('只列该项目下的命名空间'),
  nameContains: z.string().optional().describe('命名空间名包含'),
  ...pageShape,
});

export const listNamespacesTool: ToolDefinition = {
  name: 'rancher_list_namespaces',
  title: '列出命名空间',
  description: '列出命名空间及所属项目、配额。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const { namespaces, namesById } = await ctx.inventory.buildProjects(resolved.clusterId, environment, true);
      let projectId: string | undefined;
      if (stringArg(args, 'project')) {
        const project = await ctx.inventory.resolveProject(
          resolved.clusterId,
          stringArg(args, 'project') ?? '',
          environment,
        );
        projectId = asString(project.project.id);
      }
      const nameContains = (stringArg(args, 'nameContains') ?? '').toLowerCase();
      const all = ctx.inventory
        .projectNamespaces(namespaces, resolved.clusterId, namesById)
        .filter(
          (namespace) =>
            (!projectId || namespace.projectId === projectId) &&
            (!nameContains || (asString(namespace.name) ?? '').toLowerCase().includes(nameContains)),
        );
      const page = paginate(all, asNumber(args.limit) ?? 100, asNumber(args.offset) ?? 0);
      const lines = [
        `集群 ${resolved.clusterId} 共 ${page.total} 个命名空间${page.total > page.items.length ? `，返回 ${page.items.length} 个` : ''}`,
      ];
      for (const namespace of page.items) {
        lines.push(
          `- ${asString(namespace.name) ?? '?'} · ${asString(namespace.projectName) ?? '(项目不可见)'} (${asString(namespace.projectId) ?? '无项目'}) · ${namespace.state}`,
        );
      }
      return textResult(lines.join('\n'), { cluster: resolved.clusterId, ...page });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
