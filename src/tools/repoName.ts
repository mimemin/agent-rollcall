// The name of the repository a folder lies in, read from its `.git` files. Read only; no git is run and
// nothing is sent, so a folder on another machine is not read. Only the name is kept: an address may
// carry a user, a password or a token.
import { open, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { stripControl } from '../model/format';

/** As much of a `.git` file as is read; a config is a few hundred bytes. */
const MAX_BYTES = 64 * 1024;
const MAX_NAME = 100;

/** A UNC path: reading it would reach over the network, and an unreachable one holds a file thread for long. */
const onNetwork = (path: string): boolean => /^[\\/]{2}/.test(path);

/** The start of `file`, or undefined when it cannot be read. */
async function readStart(file: string): Promise<string | undefined> {
  if (onNetwork(file)) return undefined;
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
  for (let dir = folder; !onNetwork(dir);) {
    const dot = join(dir, '.git');
    let info;
    try {
      info = await stat(dot);
    } catch (error) {
      // Only "not there" is a reason to look higher up; a drive that does not answer would not answer there either.
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return undefined;
    }
    if (info?.isDirectory()) return dot;
    if (info?.isFile()) {
      const named = /^gitdir:\s*(.+)$/m.exec((await readStart(dot)) ?? '')?.[1]?.trim();
      return named === undefined || onNetwork(named) ? undefined : resolve(dir, named);
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** A config value as git reads it: `#` and `;` start a comment outside quotes; `\\` and `\"` are escapes. */
function valueOf(raw: string): string {
  let value = '';
  let quoted = false;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charAt(i);
    const next = raw.charAt(i + 1);
    if (c === '\\' && (next === '\\' || next === '"')) {
      value += next;
      i++;
    } else if (c === '"') quoted = !quoted;
    else if (!quoted && (c === '#' || c === ';')) break;
    else value += c;
  }
  return value.trim();
}

/** The address of the `origin` remote in a git config. */
function originOf(config: string): string | undefined {
  let inOrigin = false;
  for (const line of config.split('\n')) {
    let rest = line.replace(/\r$/, '');
    const section = /^\s*\[\s*([^\s\]"]+)(?:\s+"((?:\\.|[^"\\])*)")?\s*\]/.exec(rest);
    if (section !== null) {
      inOrigin = section[1]?.toLowerCase() === 'remote' && section[2] === 'origin';
      rest = rest.slice(section[0].length);
    }
    const url = inOrigin ? /^\s*url\s*=(.*)$/i.exec(rest)?.[1] : undefined;
    if (url !== undefined) return valueOf(url);
  }
  return undefined;
}

/** The last part of an address, without `.git`; never anything of its host, user, password or query. */
function lastPart(url: string): string | undefined {
  const remote = url.includes('://');
  // What names the server goes first: `scheme://user:pass@host`, or `user@host:` as ssh writes it (not a drive letter).
  const path = remote ? url.replace(/^[^:]+:\/\/[^/]*/, '').replace(/[?#].*$/, '') : url.replace(/^[^/\\:]{2,}:/, '');
  const parts = path.split(/[\\/]/).filter((s) => s !== '');
  if (parts[parts.length - 1]?.toLowerCase() === '.git') parts.pop();
  let part: string | undefined = parts[parts.length - 1];
  if (part !== undefined && remote) {
    try {
      part = decodeURIComponent(part).split(/[\\/]/).filter((s) => s !== '').pop();
    } catch {
      // Not a valid escape: the part as written.
    }
  }
  part = part?.replace(/\.git$/i, '');
  return part === undefined || part.includes('@') ? undefined : part;
}

/** The name of the folder a shared git folder belongs to: a checkout's `.git`, a `.bare`, or a bare `name.git`. */
function folderName(shared: string): string {
  const name = basename(shared).replace(/\.git$/i, '');
  return name === '' || name.startsWith('.') ? basename(dirname(shared)) : name;
}

/**
 * The name of the repository `folder` lies in: the last part of its `origin` address, else the name of the
 * main checkout's folder. Undefined outside a repository, or when its config cannot be read. Never rejects.
 */
export async function readRepoName(folder: string): Promise<string | undefined> {
  try {
    const gitDir = await gitDirOf(folder);
    if (gitDir === undefined) return undefined;
    // A linked worktree keeps its config with the main checkout.
    const common = (await readStart(join(gitDir, 'commondir')))?.trim();
    if (common !== undefined && onNetwork(common)) return undefined;
    const shared = common === undefined || common === '' ? gitDir : resolve(gitDir, common);
    const config = await readStart(join(shared, 'config'));
    if (config === undefined) return undefined;
    const url = originOf(config);
    const found = (url === undefined ? undefined : lastPart(url)) || folderName(shared);
    const name = stripControl(found).trim().slice(0, MAX_NAME);
    return name === '' ? undefined : name;
  } catch {
    return undefined;
  }
}

/**
 * The names asked for so far, each folder read once and one at a time, so a slow drive holds at most one file
 * thread; `onRead` says a name has arrived.
 */
export class RepoNames {
  /** Undefined while a folder is read, null when it gave no name. */
  private readonly names = new Map<string, string | null | undefined>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly onRead: () => void, private readonly read = readRepoName) {}

  /** The name when it is known; asking for an unknown folder queues its read. */
  get(folder: string): string | undefined {
    if (!this.names.has(folder)) {
      this.names.set(folder, undefined);
      this.queue = this.queue.then(() => this.read(folder)).then((name) => {
        this.names.set(folder, name ?? null);
        if (name !== undefined) this.onRead();
      }).catch(() => undefined);
    }
    return this.names.get(folder) ?? undefined;
  }

  /** Forgets the folders that gave no name, so they are read again when next asked for. */
  retry(): void {
    for (const [folder, name] of this.names) if (name === null) this.names.delete(folder);
  }
}
