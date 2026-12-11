import type { McpServer } from '@modelcontextprotocol/server';
import type { AppContext } from '../app.js';
import type { AppConfig, Mode } from '../config/schema.js';
import { diagnoseWorkloadTool } from './diagnose/diagnose-workload.js';
import { getOperationTool } from './diagnose/get-operation.js';
import { listEventsTool } from './diagnose/list-events.js';
import { listOperationsTool } from './diagnose/list-operations.js';
import { listEnvironmentsTool } from './discovery/list-environments.js';
import { probeEnvironmentTool } from './discovery/probe-environment.js';
import { getResourceTool } from './generic/get-resource.js';
import { listResourcesTool } from './generic/list-resources.js';
import { getClusterTool } from './inventory/get-cluster.js';
import { getNamespaceTool } from './inventory/get-namespace.js';
import { getProjectTool } from './inventory/get-project.js';
import { listClustersTool } from './inventory/list-clusters.js';
import { listNamespacesTool } from './inventory/list-namespaces.js';
import { listNodesTool } from './inventory/list-nodes.js';
import { listProjectsTool } from './inventory/list-projects.js';
import { getPodTool } from './pods/get-pod.js';
import { getPodLogsTool } from './pods/get-pod-logs.js';
import { listPodsTool } from './pods/list-pods.js';
import { toErrorResult } from './shared/result.js';
import type { ToolDefinition, ToolManifestEntry } from './types.js';
import { getWorkloadTool } from './workloads/get-workload.js';
import { listWorkloadsTool } from './workloads/list-workloads.js';
import { restartWorkloadTool } from './workloads/restart-workload.js';
import { scaleWorkloadTool } from './workloads/scale-workload.js';

const ALL_TOOLS: ToolDefinition[] = [
  listEnvironmentsTool,
  probeEnvironmentTool,
  listClustersTool,
  getClusterTool,
  listProjectsTool,
  getProjectTool,
  listNamespacesTool,
  getNamespaceTool,
  listNodesTool,
  listWorkloadsTool,
  getWorkloadTool,
  listPodsTool,
  getPodTool,
  getPodLogsTool,
  listEventsTool,
  diagnoseWorkloadTool,
  listOperationsTool,
  getOperationTool,
  restartWorkloadTool,
  scaleWorkloadTool,
  listResourcesTool,
  getResourceTool,
];

const MODE_RANK: Record<Mode, number> = { 'read-only': 0, standard: 1 };

export function selectTools(config: AppConfig): ToolDefinition[] {
  const rank = MODE_RANK[config.mode];
  return ALL_TOOLS.filter((tool) => config.toolsets.includes(tool.toolset) && MODE_RANK[tool.minMode] <= rank);
}

export function toolManifest(config: AppConfig): ToolManifestEntry[] {
  return selectTools(config).map((tool) => ({
    name: tool.name,
    title: tool.title,
    toolset: tool.toolset,
    minMode: tool.minMode,
    annotations: tool.annotations,
    description: tool.description,
  }));
}

export function registerTools(server: McpServer, ctx: AppContext): void {
  for (const tool of selectTools(ctx.config)) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema as never,
        annotations: tool.annotations,
      },
      (async (args: Record<string, unknown>) => {
        try {
          return await tool.handler(args ?? {}, ctx);
        } catch (error) {
          return toErrorResult(error, ctx);
        }
      }) as never,
    );
  }
}
