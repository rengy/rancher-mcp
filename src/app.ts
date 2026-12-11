import type { AppConfig, EndpointConfig } from './config/schema.js';
import type { Logger } from './infra/logger.js';
import { RancherClient } from './rancher/client.js';
import { RancherError } from './rancher/errors.js';
import { GenericService } from './services/generic.js';
import { InventoryService } from './services/inventory.js';
import { OperationsService } from './services/operations.js';
import { WorkloadService } from './services/workload.js';
import { WriteService } from './services/write.js';

export class EnvironmentResolver {
  private readonly clients = new Map<string, RancherClient>();

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
  ) {}

  list(): EndpointConfig[] {
    return this.config.endpoints;
  }

  resolve(name?: string): EndpointConfig {
    const wanted = name ?? this.config.defaultEndpoint;
    const found = this.config.endpoints.find(
      (endpoint) =>
        endpoint.name.toLowerCase() === wanted.toLowerCase() ||
        endpoint.aliases.some((alias) => alias.toLowerCase() === wanted.toLowerCase()),
    );
    if (!found) {
      throw new RancherError('ENV_NOT_FOUND', `未知端点：${wanted}`, {
        hint: `可选：${this.config.endpoints.map((endpoint) => endpoint.name).join(', ') || '(无)'}`,
      });
    }
    return found;
  }

  client(endpoint: EndpointConfig): RancherClient {
    const existing = this.clients.get(endpoint.name);
    if (existing) return existing;
    const client = new RancherClient(endpoint, this.logger.child({ component: 'rancher', endpoint: endpoint.name }));
    this.clients.set(endpoint.name, client);
    return client;
  }

  async close(): Promise<void> {
    await Promise.all([...this.clients.values()].map((client) => client.close()));
    this.clients.clear();
  }
}

export interface AppContext {
  readonly config: AppConfig;
  readonly logger: Logger;
  readonly environments: EnvironmentResolver;
  readonly inventory: InventoryService;
  readonly workloads: WorkloadService;
  readonly operations: OperationsService;
  readonly write: WriteService;
  readonly generic: GenericService;
  readonly startedAt: number;
}

export function createAppContext(config: AppConfig, logger: Logger): AppContext {
  const environments = new EnvironmentResolver(config, logger);
  const inventory = new InventoryService(environments, config, logger);
  return {
    config,
    logger,
    environments,
    inventory,
    workloads: new WorkloadService(environments, inventory),
    operations: new OperationsService(environments),
    write: new WriteService(environments),
    generic: new GenericService(environments),
    startedAt: Date.now(),
  };
}
