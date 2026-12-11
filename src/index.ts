#!/usr/bin/env node
import { main } from './main.js';

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`rancher-mcp: ${message}\n`);
    process.exitCode = 1;
  });
