import * as os from 'node:os';
import * as path from 'node:path';

/**
 * Version of the protocol between the extension and the stdio pipe script: the instance
 * file format and the socket. Bump it on any incompatible change; the script refuses to
 * connect to an extension with a different version.
 */
export const SHIM_PROTOCOL_VERSION = 1;

/** The MCP tools the server exposes (docs/design.md §5). */
export const TOOL_NAMES = ['list_connections', 'list_tables', 'describe_table', 'sample_rows', 'run_query'] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

/** What each running VS Code window writes so the script can find it. */
export interface InstanceInfo {
  protocolVersion: number;
  /** Absolute paths of the folders open in that window: one, or several in a multi-root workspace. */
  folders: string[];
  /** Unix socket path, or named pipe path on Windows, where the extension's MCP server listens. */
  socketPath: string;
  pid: number;
}

/**
 * Environment variables shared by the extension and the script.
 * - `SQLTOOLS_MCP_HOME` replaces `~/.vscode-sqltools-mcp` (tests use a temporary folder).
 * - `SQLTOOLS_MCP_SOCKET` makes the script connect to this socket and skip the window lookup
 *   (the extension sets it for Copilot, which runs in the same window).
 */
export const ENV_HOME = 'SQLTOOLS_MCP_HOME';
export const ENV_SOCKET = 'SQLTOOLS_MCP_SOCKET';

/** The folder that holds instance files and sockets. */
export function homeDir(env: NodeJS.ProcessEnv = process.env): string {
  return env[ENV_HOME] || path.join(os.homedir(), '.vscode-sqltools-mcp');
}

export function instancesDir(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(homeDir(env), 'instances');
}

export function instanceFile(id: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(instancesDir(env), `${id}.json`);
}

/** Where a window with this instance ID listens: a socket file, or a named pipe on Windows. */
export function socketPathFor(id: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  return platform === 'win32' ? `\\\\.\\pipe\\sqltools-mcp-${id}` : path.join(instancesDir(env), `${id}.sock`);
}
