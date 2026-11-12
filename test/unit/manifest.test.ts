import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';
import { STATUS_ICON_ID } from '../../src/view/statusBar';

describe('extension manifest', () => {
  it('puts the Sessions webview view in the bottom panel', () => {
    expect(pkg.contributes.viewsContainers.panel[0].id).toBe('agentRollcall');
    expect(pkg.contributes.views.agentRollcall[0]).toMatchObject({ type: 'webview', id: 'agentRollcall.sessions' });
  });
  it('activates after startup only and has no runtime dependencies', () => {
    expect(pkg.activationEvents).toEqual(['onStartupFinished']);
    expect((pkg as { dependencies?: object }).dependencies ?? {}).toEqual({});
  });
  it('lets only the user, never a workspace, point the panel at a Claude home', () => {
    const properties = pkg.contributes.configuration.properties as Record<string, { scope?: string }>;

    expect(properties['agentRollcall.claudeHome']?.scope).toBe('machine');
  });
  it('offers one on/off setting per tool, on by default', () => {
    const properties = pkg.contributes.configuration.properties as Record<string, object>;

    expect(properties['agentRollcall.claudeCode.enabled']).toMatchObject({
      type: 'boolean', default: true, description: '%config.claudeCode.enabled.description%',
    });
    expect(properties['agentRollcall.claudeCode.enabled']).not.toHaveProperty('scope');
    const nls = (file: string): Record<string, string> =>
      JSON.parse(readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8')) as Record<string, string>;
    expect(nls('package.nls.json')['config.claudeCode.enabled.description']).toBe('Show Claude Code sessions.');
    expect(nls('package.nls.tr.json')['config.claudeCode.enabled.description']).toBe('Claude Code oturumlarını göster.');
  });
  it('puts the view mode control in the Sessions view title bar, with an icon', () => {
    const menus = (pkg.contributes as { menus?: Record<string, { command: string; when?: string; group?: string }[]> }).menus ?? {};
    const entry = (menus['view/title'] ?? []).find((m) => m.command === 'agentRollcall.setViewMode');
    const command = (pkg.contributes.commands as { command: string; icon?: string }[]).find((c) => c.command === 'agentRollcall.setViewMode');

    expect(entry?.when).toBe('view == agentRollcall.sessions');
    expect(entry?.group).toBe('navigation');
    expect(command?.icon).toMatch(/^\$\([a-z-]+\)$/);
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
