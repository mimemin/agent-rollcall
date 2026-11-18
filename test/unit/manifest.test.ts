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

      expect(palette.filter((m) => m.when === 'false').map((m) => m.command)).toEqual(TOGGLE);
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
