export {
  startMcpServer,
  startMcpHttpServer,
  createMcpRuntime,
  createMcpSdkServer,
  createVault,
  type McpHttpOptions,
  type McpHttpServer,
  type McpRuntime,
  type McpSdkServerOptions,
  type Vault,
} from './server.js';
export { MCP_TOOLS, type McpToolDef, type ToolEffect } from './tools.js';
export { handleToolCall, type HandlerContext } from './handlers.js';
export {
  selfCheck,
  type SelfCheckOptions,
  type SelfCheckResult,
} from './selfcheck.js';
