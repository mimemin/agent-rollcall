import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import pkg from '../../package.json';
import { TOOL_FACTORIES } from '../../src/tools';
import { STATUS_ICON_ID } from '../../src/view/statusBar';

vi.mock('vscode', async () => (await import('../helpers/vscodeMock')).vscode);

/** A translation file of the manifest, as key → text. */
const nls = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8')) as Record<string, string>;

describe('extension manifest', () => {
  it('puts the Sessions webview view in the bottom panel', () => {
    expect(pkg.contributes.viewsContainers.panel[0].id).toBe('agentRollcall');
    expect(pkg.contributes.views.agentRollcall[0]).toMatchObject({ type: 'webview', id: 'agentRollcall.sessions' });
  });
  it('activates after startup only and has no runtime dependencies', () => {
    expect(pkg.activationEvents).toEqual(['onStartupFinished']);
    expect((pkg as { dependencies?: object }).dependencies ?? {}).toEqual({});
  });
  it('rebuilds the bundle whenever a package is made, so a package never holds an older build', () => {
    expect((pkg.scripts as Record<string, string>)['vscode:prepublish']).toBe('npm run build');
  });
  it('lets only the user, never a workspace, point the panel at a Claude home', () => {
    const properties = pkg.contributes.configuration.properties as Record<string, { scope?: string }>;

    expect(properties['agentRollcall.claudeHome']?.scope).toBe('machine');
  });
  it.each(TOOL_FACTORIES.map((factory) => [factory.info.name, factory] as const))(
    'offers an on/off setting for %s, on by default, described in both languages',
    (name, factory) => {
      const properties = pkg.contributes.configuration.properties as Record<string, object>;
      const key = `config.${factory.settingsKey}.enabled.description`;

      expect(properties[`agentRollcall.${factory.settingsKey}.enabled`]).toMatchObject({
        type: 'boolean', default: true, description: `%${key}%`,
      });
      expect(properties[`agentRollcall.${factory.settingsKey}.enabled`]).not.toHaveProperty('scope');
      // Product names are never translated: both texts name the tool as its maker writes it.
      expect(nls('package.nls.json')[key]).toEqual(expect.stringContaining(name));
      expect(nls('package.nls.tr.json')[key]).toEqual(expect.stringContaining(name));
    },
  );
  it('describes the Claude Code setting in both languages', () => {
    expect(nls('package.nls.json')['config.claudeCode.enabled.description']).toBe('Show Claude Code sessions.');
    expect(nls('package.nls.tr.json')['config.claudeCode.enabled.description']).toBe('Claude Code oturumlarını göster.');
  });
  describe('the view mode button in the Sessions view title bar', () => {
    type MenuEntry = { command: string; when?: string; group?: string };
    const menus = (pkg.contributes as { menus?: Record<string, MenuEntry[]> }).menus ?? {};
    const title = menus['view/title'] ?? [];
    const commands = pkg.contributes.commands as { command: string; title: string; icon?: string }[];
    const TOGGLE = ['agentRollcall.toggleViewMode.fromAuto', 'agentRollcall.toggleViewMode.fromCards', 'agentRollcall.toggleViewMode.fromRows'];
    const entry = (command: string): MenuEntry | undefined => title.find((m) => m.command === command);

    it('is one button per view mode, and nothing else', () => {
      expect(title.map((m) => m.command)).toEqual(TOGGLE);
      for (const m of title) {
        expect(m.group).toBe('navigation');
        expect(m.when).toEqual(expect.stringContaining('view == agentRollcall.sessions'));
      }
    });
    it('shows exactly one of them for every value of the context key, Auto when the key is not set yet', () => {
      expect(entry(TOGGLE[0])?.when).toBe('view == agentRollcall.sessions && agentRollcall.viewMode != cards && agentRollcall.viewMode != rows');
      expect(entry(TOGGLE[1])?.when).toBe('view == agentRollcall.sessions && agentRollcall.viewMode == cards');
      expect(entry(TOGGLE[2])?.when).toBe('view == agentRollcall.sessions && agentRollcall.viewMode == rows');
    });
    // As VS Code's own view buttons do ("View as Table" in Problems): the button shows what a press brings.
    it('shows on each the icon of the mode the press moves to', () => {
      const icon = (command: string): string | undefined => commands.find((c) => c.command === command)?.icon;

      expect(TOGGLE.map(icon)).toEqual(['$(list-flat)', '$(list-flat)', '$(layout)']);
    });
    it('names on each the mode the press moves to, then the mode in use, in both languages', () => {
      const own = TOGGLE.map((command) => commands.find((c) => c.command === command)?.title.replace(/%/g, '') ?? '');

      expect(own.map((key) => nls('package.nls.json')[key])).toEqual([
        'Switch to Rows View (Now: Auto)', 'Switch to Rows View (Now: Cards)', 'Switch to Auto View (Now: Rows)',
      ]);
      expect(own.map((key) => nls('package.nls.tr.json')[key])).toEqual([
        'Satırlar Görünümüne Geç (Şu An: Otomatik)', 'Satırlar Görünümüne Geç (Şu An: Kartlar)', 'Otomatik Görünüme Geç (Şu An: Satırlar)',
      ]);
    });
    it('keeps the three out of the command palette, where Choose View Mode stays', () => {
      const palette = menus.commandPalette ?? [];

      expect(palette.filter((m) => m.when === 'false' && m.command.includes('toggleViewMode')).map((m) => m.command)).toEqual(TOGGLE);
      expect(palette.some((m) => m.command === 'agentRollcall.setViewMode')).toBe(false);
      expect(commands.some((c) => c.command === 'agentRollcall.setViewMode')).toBe(true);
    });
  });
  it('contributes the status bar glyph as an icon font that ships with the extension', () => {
    type Icon = { description: string; default: { fontPath: string; fontCharacter: string } };
    const logo = ((pkg.contributes as { icons?: Record<string, Icon> }).icons ?? {})[STATUS_ICON_ID];
    const font = readFileSync(fileURLToPath(new URL(`../../${logo?.default.fontPath ?? 'missing'}`, import.meta.url)));

    expect(logo?.default.fontPath).toBe('media/agent-rollcall.ttf');
    // A backslash and the code point of the font's only glyph, in the private use area.
    expect(logo?.default.fontCharacter).toBe(`${String.fromCharCode(92)}E001`);
    expect(logo?.description.startsWith('%')).toBe(true);
    // TrueType outlines: the sfnt version of a .ttf file.
    expect(font.readUInt32BE(0)).toBe(0x00010000);
  });
});

