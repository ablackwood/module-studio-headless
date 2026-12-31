import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { compactReply } from './agent-replies';

type Operation = {
  description: string;
  readOnly: boolean;
  schema: z.ZodObject;
  call: (args: Record<string, unknown>, signal: AbortSignal) => Promise<CallToolResult>;
};
const args = z.record(z.string(), z.unknown());
const callShape = { tool: z.string().min(1), args: args.optional(), full: z.boolean().optional() };
function json(data: unknown, isError = false): CallToolResult {
  return { isError, content: [{ type: 'text', text: JSON.stringify(data) }] };
}
function fail(code: string, error: string) {
  return json({ ok: false, code, error }, true);
}

export class AgentGateway {
  readonly operations = new Map<string, Operation>();

  private async run(input: z.infer<z.ZodObject<typeof callShape>>, signal: AbortSignal) {
    const op = this.operations.get(input.tool);
    if (!op) return fail('UNKNOWN_TOOL', input.tool);
    signal.throwIfAborted();
    const parsed = await op.schema.safeParseAsync(input.args ?? {});
    if (!parsed.success) return fail('INVALID_ARGUMENTS', parsed.error.message);
    const reply = await op.call(parsed.data, signal);
    return input.full ? reply : compactReply(input.tool, reply);
  }

  register(server: McpServer) {
    server.registerTool(
      'studio_discover',
      {
        description: 'Search operation names or request one exact tool for its input schema and description.',
        annotations: { readOnlyHint: true },
        inputSchema: z.strictObject({ query: z.string().optional(), tool: z.string().optional() }),
      },
      async ({ query, tool }) => {
        if (tool !== undefined) {
          const op = this.operations.get(tool);
          if (!op) return fail('UNKNOWN_TOOL', tool);
          return json({
            ok: true,
            tool,
            description: op.description,
            readOnly: op.readOnly,
            schema: z.toJSONSchema(op.schema, { io: 'input', unrepresentable: 'any' }),
          });
        }
        return json({
          ok: true,
          tools: [...this.operations]
            .filter(([name, op]) =>
              (name + ' ' + op.description).toLowerCase().includes(query?.toLowerCase() ?? ''),
            )
            .map(([name]) => name),
        });
      },
    );
    server.registerTool(
      'studio_call',
      {
        description:
          'Invoke a discovered tool with validated args. Replies are compact. Use full:true for all fields. Read studio_session_status before editing and supply expectedRevision.',
        annotations: { readOnlyHint: false, destructiveHint: true },
        inputSchema: z.strictObject(callShape),
      },
      (input, extra) => this.run(input, extra.signal),
    );
  }
}
