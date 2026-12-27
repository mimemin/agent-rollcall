import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CopilotAccumulator, type CopilotSummary } from '../../src/sources/copilot/events';
import { lockPids, parseWorkspace, resolveCopilotHome } from '../../src/sources/copilot/paths';
import {
  abort, CWD, finishedTurn, message, modelChange, ms, permissionAsked, permissionDone, sessionStart, shutdown, toolDone, toolStart,
  turnEnd, turnStart, usage, userMessage,
} from '../helpers/copilotLines';

function fold(lines: unknown[]): CopilotSummary {
  const accumulator = new CopilotAccumulator();
  for (const line of lines) accumulator.add(line);
  return accumulator.summary();
}

const running = (): object[] => [sessionStart(), userMessage(1, 'Fix it'), turnStart(1)];

describe('CopilotAccumulator', () => {
  it('reads a finished turn', () => {
    expect(fold(finishedTurn())).toEqual({
      started: true, version: '1.0.114', startedAt: ms(0), cwd: CWD, branch: 'cart-fix', model: 'gpt-6-luna', effort: 'medium',
      firstUserText: 'Fix the cart total', turnOpen: false, turnChangedAt: ms(5), shutDown: false,
      lastText: 'The total now includes tax. Shall I add a test?', lastTextAt: ms(5), lastLineAt: ms(5),
      tokens: { input: 100, cacheRead: 800, cacheWrite: 100, output: 50 }, waiting: false, toolOpen: false,
    });
  });

  it('keeps the turn open across a step that ran a tool', () => {
    const s = fold([...running(), message(2, 'Running.', 1), toolStart(2, 'c1'), toolDone(3, 'c1'), turnEnd(3)]);
    expect(s).toMatchObject({ turnOpen: true, toolOpen: false, waiting: false });
  });

  it('names the tool that runs', () => {
    expect(fold([...running(), toolStart(2, 'c1')])).toMatchObject({ toolOpen: true, activity: 'bash: Run the tests' });
    expect(fold([...running(), toolStart(2, 'c1', 'bash', { command: 'npm test\nmore' })]).activity).toBe('bash: npm test');
  });

  it('waits on a permission until it is answered, however it is answered', () => {
    const asked = [...running(), message(2, '', 1), toolStart(2, 'c1'), permissionAsked(2, 'r1', 'rm cart.tmp\nmore')];
    expect(fold(asked)).toMatchObject({ waiting: true, waitLabel: 'shell: rm cart.tmp', turnOpen: true });
    for (const kind of ['approved', 'denied-interactively-by-user']) {
      expect(fold([...asked, permissionDone(3, 'r1', kind)])).toMatchObject({ waiting: false, turnOpen: true });
    }
  });

  it('closes everything on an abort, as a refusal in the terminal leaves its tool without an end', () => {
    const s = fold([...running(), message(2, '', 1), toolStart(2, 'c1'), permissionAsked(2, 'r1'), permissionDone(3, 'r1', 'cancelled'), turnEnd(3), abort(3)]);
    expect(s).toMatchObject({ turnOpen: false, toolOpen: false, waiting: false, turnChangedAt: ms(3) });
    expect(s.formatNotes).toBeUndefined();
  });

  it('waits while ask_user is open, and not after it failed or was answered', () => {
    const asked = toolStart(2, 'q1', 'ask_user', { message: 'Which cart?\nDetails' });
    expect(fold([...running(), asked])).toMatchObject({ waiting: true, waitLabel: 'Which cart?' });
    expect(fold([...running(), asked, toolDone(2, 'q1', false)]).waiting).toBe(false);
    expect(fold([...running(), asked, toolDone(9, 'q1')]).waiting).toBe(false);
  });

  it('does not let a subagent move the main turn or the last text, but its permission request counts', () => {
    const sub = { agentId: 'a1' };
    const lines = [...running(), message(2, 'Delegating.', 1), toolStart(2, 'c1', 'task')];
    const s = fold([...lines, { ...message(3, 'Sub text'), ...sub }, { ...turnEnd(3), ...sub }]);
    expect(s).toMatchObject({ turnOpen: true, lastText: 'Delegating.' });
    expect(fold([...lines, permissionAsked(4, 'r2', 'ls', sub)]).waiting).toBe(true);
    expect(fold([...lines, turnEnd(5, { parentToolCallId: 'c1' })]).turnOpen).toBe(true);
  });

  it('is not confused by turn ids that repeat', () => {
    const s = fold([...finishedTurn(), userMessage(6, 'Yes'), turnStart(6)]);
    expect(s).toMatchObject({ turnOpen: true, turnChangedAt: ms(6), firstUserText: 'Fix the cart total' });
  });

  it('does not take a message Copilot added for one the user typed', () => {
    const s = fold([sessionStart(), userMessage(1, 'Remembered facts', { source: 'memory' })]);
    expect(s.firstUserText).toBeUndefined();
    expect(s.turnOpen).toBe(false);
  });

  it('does not take a subagent\'s model as the session\'s', () => {
    const lines = [sessionStart(), modelChange(1, 'gpt-6-sol', 'high')];
    expect(fold([...lines, modelChange(2, 'gpt-6-mini', 'xhigh', { agentId: 'a1' })])).toMatchObject({ model: 'gpt-6-sol', effort: 'high' });
  });

  it('drops the effort when the session switches to a model without one', () => {
    const s = fold([sessionStart(), modelChange(1, 'gpt-6-sol', null)]);
    expect(s.model).toBe('gpt-6-sol');
    expect(s.effort).toBeUndefined();
  });

  it('follows a model change, and a shutdown then a resume', () => {
    expect(fold([sessionStart(), modelChange(1, 'gpt-6-sol', 'high')])).toMatchObject({ model: 'gpt-6-sol', effort: 'high' });
    expect(fold([...finishedTurn(), shutdown(6)]).shutDown).toBe(true);
    expect(fold([...running(), toolStart(2, 'c1'), shutdown(3), sessionStart(4)])).toMatchObject({ shutDown: false, turnOpen: false, toolOpen: false, startedAt: ms(0) });
  });

  it('remembers a shutdown that came in the middle of a turn, until the next turn or start', () => {
    expect(fold([...running(), shutdown(3)])).toMatchObject({ shutDown: true, turnOpen: false, shutMidTurn: true });
    expect(fold([...finishedTurn(), shutdown(6)]).shutMidTurn).toBeUndefined();
    expect(fold([...running(), shutdown(3), sessionStart(4)]).shutMidTurn).toBeUndefined();
    expect(fold([...running(), abort(2), shutdown(3)]).shutMidTurn).toBeUndefined();
  });

  it('adds up the tokens of every record, never below zero', () => {
    expect(fold([usage(1, 10, 4, 1, 2), usage(2, 3, 5, 0, 1)]).tokens).toEqual({ input: 5, cacheRead: 9, cacheWrite: 1, output: 3 });
  });

  it('skips what it cannot read', () => {
    expect(fold([null, 1, [], {}, { type: 7 }, { type: 'user.message', data: 'x' }, ...finishedTurn()]).started).toBe(true);
  });

  it('notes the shapes the states rest on', () => {
    expect(fold([...running().slice(1)]).formatNotes).toEqual(['session-start']);
    expect(fold([{ type: 'a' }, { type: 'b' }, { type: 'c' }]).formatNotes).toEqual(['no-known-lines']);
    expect(fold([sessionStart(), permissionDone(1, 'r1', 'something-new')]).formatNotes).toEqual(['permission-result']);
    expect(fold([sessionStart(), { type: 'brand.new', data: {} }]).formatNotes).toBeUndefined();
  });

  it('knows the refusal of a run that cannot ask the user', () => {
    const refused = [...running(), permissionAsked(2, 'r1'), permissionDone(3, 'r1', 'denied-no-approval-rule-and-could-not-request-from-user')];
    expect(fold(refused).formatNotes).toBeUndefined();
    expect(fold(refused).waiting).toBe(false);
  });
});

