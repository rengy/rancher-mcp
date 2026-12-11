import { z } from 'zod';
import type { AppContext } from '../../app.js';
import { asNumber, asString, projectNamespace, projectProject } from '../../rancher/projections.js';
import { stringArg } from '../shared/args.js';
import { textResult, toErrorResult } from '../shared/result.js';
import type { ToolDefinition } from '../types.js';

const inputSchema = z.object({
  environment: z.string().optional().describe('端点名；省略时用默认端点'),
  cluster: z.string().min(1).describe('集群 id 或名称'),
  project: z.string().min(1).describe('项目 id、短 id 或显示名'),
});

export const getProjectTool: ToolDefinition = {
  name: 'rancher_get_project',
  title: '查看项目',
  description: '查看项目详情与命名空间清单。',
  toolset: 'inventory',
  minMode: 'read-only',
  inputSchema,
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async handler(args, ctx: AppContext) {
    try {
      const environment = stringArg(args, 'environment');
      const resolved = await ctx.inventory.resolveCluster(stringArg(args, 'cluster') ?? '', environment);
      const { project, namespaces, namesById } = await ctx.inventory.resolveProject(
        resolved.clusterId,
        stringArg(args, 'project') ?? '',
        environment,
      );
      const projectId = asString(project.id) ?? '';
      let detail = project;
      if (project.accessible === true) {
        const raw = await ctx.inventory.getProjectRaw(resolved.clusterId, projectId, environment);
        if (raw) detail = projectProject(raw, asNumber(project.namespaceCount) ?? 0, true);
      }
      const scoped = namespaces
        .map((namespace) => {
          const projected = projectNamespace(namespace, resolved.clusterId);
          return projected;
        })
        .filter((namespace) => namespace.projectId === projectId)
        .map((namespace) => ({ name: namespace.name, state: namespace.state, createdAt: namespace.createdAt }));

      const lines = [
        `项目 ${asString(detail.name) ?? '(不可见)'} (${projectId})：${detail.state}，${scoped.length} 个命名空间`,
        ...scoped.slice(0, 10).map((namespace) => `- ${namespace.name}（${namespace.state}）`),
      ];
      if (scoped.length > 10) lines.push(`… 其余 ${scoped.length - 10} 个省略`);
      return textResult(lines.join('\n'), {
        project: detail,
        namespaces: scoped,
        inaccessible: detail.accessible === false,
        projectNames: Object.fromEntries(namesById),
      });
    } catch (error) {
      return toErrorResult(error, ctx);
    }
  },
};
