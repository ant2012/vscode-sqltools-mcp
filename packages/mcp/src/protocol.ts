/**
 * Version of the protocol between the extension and the stdio shim.
 * Bump it on any incompatible change; the shim refuses to talk to a different major version.
 */
export const SHIM_PROTOCOL_VERSION = 1;

/** The MCP tools the server exposes (design doc, section 5). */
export const TOOL_NAMES = [
  'list_connections',
  'list_tables',
  'describe_table',
  'sample_rows',
  'run_query',
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** What each running VS Code window writes so the shim can find it. */
export interface InstanceInfo {
  protocolVersion: number;
  /** Absolute path of the project folder open in that window. */
  projectPath: string;
  port: number;
  token: string;
  pid: number;
}
