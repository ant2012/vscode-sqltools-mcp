import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import {
  SHIM_PROTOCOL_VERSION,
  instanceFile,
  instancesDir,
  socketPathFor,
  type InstanceInfo,
} from '@vscode-sqltools-mcp/mcp';

/** Whether a process with this ID is still running. */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The instance file of this VS Code window: where the pipe script finds the window's
 * folders and socket. The folder is created readable only by the user.
 */
export class Instance {
  readonly id = crypto.randomBytes(6).toString('hex');
  readonly socketPath: string;
  private readonly file: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    fs.mkdirSync(instancesDir(env), { recursive: true, mode: 0o700 });
    fs.chmodSync(instancesDir(env), 0o700);
    removeStaleInstances(env);
    this.socketPath = socketPathFor(this.id, env);
    this.file = instanceFile(this.id, env);
  }

  /** Writes (or rewrites, when folders change) the instance file. */
  write(folders: string[]): void {
    const info: InstanceInfo = {
      protocolVersion: SHIM_PROTOCOL_VERSION,
      folders,
      socketPath: this.socketPath,
      pid: process.pid,
    };
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(info, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  dispose(): void {
    fs.rmSync(this.file, { force: true });
    if (process.platform !== 'win32') fs.rmSync(this.socketPath, { force: true });
  }
}

/** Deletes instance files (and sockets) left behind by windows that crashed. */
export function removeStaleInstances(env: NodeJS.ProcessEnv = process.env): void {
  const dir = instancesDir(env);
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    const file = `${dir}/${name}`;
    try {
      const info = JSON.parse(fs.readFileSync(file, 'utf8')) as InstanceInfo;
      if (isAlive(info.pid)) continue;
      if (process.platform !== 'win32' && info.socketPath) fs.rmSync(info.socketPath, { force: true });
    } catch {
      // Unreadable or half-written: drop it.
    }
    fs.rmSync(file, { force: true });
  }
}
