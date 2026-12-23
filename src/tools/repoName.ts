// The name of the repository a folder lies in, read from its `.git` files. Read only; no git is run and
// nothing is sent. Only the name is kept: an address may carry a user and a password.
import { open, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { stripControl } from '../model/format';

/** As much of a `.git` file as is read; a config is a few hundred bytes. */
const MAX_BYTES = 64 * 1024;
const MAX_NAME = 100;

/** The start of `file`, or undefined when it cannot be read. */
async function readStart(file: string): Promise<string | undefined> {
  try {
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(MAX_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, MAX_BYTES, 0);
      return buffer.toString('utf8', 0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}

/** The git folder of the checkout `folder` lies in: `.git` itself, or what a worktree's `.git` file names. */
async function gitDirOf(folder: string): Promise<string | undefined> {
  for (let dir = folder; ;) {
    const dot = join(dir, '.git');
    const info = await stat(dot).catch(() => undefined);
    if (info?.isDirectory()) return dot;
    if (info?.isFile()) {
      const named = /^gitdir:\s*(.+)$/m.exec((await readStart(dot)) ?? '')?.[1]?.trim();
      return named === undefined ? undefined : resolve(dir, named);
    }
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/** The address of the `origin` remote in a git config. */
function originOf(config: string): string | undefined {
  let inOrigin = false;
  for (const line of config.split('\n')) {
    const section = /^\s*\[([^\]]*)\]/.exec(line)?.[1];
    if (section !== undefined) inOrigin = /^remote\s+"origin"$/.test(section.trim());
    else if (inOrigin) {
      const url = /^\s*url\s*=\s*(.*?)\s*$/.exec(line)?.[1];
      if (url !== undefined) return url.replace(/^"(.*)"$/, '$1');
    }
  }
  return undefined;
}

/** The last part of an address, without `.git`; never anything of its host, user or password. */
function lastPart(url: string): string | undefined {
  // What names the server goes first: `scheme://user:pass@host`, or `user@host:` as ssh writes it (not a drive letter).
  const path = url.includes('://') ? url.replace(/^[^:]+:\/\/[^/]*/, '') : url.replace(/^[^/\\:]{2,}:/, '');
  const part = path.split(/[\\/]/).filter((s) => s !== '').pop()?.replace(/\.git$/i, '');
  return part === undefined || part.includes('@') ? undefined : part;
}

/**
 * The name of the repository `folder` lies in: the last part of its `origin` address, else the name of the
 * main checkout's folder. Undefined outside a repository. Never rejects.
 */
export async function readRepoName(folder: string): Promise<string | undefined> {
  try {
    const gitDir = await gitDirOf(folder);
    if (gitDir === undefined) return undefined;
    // A linked worktree keeps its config with the main checkout.
    const common = (await readStart(join(gitDir, 'commondir')))?.trim();
    const shared = common === undefined || common === '' ? gitDir : resolve(gitDir, common);
    const url = originOf((await readStart(join(shared, 'config'))) ?? '');
    const main = basename(shared) === '.git' ? basename(dirname(shared)) : basename(shared).replace(/\.git$/i, '');
    const name = stripControl((url === undefined ? undefined : lastPart(url)) ?? main).trim().slice(0, MAX_NAME);
    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
}

/** The names asked for so far, each folder read once; `onRead` says one has arrived. */
export class RepoNames {
  private readonly names = new Map<string, string | undefined>();

  constructor(private readonly onRead: () => void) {}

  /** The name when it is known; asking for an unknown folder starts its read. */
  get(folder: string): string | undefined {
    if (!this.names.has(folder)) {
      this.names.set(folder, undefined);
      void readRepoName(folder).then((name) => {
        if (name === undefined) return;
        this.names.set(folder, name);
        this.onRead();
      });
    }
    return this.names.get(folder);
  }
}