describe('Copilot paths', () => {
  it('prefers the setting, then the environment, then the home folder', () => {
    expect(resolveCopilotHome(' /a ', { COPILOT_HOME: '/b' }, '/h')).toBe('/a');
    expect(resolveCopilotHome('', { COPILOT_HOME: '/b' }, '/h')).toBe('/b');
    expect(resolveCopilotHome(undefined, {}, '/h')).toBe(join('/h', '.copilot'));
  });

  it('finds the pids of the in-use locks only', () => {
    expect(lockPids(['inuse.42.lock', 'inuse.42.hold', 'events.jsonl', 'inuse.x.lock', 'inuse.0.lock', 'inuse.9999999999.lock', 'inuse.7.lock'])).toEqual([42, 7]);
  });

  it('reads the plain fields of workspace.yaml', () => {
    expect(parseWorkspace('id: x\ncwd: /Users/dev/webshop\r\nclient_name: github/cli\nname: "Fix: the cart"\nbranch: \'a\'\'b\'\nsummary: |\n  text\n')).toEqual({
      client: 'github/cli', name: 'Fix: the cart', cwd: '/Users/dev/webshop', branch: "a'b",
    });
    expect(parseWorkspace('name: |\n  text\nclient_name:\n')).toEqual({});
  });
});

describe('a resumed session', () => {
  const resume = (cwd?: string) => ({
    type: 'session.resume', id: 'r1', parentId: null, timestamp: new Date(ms(7)).toISOString(),
    data: { context: cwd === undefined ? {} : { cwd } },
  });

  it('takes the folder of the resume', () => {
    expect(fold([sessionStart(), resume('/w/two')]).cwd).toBe('/w/two');
  });

  it('takes the branch with a new folder, and keeps it where the folder stays', () => {
    expect(fold([sessionStart(), resume('/w/two')]).branch).toBeUndefined();
    expect(fold([sessionStart(), resume(CWD)]).branch).toBe('cart-fix');
  });

  it('keeps the folder when the resume names none, and changes no turn', () => {
    const before = fold(finishedTurn());
    const after = fold([...finishedTurn(), resume()]);
    expect(after.cwd).toBe(CWD);
    expect(after).toMatchObject({ turnOpen: before.turnOpen, turnChangedAt: before.turnChangedAt, shutDown: before.shutDown });
  });
});
