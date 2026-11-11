import { describe, expect, it } from 'vitest';
import pkg from '../../package.json';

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
  it('puts the view mode control in the Sessions view title bar, with an icon', () => {
    const menus = (pkg.contributes as { menus?: Record<string, { command: string; when?: string; group?: string }[]> }).menus ?? {};
    const entry = (menus['view/title'] ?? []).find((m) => m.command === 'agentRollcall.setViewMode');
    const command = (pkg.contributes.commands as { command: string; icon?: string }[]).find((c) => c.command === 'agentRollcall.setViewMode');

    expect(entry?.when).toBe('view == agentRollcall.sessions');
    expect(entry?.group).toBe('navigation');
    expect(command?.icon).toMatch(/^\$\([a-z-]+\)$/);
  });
});
