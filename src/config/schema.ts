import { z } from 'zod';

export const TRANSPORTS = ['stdio', 'http'] as const;
export type Transport = (typeof TRANSPORTS)[number];

export const MODES = ['read-only', 'standard'] as const;
export type Mode = (typeof MODES)[number];

export const TOOLSETS = ['discovery', 'inventory', 'workloads', 'pods', 'diagnose', 'generic'] as const;
export type Toolset = (typeof TOOLSETS)[number];

export const LOG_LEVELS = ['trace', 'debug', 'info', 'warn', 'error'] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

export const LOG_FORMATS = ['json', 'pretty'] as const;
export type LogFormat = (typeof LOG_FORMATS)[number];

export const RESERVED_ENV_NAMES = new Set([
  'default',
  'http',
  'server',
  'config',
  'log',
  'tools',
  'limits',
  'tls',
  'cache',
  'env',
  'timeout',
  'concurrency',
  'proxy',
]);

export const tlsSchema = z.object({
  verify: z.boolean().default(true),
  caFile: z.string().min(1).optional(),
});

export const endpointFileSchema = z
  .object({
    label: z.string().optional(),
    aliases: z.array(z.string()).default([]),
    baseUrl: z.string().min(1),
    defaultCluster: z.string().min(1).optional(),
    token: z.string().min(1).optional(),
    tokenEnv: z.string().min(1).optional(),
    tokenFile: z.string().min(1).optional(),
    tls: tlsSchema.default({ verify: true }),
    timeoutMs: z.number().int().positive().optional(),
    concurrency: z.number().int().positive().optional(),
  })
  .strict();

export const configFileSchema = z
  .object({
    transport: z.enum(TRANSPORTS).optional(),
    mode: z.enum(MODES).optional(),
    toolsets: z.array(z.enum(TOOLSETS)).optional(),
    defaultEndpoint: z.string().min(1).optional(),
    defaultCluster: z.string().min(1).optional(),
    endpoints: z.record(z.string().min(1), endpointFileSchema).default({}),
    http: z
      .object({
        host: z.string().optional(),
        port: z.number().int().positive().max(65535).optional(),
        path: z.string().optional(),
        authToken: z.string().optional(),
        authTokenEnv: z.string().optional(),
        allowedHosts: z.array(z.string()).optional(),
        corsOrigins: z.array(z.string()).optional(),
        allowInsecureHttp: z.boolean().optional(),
        trustProxy: z.boolean().optional(),
      })
      .optional(),
    limits: z
      .object({
        maxResponseBytes: z.number().int().positive().optional(),
        maxListItems: z.number().int().positive().optional(),
        logBytes: z.number().int().positive().optional(),
      })
      .optional(),
    cache: z
      .object({
        ttlMs: z.number().int().min(0).optional(),
        maxEntries: z.number().int().positive().optional(),
      })
      .optional(),
    log: z
      .object({
        level: z.enum(LOG_LEVELS).optional(),
        format: z.enum(LOG_FORMATS).optional(),
      })
      .optional(),
  })
  .strict();

export type ConfigFile = z.infer<typeof configFileSchema>;

export interface TlsConfig {
  verify: boolean;
  caFile?: string;
}

export interface EndpointConfig {
  name: string;
  label?: string;
  aliases: string[];
  baseUrl: string;
  apiPrefix?: string;
  defaultCluster?: string;
  token: string;
  tls: TlsConfig;
  timeoutMs: number;
  concurrency: number;
  source: 'env' | 'file' | 'merged';
}

export interface HttpConfig {
  host: string;
  port: number;
  path: string;
  authToken?: string;
  authTokenEnv?: string;
  allowedHosts: string[];
  corsOrigins: string[];
  allowInsecureHttp: boolean;
  trustProxy: boolean;
}

export interface LimitsConfig {
  maxResponseBytes: number;
  maxListItems: number;
  logBytes: number;
}

export interface CacheConfig {
  ttlMs: number;
  maxEntries: number;
}

export interface LogConfig {
  level: LogLevel;
  format: LogFormat;
}

export interface AppConfig {
  transport: Transport;
  mode: Mode;
  toolsets: Toolset[];
  endpoints: EndpointConfig[];
  defaultEndpoint: string;
  defaultCluster?: string;
  http: HttpConfig;
  limits: LimitsConfig;
  cache: CacheConfig;
  log: LogConfig;
}

export const DEFAULT_TOOLSETS: Toolset[] = [...TOOLSETS];
