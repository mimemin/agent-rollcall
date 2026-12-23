import { describe, expect, it } from 'vitest';
import type { SessionRecord } from '../../src/model/sessionRecord';
import type { Tool, ToolStatus } from '../../src/tools/tool';
import { ToolSet } from '../../src/tools/toolSet';
import { getStrings } from '../../src/view/strings';

const strings = getStrings('en');

/** A running record whose source is everything before the first colon of `id`. */
const rec = (id: string, over: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  source: id.slice(0, id.indexOf(':')),
  sessionId: id.slice(id.indexOf(':') + 1),
  state: 'idle',
  endsWithQuestion: false,
  activeSubagents: 0,
  ...over,
});

/** A tool that holds `records` and reports `status`; opening is allowed and does nothing. */
function fakeTool(id: string, records: SessionRecord[], status: ToolStatus = { homeFound: true, loaded: true }): Tool {
  return {
    info: { id, name: `Tool ${id}`, logo: { path: 'M0 0h24v24H0z', colour: '#000000' }, peerNames: false, subagents: false },
    start: () => undefined,
    refresh: () => Promise.resolve(),
    checkHome: () => Promise.resolve(),
    getRecords: () => records,
    status: () => status,
    onDidChange: () => ({ dispose: () => undefined }),
    checkCanOpen: () => ({ canOpen: true }),
    isOpenHere: (record) => record.sessionId === 'here',
    open: () => Promise.resolve(),
    dismiss: () => false,
    affectedBy: () => false,
    dispose: () => undefined,
  };
}

/** A tool whose records and status cannot be read. */
function throwingTool(id: string): Tool {
  const broken = (): never => {
    throw new Error(`${id} cannot be read`);
  };
  return { ...fakeTool(id, []), getRecords: broken, status: broken, isOpenHere: broken };
}

