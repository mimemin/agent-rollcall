// Repository names from invented `.git` folders and files; no git is run.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readRepoName, RepoNames } from '../../src/tools/repoName';

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'rollcall-repo-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

/** A checkout at `name` whose config names `url` as origin (none when left out). */
async function checkout(name: string, url?: string): Promise<string> {
  const folder = join(root, name);
  await mkdir(join(folder, '.git'), { recursive: true });
  const origin = url === undefined ? '' : `[remote "origin"]\n\turl = ${url}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`;
  await writeFile(join(folder, '.git', 'config'), `[core]\n\tbare = false\n[remote "upstream"]\n\turl = https://example.com/o/not-this.git\n${origin}`);
  return folder;
}

describe('the name of a folder\'s repository', () => {
  it('is the last part of the origin address, without .git', async () => {
    expect(await readRepoName(await checkout('a', 'https://example.com/team/webshop.git'))).toBe('webshop');
    expect(await readRepoName(await checkout('b', 'git@example.com:team/payments'))).toBe('payments');
    expect(await readRepoName(await checkout('c', 'git@example.com:solo.git'))).toBe('solo');
    expect(await readRepoName(await checkout('d', 'C:\\repos\\docs-site.git\\'))).toBe('docs-site');
  });

  it('never carries the user or password of the address', async () => {
    const name = await readRepoName(await checkout('a', 'https://someone:s3cret@example.com/team/webshop.git'));
    expect(name).toBe('webshop');
    const bare = await readRepoName(await checkout('b', 'https://someone:s3cret@example.com'));
    expect(bare ?? '').not.toContain('s3cret');
  });

  it('is the checkout folder\'s name when there is no origin', async () => {
    expect(await readRepoName(await checkout('webshop'))).toBe('webshop');
  });

  it('is found from a folder below the checkout', async () => {
    const folder = await checkout('a', 'https://example.com/team/webshop.git');
    await mkdir(join(folder, 'api', 'src'), { recursive: true });
    expect(await readRepoName(join(folder, 'api', 'src'))).toBe('webshop');
  });

  it('is read through a linked worktree\'s .git file', async () => {
    const main = await checkout('webshop', 'https://example.com/team/shop.git');
    const gitDir = join(main, '.git', 'worktrees', 'fix');
    await mkdir(gitDir, { recursive: true });
    await writeFile(join(gitDir, 'commondir'), '../..\n');
    const tree = join(root, 'webshop-fix');
    await mkdir(tree);
    await writeFile(join(tree, '.git'), `gitdir: ${gitDir}\n`);
    expect(await readRepoName(tree)).toBe('shop');
  });

  it('is the main checkout\'s name for a worktree without an origin', async () => {
    const main = await checkout('webshop');
    const gitDir = join(main, '.git', 'worktrees', 'fix');
    await mkdir(gitDir, { recursive: true });
    await writeFile(join(gitDir, 'commondir'), '../..\n');
    const tree = join(root, 'webshop-fix');
    await mkdir(tree);
    await writeFile(join(tree, '.git'), `gitdir: ${gitDir}\n`);
    expect(await readRepoName(tree)).toBe('webshop');
  });

  it('is unknown where there is no repository, or no such folder', async () => {
    await mkdir(join(root, 'plain'));
    // The temporary folder itself lies in no repository.
    expect(await readRepoName(join(root, 'plain'))).toBeUndefined();
    expect(await readRepoName(join(root, 'gone'))).toBeUndefined();
  });
});

describe('the remembered names', () => {
  it('are read once per folder, and say when one arrives', async () => {
    const folder = await checkout('a', 'https://example.com/team/webshop.git');
    const onRead = vi.fn();
    const names = new RepoNames(onRead);

    expect(names.get(folder)).toBeUndefined();
    await vi.waitFor(() => expect(names.get(folder)).toBe('webshop'));
    expect(names.get(folder)).toBe('webshop');
    expect(onRead).toHaveBeenCalledTimes(1);
  });
});
