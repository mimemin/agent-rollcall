import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { cardModel, toolInfo, TOOLS } from '../../src/tools/catalog';
import { CLAUDE_INFO } from '../../src/tools/claude/info';
import { CODEX_INFO } from '../../src/tools/codex/info';
import { COPILOT_INFO } from '../../src/tools/copilot/info';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('the tool catalog', () => {
  it('lists every tool with its colour', () => {
    expect(TOOLS.map((t) => [t.id, t.name, t.logo.colour])).toEqual([
      ['claude-code', 'Claude Code', '#D97757'],
      ['codex', 'Codex', '#19C39C'],
      ['copilot', 'GitHub Copilot', '#A371F7'],
    ]);
  });

  it('carries each drawing as one path, unchanged from the file in docs/design/logos', () => {
    const d = (file: string) => /<path d="([^"]+)"/.exec(readFileSync(join(ROOT, 'docs/design/logos', file), 'utf8'))?.[1];
    expect(CLAUDE_INFO.logo.path).toBe(d('claude.svg'));
    expect(CODEX_INFO.logo.path).toBe(d('openai.svg'));
    expect(COPILOT_INFO.logo.path).toBe(d('githubcopilot.svg'));
  });

  it('says what each tool\'s sessions have', () => {
    expect([CLAUDE_INFO.peerNames, CLAUDE_INFO.subagents]).toEqual([true, true]);
    expect([CODEX_INFO.peerNames, CODEX_INFO.subagents]).toEqual([false, false]);
    expect([COPILOT_INFO.peerNames, COPILOT_INFO.subagents]).toEqual([false, false]);
  });

  it('finds a tool by its record source, and nothing for an unknown one', () => {
    expect(toolInfo('codex')).toBe(CODEX_INFO);
    expect(toolInfo('other')).toBeUndefined();
  });

  it('shortens a model id by its tool\'s rule and leaves every other id alone', () => {
    expect(cardModel('claude-code', 'claude-opus-4-5-20251101')).toBe('opus-4-5');
    expect(cardModel('codex', 'gpt-x-codex')).toBe('gpt-x-codex');
    expect(cardModel('other', 'claude-opus-4-5')).toBe('claude-opus-4-5');
  });
});

describe('shortModel', () => {
  const shortModel = CLAUDE_INFO.shortModel!;

  it('drops the vendor prefix and a release date', () => {
    expect(shortModel('claude-sonnet-4-6')).toBe('sonnet-4-6');
    expect(shortModel('claude-opus-4-5-20251101')).toBe('opus-4-5');
    expect(shortModel('claude-opus-4-7[1m]')).toBe('opus-4-7[1m]');
  });

  it('leaves other ids alone and never returns an empty name', () => {
    expect(shortModel('gpt-x')).toBe('gpt-x');
    expect(shortModel('claude-')).toBe('claude-');
    expect(shortModel('model-20251101x')).toBe('model-20251101x');
  });
});