describe('going to another window, in the manifest', () => {
  const manifest = pkg as unknown as {
    capabilities?: unknown;
    contributes: {
      commands: { command: string; title: string }[];
      keybindings?: { command: string; key: string; when?: string; args?: unknown }[];
      menus: { commandPalette: { command: string; when: string }[] };
      configuration: { properties: Record<string, { type?: string; default?: unknown; description?: string }> };
      configurationDefaults?: Record<string, unknown>;
    };
  };
  /** Set by the extension while it shows tabs: the setting is on and there are two or more windows. */
  const SHOWN = 'agentRollcall.windowTabs.shown';
  const titled = ['agentRollcall.switchWindow', 'agentRollcall.switchWindowAt', 'agentRollcall.nextWindow', 'agentRollcall.previousWindow'];

  it('names its four commands in both languages', () => {
    for (const id of titled) {
      const command = manifest.contributes.commands.find((c) => c.command === id);
      const key = /^%(.+)%$/.exec(command?.title ?? '')?.[1];
      expect(key, id).toBeDefined();
      for (const file of ['package.nls.json', 'package.nls.tr.json']) expect(nls(file)[key!], `${id} in ${file}`).toBeTruthy();
    }
  });

  it('keeps the two commands that need an argument out of the command palette', () => {
    const hidden = manifest.contributes.menus.commandPalette.filter((m) => m.when === 'false').map((m) => m.command);
    expect(hidden).toEqual(expect.arrayContaining(['agentRollcall.switchWindow', 'agentRollcall.switchWindowAt']));
    expect(hidden).not.toContain('agentRollcall.nextWindow');
  });

  it('binds Alt+1 to Alt+9 and next and previous, only while tabs are shown', () => {
    const keys = manifest.contributes.keybindings ?? [];
    expect(keys.filter((k) => k.command === 'agentRollcall.switchWindowAt').map((k) => [k.key, k.args])).toEqual(
      Array.from({ length: 9 }, (_, i) => [`alt+${i + 1}`, i + 1]),
    );
    expect(keys.find((k) => k.command === 'agentRollcall.nextWindow')?.key).toBe('ctrl+alt+pagedown');
    expect(keys.find((k) => k.command === 'agentRollcall.previousWindow')?.key).toBe('ctrl+alt+pageup');
    expect(keys).toHaveLength(11);
    for (const key of keys) expect(key.when?.split(' && ')[0], key.key).toBe(SHOWN);
  });

  it('leaves Option and a digit alone on macOS, where it types a character', () => {
    for (const key of (manifest.contributes.keybindings ?? []).filter((k) => k.key.startsWith('alt+'))) {
      expect(key.when, key.key).toBe(`${SHOWN} && !isMac`);
    }
  });

  it('leaves next and previous to the terminal while it has the focus: they scroll it there', () => {
    for (const command of ['agentRollcall.nextWindow', 'agentRollcall.previousWindow']) {
      expect((manifest.contributes.keybindings ?? []).find((k) => k.command === command)?.when).toBe(`${SHOWN} && !terminalFocus`);
    }
  });

  it('never binds Ctrl+Alt and a digit, which types a character on a Turkish keyboard', () => {
    for (const key of manifest.contributes.keybindings ?? []) expect(key.key).not.toMatch(/ctrl\+alt\+\d/);
  });

  it('lets Alt and a digit through while a terminal has the focus, and nothing else', () => {
    expect(manifest.contributes.configurationDefaults?.['terminal.integrated.commandsToSkipShell']).toEqual(['agentRollcall.switchWindowAt']);
  });

  it('offers a setting for the tabs, on by default, described in both languages', () => {
    const setting = manifest.contributes.configuration.properties['agentRollcall.windowTabs.enabled'];
    expect(setting).toMatchObject({ type: 'boolean', default: true });
    const key = /^%(.+)%$/.exec(setting?.description ?? '')?.[1];
    expect(key).toBeDefined();
    for (const file of ['package.nls.json', 'package.nls.tr.json']) expect(nls(file)[key!], file).toBeTruthy();
  });
});
