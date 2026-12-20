/**
 * Version of the protocol between the extension and the stdio pipe script.
 * Bump it on any incompatible change; the script refuses to talk to a different major version.
 */
export const SHIM_PROTOCOL_VERSION = 1;

/** The MCP tools the server exposes (docs/design.md §5). */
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
  /** Absolute paths of the folders open in that window: one, or several in a multi-root workspace. */
  folders: string[];
  /** Unix socket path, or named pipe path on Windows, where the extension's MCP server listens. */
  socketPath: string;
  pid: number;
}
