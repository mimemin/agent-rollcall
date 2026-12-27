import { describe, expect, it } from 'vitest';
import type { WindowEntry } from '../../src/state/windowRegistry';
import { getStrings } from '../../src/view/strings';
import { buildWindowTabs, nextIndex } from '../../src/view/windowTabs';

const strings = getStrings('en');
const win = (name: string, since: number): WindowEntry => ({
  key: `c:/work/${name}`, target: `C:\\work\\${name}`, folders: [`C:\\work\\${name}`], name, since, at: 1,
});
const SHOP = win('webshop', 1);
const API = win('webshop-api', 2);

describe('buildWindowTabs', () => {
  it('gives one tab per window in the order given, this window marked', () => {
    const tabs = buildWindowTabs([SHOP, API], API.key, new Map(), strings);
    expect(tabs.map((t) => [t.key, t.target, t.current, t.text])).toEqual([
      [SHOP.key, SHOP.target, false, '$(circle-outline) webshop'],
      [API.key, API.target, true, '$(circle-filled) webshop-api'],
    ]);
  });

  it('gives no tabs for fewer than two windows', () => {
    expect(buildWindowTabs([SHOP], SHOP.key, new Map(), strings)).toEqual([]);
    expect(buildWindowTabs([], undefined, new Map(), strings)).toEqual([]);
  });

  it('shows how many sessions of another window need the user, never of this one', () => {
    const counts = new Map([[SHOP.key, 2], [API.key, 3]]);
    const tabs = buildWindowTabs([SHOP, API], API.key, counts, strings);
    expect(tabs.map((t) => t.text)).toEqual(['$(circle-outline) webshop 2', '$(circle-filled) webshop-api']);
    expect(tabs[0].tooltip).toContain('2 waiting for you');
    expect(tabs[1].tooltip).not.toContain('waiting for you');
  });

  it('says in the tooltip where the window is, what a click does and its key', () => {
    const [shop, api] = buildWindowTabs([SHOP, API], API.key, new Map(), strings);
    expect(shop.tooltip.split('\n')).toEqual(['C:\\work\\webshop', 'Go to this window', 'Alt+1']);
    expect(api.tooltip.split('\n')).toEqual(['C:\\work\\webshop-api', 'This window', 'Alt+2']);
  });

  it('names no key from the tenth tab on', () => {
    const many = Array.from({ length: 10 }, (_, i) => win(`w${i}`, i));
    const tabs = buildWindowTabs(many, undefined, new Map(), strings);
    expect(tabs[8].tooltip).toContain('Alt+9');
    expect(tabs[9].tooltip).not.toContain('Alt+');
  });

  it('lets a name draw no icon and span no line', () => {
    const odd = { ...SHOP, name: '$(flame) web\nshop' };
    expect(buildWindowTabs([odd, API], undefined, new Map(), strings)[0].text).toBe('$(circle-outline) $ (flame) web shop');
  });

  it('speaks Turkish when asked', () => {
    const tabs = buildWindowTabs([SHOP, API], API.key, new Map([[SHOP.key, 1]]), getStrings('tr'));
    expect(tabs[0].tooltip).toContain('Bu pencereye git');
    expect(tabs[0].tooltip).toContain('1 oturum seni bekliyor');
    expect(tabs[1].tooltip).toContain('Bu pencere');
  });
});

describe('nextIndex', () => {
  it('wraps both ways', () => {
    expect([nextIndex(3, 0, 1), nextIndex(3, 2, 1), nextIndex(3, 0, -1), nextIndex(1, 0, 1)]).toEqual([1, 0, 2, 0]);
  });

  it('goes to the first or the last tab from no tab', () => {
    expect([nextIndex(3, -1, 1), nextIndex(3, -1, -1)]).toEqual([0, 2]);
  });

  it('gives -1 with no tabs', () => {
    expect([nextIndex(0, -1, 1), nextIndex(0, -1, -1)]).toEqual([-1, -1]);
  });
});
