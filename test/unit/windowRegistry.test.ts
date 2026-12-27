import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { isFresh, REFRESH_MS, REQUEST_MS, STALE_MS, WindowRegistry, type WindowSelf } from '../../src/state/windowRegistry';

const SHOP: WindowSelf = { target: 'C:\\work\\webshop', folders: ['C:\\work\\webshop'], name: 'webshop' };
const API: WindowSelf = { target: 'C:\\work\\webshop-api', folders: ['C:\\work\\webshop-api'], name: 'webshop-api' };

async function folder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'rollcall-windows-'));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A clock the test moves, and registries on it that are disposed when the test ends. No timer runs. */
function world(dir: string, start = 1_000_000) {
  const clock = { now: start };
  const open = async (self: WindowSelf | undefined): Promise<WindowRegistry> => {
    const registry = new WindowRegistry(dir, { now: () => clock.now, refreshMs: 0, platform: 'win32' });
    onTestFinished(() => registry.dispose());
    await registry.start(self);
    return registry;
  };
  return { clock, open };
}

const names = (registry: WindowRegistry): string[] => registry.windows().map((w) => w.name);

describe('WindowRegistry', () => {
  it('keeps the intervals of the design', () => {
    expect([REFRESH_MS, STALE_MS, REQUEST_MS]).toEqual([5_000, 15_000, 10_000]);
  });

  it('lists a window that registered, with its key, since and at', async () => {
    const { open } = world(await folder());
    const shop = await open(SHOP);
    expect(shop.selfKey).toBe('c:/work/webshop');
    expect(shop.windows()).toEqual([{ ...SHOP, key: 'c:/work/webshop', since: 1_000_000, at: 1_000_000 }]);
  });

  it('sees another registry\'s window in the same folder, in the order they registered', async () => {
    const { clock, open } = world(await folder());
    const api = await open(API);
    clock.now += 10;
    const shop = await open(SHOP);
    await api.refresh();
    expect(names(api)).toEqual(['webshop-api', 'webshop']);
    expect(names(shop)).toEqual(['webshop-api', 'webshop']);
  });

  it('counts two spellings of one target as one window', async () => {
    const { open } = world(await folder());
    const first = await open(SHOP);
    const second = await open({ ...SHOP, target: 'c:/work/webshop/' });
    expect(second.selfKey).toBe(first.selfKey);
    expect(second.windows()).toHaveLength(1);
  });

  it('drops a window whose file was not refreshed for 15 s', async () => {
    const { clock, open } = world(await folder());
    await open(SHOP);
    const api = await open(API);
    clock.now += STALE_MS - 1;
    await api.refresh();
    expect(names(api)).toEqual(['webshop', 'webshop-api']);
    clock.now += 1;
    await api.refresh();
    expect(names(api)).toEqual(['webshop-api']);
  });

  it('counts an entry as fresh for 15 s, and never one from the future', () => {
    expect(isFresh({ at: 1_000 }, 1_000)).toBe(true);
    expect(isFresh({ at: 1_000 }, 1_000 + STALE_MS - 1)).toBe(true);
    expect(isFresh({ at: 1_000 }, 1_000 + STALE_MS)).toBe(false);
    expect(isFresh({ at: 1_000 + STALE_MS }, 1_000)).toBe(false);
  });

  it('takes a file written with a time far ahead for no window', async () => {
    const dir = await folder();
    const { open } = world(dir);
    await writeFile(join(dir, 'ahead.json'), JSON.stringify({
      target: 'C:\\work\\other', folders: ['C:\\work\\other'], name: 'other', since: 1, at: 1_000_000 + STALE_MS,
    }));
    expect(names(await open(SHOP))).toEqual(['webshop']);
  });

  it('keeps since across refreshes while at moves', async () => {
    const { clock, open } = world(await folder());
    const shop = await open(SHOP);
    clock.now += 5_000;
    await shop.refresh();
    expect(shop.windows()[0]).toMatchObject({ since: 1_000_000, at: 1_005_000 });
  });

  it('dispose deletes the window\'s file, and a second dispose does nothing', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const shop = await open(SHOP);
    const api = await open(API);
    shop.dispose();
    shop.dispose();
    await api.refresh();
    expect(names(api)).toEqual(['webshop-api']);
    expect(await readdir(dir)).toHaveLength(1);
  });

  it('takes a file that is not an entry for no window and throws nothing', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const entry = { target: 'C:\\work\\other', folders: ['C:\\work\\other'], name: 'other', since: 1, at: 1_000_000 };
    await writeFile(join(dir, 'a.json'), '{ half');
    await writeFile(join(dir, 'b.json'), 'null');
    await writeFile(join(dir, 'c.json'), JSON.stringify({ ...entry, target: '' }));
    await writeFile(join(dir, 'd.json'), JSON.stringify({ ...entry, folders: 'C:\\work\\other' }));
    await writeFile(join(dir, 'e.json'), JSON.stringify({ ...entry, at: 'now' }));
    await writeFile(join(dir, 'f.json'), JSON.stringify({ ...entry, name: 7 }));
    const shop = await open(SHOP);
    expect(names(shop)).toEqual(['webshop']);
  });

  it('fires onDidChange when a window appears or leaves, not when only at moved', async () => {
    const { clock, open } = world(await folder());
    const shop = await open(SHOP);
    let changes = 0;
    shop.onDidChange(() => changes++);
    const api = await open(API);
    await shop.refresh();
    expect(changes).toBe(1);
    clock.now += 5_000;
    await api.refresh();
    await shop.refresh();
    expect(changes).toBe(1);
    api.dispose();
    await shop.refresh();
    expect(changes).toBe(2);
  });

  it('stops telling a listener that was disposed', async () => {
    const { open } = world(await folder());
    const shop = await open(SHOP);
    let changes = 0;
    shop.onDidChange(() => changes++).dispose();
    await open(API);
    await shop.refresh();
    expect(changes).toBe(0);
  });

  it('hands a request to the window it was left for, once, and deletes the file', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const shop = await open(SHOP);
    const api = await open(API);
    const forApi: string[] = [];
    const forShop: string[] = [];
    api.onDidRequest((id) => forApi.push(id));
    shop.onDidRequest((id) => forShop.push(id));
    await shop.request(api.selfKey!, 'claude-code:s1');
    await api.refresh();
    await api.refresh();
    await shop.refresh();
    expect(forApi).toEqual(['claude-code:s1']);
    expect(forShop).toEqual([]);
    expect((await readdir(dir)).filter((name) => name.endsWith('.open.json'))).toEqual([]);
  });

  it('drops a request older than 10 s', async () => {
    const { clock, open } = world(await folder());
    const shop = await open(SHOP);
    const api = await open(API);
    const got: string[] = [];
    api.onDidRequest((id) => got.push(id));
    await shop.request(api.selfKey!, 'claude-code:s1');
    clock.now += REQUEST_MS + 1;
    await api.refresh();
    expect(got).toEqual([]);
    await shop.request(api.selfKey!, 'claude-code:s2');
    clock.now += REQUEST_MS;
    await api.refresh();
    expect(got).toEqual(['claude-code:s2']);
  });

  it('drops a malformed request and deletes it', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const shop = await open(SHOP);
    const api = await open(API);
    const got: string[] = [];
    api.onDidRequest((id) => got.push(id));
    await shop.request(api.selfKey!, 'claude-code:s1');
    const file = (await readdir(dir)).find((name) => name.endsWith('.open.json'))!;
    for (const text of ['{ half', 'null', '{"id":7,"at":1000000}', '{"id":"","at":1000000}', '{"id":"x"}', `{"id":"${'x'.repeat(301)}","at":1000000}`]) {
      await writeFile(join(dir, file), text);
      await api.refresh();
      expect(got, text).toEqual([]);
      expect(await readdir(dir), text).not.toContain(file);
    }
  });

  it('reads the others and registers nothing when it has no target', async () => {
    const dir = await folder();
    const { open } = world(dir);
    await open(SHOP);
    const bare = await open(undefined);
    expect(bare.selfKey).toBeUndefined();
    expect(names(bare)).toEqual(['webshop']);
    expect((await readdir(dir)).filter((name) => name.endsWith('.json'))).toHaveLength(1);
  });

  it('has an empty list and rejects nothing when its folder cannot be created', async () => {
    const dir = await folder();
    await writeFile(join(dir, 'file'), 'x');
    const { open } = world(join(dir, 'file', 'windows'));
    const shop = await open(SHOP);
    await shop.request('c:/work/webshop-api', 'claude-code:s1');
    await shop.refresh();
    expect(shop.windows()).toEqual([]);
  });

  it('takes a new description of the window without registering it twice', async () => {
    const dir = await folder();
    const { clock, open } = world(dir);
    const shop = await open(SHOP);
    const api = await open(API);
    clock.now += 100;
    await shop.start({ ...SHOP, folders: [...SHOP.folders, 'C:\\work\\docs'] });
    await api.refresh();
    expect(api.windows()[0]).toMatchObject({ name: 'webshop', since: 1_000_000, folders: ['C:\\work\\webshop', 'C:\\work\\docs'] });
    await shop.start({ target: 'C:\\work\\all.code-workspace', folders: SHOP.folders, name: 'all' });
    await api.refresh();
    expect(names(api)).toEqual(['all', 'webshop-api']);
    await shop.start(undefined);
    await api.refresh();
    expect(names(api)).toEqual(['webshop-api']);
  });

  it('leaves no file behind when it is disposed in the middle of a refresh', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const shop = await open(SHOP);
    const refreshing = shop.refresh();
    // Two turns later the refresh has begun to write and waits for the disk.
    await Promise.resolve();
    await Promise.resolve();
    shop.dispose();
    await refreshing;
    expect(await readdir(dir)).toEqual([]);
  });

  it('does nothing after dispose', async () => {
    const dir = await folder();
    const { open } = world(dir);
    const shop = await open(SHOP);
    shop.dispose();
    await shop.refresh();
    await shop.start(SHOP);
    expect(await readdir(dir)).toEqual([]);
  });
});
