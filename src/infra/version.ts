import { createRequire } from 'node:module';

export const SERVER_NAME = 'rancher-mcp';

function readVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require('../../package.json') as { version?: string };
    return pkg.version ?? '0.1.0';
  } catch {
    return '0.1.0';
  }
}

export const VERSION = readVersion();
