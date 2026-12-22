import * as fs from 'node:fs';
import * as path from 'node:path';
import { ENV_SOCKET, SHIM_PROTOCOL_VERSION, instancesDir, type InstanceInfo } from '@vscode-sqltools-mcp/mcp';

/**
 * A folder path in the form used to compare folders: absolute, with symlinks resolved, and in
 * lower case on Windows, where VS Code writes the drive as `c:` and Node usually has `C:`.
 */
function comparable(folder: string, platform: NodeJS.Platform): string {
  const absolute = (platform === 'win32' ? path.win32 : path.posix).resolve(folder);
  let real = absolute;
  try {
    // Another platform's paths, in tests, don't exist here.
    if (platform === process.platform) real = fs.realpathSync.native(absolute);
  } catch {
    // Missing or unreadable: compare the path as written.
  }
  return platform === 'win32' ? real.toLowerCase() : real;
}

/**
 * Picks the VS Code window that has a folder containing `cwd`.
 * A window can have several folders (a multi-root workspace); any of them can match.
 * When matching folders are nested, the window with the deepest one wins.
 */
export function findInstance(cwd: string, instances: InstanceInfo[], platform = process.platform): InstanceInfo | undefined {
  const sep = platform === 'win32' ? path.win32.sep : path.posix.sep;
  const target = comparable(cwd, platform);
  let best: InstanceInfo | undefined;
  let bestDepth = -1;
  for (const instance of instances) {
    for (const folder of instance.folders) {
      const root = comparable(folder, platform);
      // A root folder ("/" or "C:\") already ends with the separator.
      const inside = target === root || target.startsWith(root.endsWith(sep) ? root : root + sep);
      if (inside && root.length > bestDepth) {
        best = instance;
        bestDepth = root.length;
      }
    }
  }
  return best;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** The instance files of running VS Code windows; unreadable files and dead windows are skipped. */
export function loadInstances(env: NodeJS.ProcessEnv = process.env, alive: (pid: number) => boolean = isAlive): InstanceInfo[] {
  const dir = instancesDir(env);
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const instances: InstanceInfo[] = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    try {
      const info = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as InstanceInfo;
      if (Array.isArray(info.folders) && typeof info.socketPath === 'string' && alive(info.pid)) instances.push(info);
    } catch {
      // Skip a file that is unreadable or being replaced.
    }
  }
  return instances;
}

export type Target = { socketPath: string } | { error: string };

/** Decides which socket to connect to, or why there is none. */
export function resolveTarget(cwd: string, env: NodeJS.ProcessEnv = process.env, instances = loadInstances(env)): Target {
  const direct = env[ENV_SOCKET];
  if (direct) return { socketPath: direct };
  const match = findInstance(cwd, instances);
  if (!match) {
    return {
      error:
        `No VS Code window with the MCP for SQLTools extension has this folder open (${path.resolve(cwd)}). ` +
        'Open the project in VS Code, then restart this MCP server in the agent (in Claude Code: /mcp).',
    };
  }
  if (match.protocolVersion !== SHIM_PROTOCOL_VERSION) {
    return {
      error:
        `The MCP for SQLTools extension in VS Code speaks protocol ${match.protocolVersion}, but this sqltools-mcp speaks ${SHIM_PROTOCOL_VERSION}. ` +
        'Update both: the extension in VS Code, and the agent config to use sqltools-mcp@latest.',
    };
  }
  return { socketPath: match.socketPath };
}
