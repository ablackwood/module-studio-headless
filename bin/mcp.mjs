#!/usr/bin/env node
import 'tsx/esm';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

// Only JSON-RPC frames may reach stdout, including during WASM initialization.
console.log = console.error;
const { createStudioMcpServer } = await import('../scripts/studio-mcp.ts');
await createStudioMcpServer(undefined, undefined, process.argv.includes('--agent') ? 'agent' : process.argv.includes('--compact') ? 'compact' : 'classic').connect(new StdioServerTransport());
