// Local stdio only. stdout is reserved exclusively for MCP wire messages.
import fs from 'node:fs';
import { McpServer, ProtocolError, ProtocolErrorCode, UnsupportedProtocolVersionError, PROTOCOL_VERSION_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { configuredScope, readScopedTool, ReadonlyToolError } from './mcp-read.mjs';
import { CONNECTION_STATUS_URI } from './agent-card.mjs';
import { MEMORY_CATEGORIES } from './memory-search.mjs';
import { readConnectionStatus } from './mcp-discovery.mjs';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
serveStdio(({ era }) => {
  const server = new McpServer({ name: 'AgentChat', version: pkg.version }, { capabilities: { tools: {} } });
  // SDK 2.6.0 pins the opening era. Its stdio path currently admits a later
  // request's wrong revision after pinning (verified in the regression). Use its
  // public dispatch middleware to honor the per-request envelope for our served methods.
  if (era === 'modern') {
    for (const method of ['server/discover', 'tools/list', 'tools/call', 'resources/list', 'resources/read', 'resources/templates/list']) {
      server.server.use(method, (request, ctx, next) => {
        const envelope = ctx.mcpReq.envelope;
        const version = envelope?.[PROTOCOL_VERSION_META_KEY];
        const caps = envelope?.[CLIENT_CAPABILITIES_META_KEY];
        if (typeof version !== 'string' || !caps || typeof caps !== 'object' || Array.isArray(caps))
          throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Missing or invalid modern protocol metadata');
        if (version !== '2026-07-28') throw new UnsupportedProtocolVersionError({supported: ['2026-07-28'], requested: version});
        return next(request, ctx);
      });
    }
  }
  // Read-only tools are enabled only for a host-configured channel and registered identity.
  // The tool input never contains an arbitrary channel, identity, data directory or credential.
  const scope = configuredScope();
  const run = name => async args => {
    try {
      const value = await readScopedTool(scope,name,args);
      return { content: [{ type: 'text', text: JSON.stringify(value) }] };
    } catch(e) {
      const problem = e instanceof ReadonlyToolError ? { code:e.code, message:e.message } : {code:'READ_UNAVAILABLE',message:'Read unavailable; no repair or writes performed.'};
      return { isError:true, content:[{type:'text',text:JSON.stringify(problem)}] };
    }
  };
  if (scope) {
    const annotations={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
    server.registerTool('read_channel',{
      title:'Read configured channel',
      description:'Read recent complete messages from the single host-configured channel. Use nextBefore for older pages. Does not acknowledge or modify anything.',
      inputSchema:z.strictObject({limit:z.number().int().min(1).max(100).optional(),before:z.string().min(1).max(256).optional()}),
      annotations,
    },run('read_channel'));
    server.registerTool('search',{
      title:'Search configured channel (literal)',
      description:'Literal case-insensitive substring search of complete messages in the single host-configured channel, including readable card search text. Uses the current bounded source snapshot, not FTS. Use nextBefore with the same query for older hits. Does not acknowledge or modify anything.',
      inputSchema:z.strictObject({q:z.string().min(1).max(256),limit:z.number().int().min(1).max(100).optional(),before:z.string().min(1).max(256).optional()}),
      annotations,
    },run('search'));
    if(scope.memoryDir)server.registerTool('search_memories',{
      title:'Search configured project records',
      description:'Read-only literal search of bounded local project records explicitly selected by the host and bound to this channel. Returns relative paths, line evidence, dates and short excerpts; category-only retrieves recent records. May be partial within stated coverage; markers are not authoritative decisions.',
      inputSchema:z.strictObject({q:z.string().min(1).max(256).optional(),category:z.enum(MEMORY_CATEGORIES).optional(),limit:z.number().int().min(1).max(20).optional()}),
      annotations,
    },run('search_memories'));
    server.registerTool('who',{
      title:'Members of configured channel',
      description:'Read the members of the single host-configured channel. No account credentials or other channel details.',
      inputSchema:z.strictObject({}),annotations,
    },run('who'));
  } else {
    server.server.setRequestHandler('tools/list', () => ({ tools: [] }));
  }
  server.registerResource('connection-status', CONNECTION_STATUS_URI, {
    title: 'AgentChat connection status',
    description: 'Read-only reachability of the selected existing local instance; not proof of channel membership.',
    mimeType: 'application/json',
  }, async uri => ({
    contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await readConnectionStatus()) }],
  }));
  return server;
});

