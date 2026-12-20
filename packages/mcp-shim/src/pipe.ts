import * as net from 'node:net';
import type { Readable, Writable } from 'node:stream';
import { serveError } from './fallback';
import { resolveTarget } from './index';

export interface RunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  input: Readable;
  output: Writable;
  version: string;
}

function connect(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolve(socket);
    });
    socket.once('error', reject);
  });
}

/**
 * Finds the VS Code window for `cwd` and copies MCP messages between the agent (input/output)
 * and that window's socket until either side closes. If there is no window to talk to, serves
 * a stand-in MCP server whose tools explain why.
 */
export async function run({ cwd, env, input, output, version }: RunOptions): Promise<void> {
  const target = resolveTarget(cwd, env);
  if ('error' in target) {
    return serveError(target.error, version, input, output);
  }
  let socket: net.Socket;
  try {
    socket = await connect(target.socketPath);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return serveError(
      `Could not reach VS Code at ${target.socketPath} (${reason}). If VS Code was restarted, restart this MCP server in the agent.`,
      version,
      input,
      output,
    );
  }
  await new Promise<void>((resolve) => {
    input.pipe(socket);
    socket.pipe(output, { end: false });
    socket.once('close', () => {
      input.unpipe(socket);
      resolve();
    });
    socket.on('error', () => undefined);
  });
}