describe('the set of enabled tools', () => {
  it('lists the records of every tool in the tools\' order', () => {
    const set = new ToolSet([fakeTool('b', [rec('b:1'), rec('b:2')]), fakeTool('a', [rec('a:1')])]);
    expect(set.records().map((r) => r.id)).toEqual(['b:1', 'b:2', 'a:1']);
  });

  it('names every tool in the tools\' order', () => {
    expect(new ToolSet([fakeTool('b', []), fakeTool('a', [])]).names()).toEqual(['Tool b', 'Tool a']);
  });

  it('finds a record with the tool that owns it', () => {
    const a = fakeTool('a', [rec('a:1')]);
    const b = fakeTool('b', [rec('b:1')]);
    const set = new ToolSet([a, b]);

    expect(set.find('b:1')).toEqual({ record: rec('b:1'), tool: b });
    expect(set.find('c:1')).toBeUndefined();
    expect(set.toolOf({ source: 'a' })).toBe(a);
    expect(set.toolOf({ source: 'c' })).toBeUndefined();
  });

  it('asks the tool that owns a record whether it can be opened', () => {
    const refusing: Tool = { ...fakeTool('a', [rec('a:1')]), checkCanOpen: () => ({ canOpen: false, reason: 'Not here.' }) };
    const set = new ToolSet([refusing, fakeTool('b', [rec('b:1')])]);

    expect(set.checkCanOpen(rec('a:1'), strings)).toEqual({ canOpen: false, reason: 'Not here.' });
    expect(set.checkCanOpen(rec('b:1'), strings)).toEqual({ canOpen: true });
  });

  it('lists the tools whose files had shapes they did not know', () => {
    const set = new ToolSet([
      fakeTool('a', [], { homeFound: true, loaded: true, format: { version: '2.1.400', unknown: ['agent-note'] } }),
      fakeTool('b', [], { homeFound: true, loaded: true, format: { unknown: [] } }),
      fakeTool('c', [], { homeFound: true, loaded: true }),
      throwingTool('d'),
    ]);
    expect(set.formatIssues()).toEqual([{ id: 'a', name: 'Tool a', version: '2.1.400', unknown: ['agent-note'] }]);
  });

  it('is loaded with no tools at all', () => {
    expect(new ToolSet([]).loaded()).toBe(true);
  });

  it('is loaded as soon as one tool has a record, though another is still reading', () => {
    const set = new ToolSet([fakeTool('a', [], { homeFound: true, loaded: false }), fakeTool('b', [rec('b:1')], { homeFound: true, loaded: false })]);
    expect(set.loaded()).toBe(true);
  });

  it('is not loaded while no tool has a record and one has not finished its first read', () => {
    const set = new ToolSet([fakeTool('a', []), fakeTool('b', [], { homeFound: true, loaded: false })]);
    expect(set.loaded()).toBe(false);
  });

  it('finds a home when any tool found one', () => {
    const missing = { homeFound: false, loaded: true };
    expect(new ToolSet([fakeTool('a', [], missing), fakeTool('b', [])]).homeFound()).toBe(true);
    expect(new ToolSet([fakeTool('a', [], missing), fakeTool('b', [], missing)]).homeFound()).toBe(false);
  });

  it('names as live sources only the tools with a session that runs', () => {
    const set = new ToolSet([
      fakeTool('a', [rec('a:1', { state: 'closed' })]),
      fakeTool('b', [rec('b:1', { state: 'closed' }), rec('b:2', { state: 'working' })]),
      fakeTool('c', []),
    ]);
    expect(set.liveSources()).toEqual(['b']);
  });

  it('keeps the other tools\' records when one tool\'s getRecords throws', () => {
    const set = new ToolSet([fakeTool('a', [rec('a:1')]), throwingTool('b')]);
    expect(set.records().map((r) => r.id)).toEqual(['a:1']);
    expect(set.loaded()).toBe(true);
  });

  it('counts a tool that cannot be read as loaded, with no records and no home', () => {
    const set = new ToolSet([throwingTool('b')]);
    expect(set.loaded()).toBe(true);
    expect(set.homeFound()).toBe(false);
    expect(set.liveSources()).toEqual([]);
    expect(set.find('b:1')).toBeUndefined();
  });

  it('refuses to open a record no tool owns', () => {
    expect(new ToolSet([]).checkCanOpen(rec('x:1'), strings)).toEqual({ canOpen: false, reason: '' });
  });

  it('refuses to open a record whose tool throws when asked, and still asks the other tools', () => {
    const broken: Tool = { ...fakeTool('a', [rec('a:1')]), checkCanOpen: () => { throw new Error('a cannot tell'); } };
    const set = new ToolSet([broken, fakeTool('b', [rec('b:1')])]);

    expect(set.checkCanOpen(rec('a:1'), strings)).toEqual({ canOpen: false, reason: '' });
    expect(set.checkCanOpen(rec('b:1'), strings)).toEqual({ canOpen: true });
  });

  it('asks the record\'s tool whether this window has it open, and takes a tool that cannot tell for no', () => {
    const set = new ToolSet([fakeTool('a', []), throwingTool('b')]);
    expect(set.isOpenHere(rec('a:here'))).toBe(true);
    expect(set.isOpenHere(rec('a:elsewhere'))).toBe(false);
    expect(set.isOpenHere(rec('b:here'))).toBe(false);
    expect(set.isOpenHere(rec('nobody:here'))).toBe(false);
  });
});

describe('whether the tools have settled', () => {
  it('has not while one is reading, though another has records', () => {
    const set = new ToolSet([fakeTool('a', [rec('a:1')]), fakeTool('b', [], { homeFound: true, loaded: false })]);
    expect(set.settled()).toBe(false);
  });

  it('has once every tool finished its first read, and with no tools', () => {
    expect(new ToolSet([fakeTool('a', [])]).settled()).toBe(true);
    expect(new ToolSet([]).settled()).toBe(true);
  });
});
