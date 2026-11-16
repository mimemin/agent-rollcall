import { describe, expect, it } from 'vitest';
import { deriveState, endsWithQuestion, type StateInputs } from '../../src/model/deriveState';
import type { SessionState } from '../../src/model/sessionRecord';

const quiet: StateInputs = { turnEnded: false, activeSubagents: 0, activeBackground: 0, subagentsBlocking: false };

describe('deriveState', () => {
  it.each<[string, StateInputs, SessionState]>([
    ['1: registry says waiting', { ...quiet, registryStatus: 'waiting' }, 'waitingForYou'],
    ['1: waiting wins over subagents and an unseen message', { ...quiet, registryStatus: 'waiting', turnEnded: true, activeSubagents: 3, subagentsBlocking: true, lastAssistantAt: 5 }, 'waitingForYou'],
    ['2: busy, subagents, turn ended', { ...quiet, registryStatus: 'busy', turnEnded: true, activeSubagents: 1 }, 'waitingOnSubagents'],
    ['2: busy, subagents, subagents blocking', { ...quiet, registryStatus: 'busy', activeSubagents: 1, subagentsBlocking: true }, 'waitingOnSubagents'],
    ['2: busy counts foreground subagents too', { ...quiet, registryStatus: 'busy', turnEnded: true, activeSubagents: 1, activeBackground: 0 }, 'waitingOnSubagents'],
    ['3: busy, turn ended, no subagents', { ...quiet, registryStatus: 'busy', turnEnded: true }, 'waitingOnBackground'],
    ['3: busy, turn ended, subagents blocking but none active', { ...quiet, registryStatus: 'busy', turnEnded: true, subagentsBlocking: true }, 'waitingOnBackground'],
    ['4: busy', { ...quiet, registryStatus: 'busy' }, 'working'],
    ['4: busy wins over an unseen message', { ...quiet, registryStatus: 'busy', lastAssistantAt: 5 }, 'working'],
    ['5: idle with active background subagents', { ...quiet, registryStatus: 'idle', activeSubagents: 2, activeBackground: 2 }, 'waitingOnSubagents'],
    ['5: unknown status with active background subagents', { ...quiet, activeSubagents: 1, activeBackground: 1, lastAssistantAt: 5 }, 'waitingOnSubagents'],
    ['5: idle with only unfinished foreground subagents: not counted', { ...quiet, registryStatus: 'idle', activeSubagents: 2, lastAssistantAt: 5 }, 'yourTurn'],
    ['5: idle with only unfinished foreground subagents, seen', { ...quiet, registryStatus: 'idle', activeSubagents: 1, lastAssistantAt: 5, seenAt: 5 }, 'idle'],
    ['6: last message never seen', { ...quiet, registryStatus: 'idle', lastAssistantAt: 100 }, 'yourTurn'],
    ['6: last message newer than the seen mark', { ...quiet, registryStatus: 'idle', lastAssistantAt: 101, seenAt: 100 }, 'yourTurn'],
    ['6: unknown status with an unseen message', { ...quiet, lastAssistantAt: 100 }, 'yourTurn'],
    ['6a: seen, with a background command still running', { ...quiet, registryStatus: 'idle', lastAssistantAt: 100, seenAt: 100, runningJobs: 1 }, 'waitingOnBackground'],
    ['6a: a running background command wins over an unseen message', { ...quiet, registryStatus: 'idle', lastAssistantAt: 101, seenAt: 100, runningJobs: 2 }, 'waitingOnBackground'],
    ['6a: never seen, with a background command still running', { ...quiet, registryStatus: 'idle', lastAssistantAt: 100, runningJobs: 1 }, 'waitingOnBackground'],
    ['6a: unknown status, unseen, with a background command still running', { ...quiet, lastAssistantAt: 100, runningJobs: 1 }, 'waitingOnBackground'],
    ['6a: an unseen question wins over a running background command', { ...quiet, registryStatus: 'idle', lastAssistantAt: 101, seenAt: 100, endsWithQuestion: true, runningJobs: 1 }, 'yourTurn'],
    ['6a: unseen again once the background command has ended', { ...quiet, registryStatus: 'idle', lastAssistantAt: 101, seenAt: 100, runningJobs: 0 }, 'yourTurn'],
    ['6a: background subagents win over a running background command', { ...quiet, registryStatus: 'idle', activeSubagents: 1, activeBackground: 1, runningJobs: 1 }, 'waitingOnSubagents'],
    ['4: busy with a running background command is still working', { ...quiet, registryStatus: 'busy', runningJobs: 1 }, 'working'],
    ['7: no assistant message', { ...quiet, registryStatus: 'idle' }, 'idle'],
    ['7: last message seen', { ...quiet, registryStatus: 'idle', lastAssistantAt: 100, seenAt: 100 }, 'idle'],
    ['7: seen mark later than the last message', { ...quiet, registryStatus: 'idle', lastAssistantAt: 100, seenAt: 200 }, 'idle'],
    ['7: unknown status, nothing else', { ...quiet }, 'idle'],
    ['7: unrecognised status string', { ...quiet, registryStatus: 'sleeping' as StateInputs['registryStatus'] }, 'idle'],
  ])('row %s', (_name, inputs, expected) => {
    expect(deriveState(inputs)).toBe(expected);
  });

  it('keeps a busy session that works beside its subagents as working', () => {
    expect(deriveState({ registryStatus: 'busy', turnEnded: false, activeSubagents: 2, activeBackground: 2, subagentsBlocking: false })).toBe('working');
  });

  it('turns your-turn into idle once seen, and back when a newer message arrives', () => {
    const base = { registryStatus: 'idle' as const, turnEnded: true, activeSubagents: 0, activeBackground: 0, subagentsBlocking: false };
    expect(deriveState({ ...base, lastAssistantAt: 100, seenAt: 100 })).toBe('idle');
    expect(deriveState({ ...base, lastAssistantAt: 101, seenAt: 100 })).toBe('yourTurn');
  });
});

describe('endsWithQuestion', () => {
  it('detects a closing question', () => {
    expect(endsWithQuestion('Shall I start?')).toBe(true);
    expect(endsWithQuestion('**Shall I start?**  ')).toBe(true);
    expect(endsWithQuestion('Done. See `a?b`.')).toBe(false);
    expect(endsWithQuestion(undefined)).toBe(false);
  });

  it.each([
    ['trailing whitespace and line breaks', 'Shall I start?\n\t \r\n'],
    ['a Turkish question', 'Testleri çalıştırayım mı?'],
    ['a straight double quote', 'He asked "shall I start?"'],
    ['a straight single quote', "She said 'ready?'"],
    ['a typographic double quote', 'He asked “shall I start?”'],
    ['a typographic single quote', 'She said ‘ready?’'],
    ['a guillemet', 'Il a dit «prêt ?»'],
    ['a closing parenthesis', 'Merge it (or wait?)'],
    ['a closing square bracket', 'Pick one [a or b?]'],
    ['a closing brace', 'Which {option?}'],
    ['underscore emphasis', '_Shall I start?_'],
    ['inline code', 'Run `npm test?`'],
    ['a stack of closers', '**(“Shall I?”)**_ '],
  ])('ignores what follows the question mark: %s', (_name, text) => {
    expect(endsWithQuestion(text)).toBe(true);
  });

  it.each([
    ['an empty text', ''],
    ['whitespace only', '  \n '],
    ['closers only', '**)"'],
    ['a full stop', 'Tests pass.'],
    ['a question mark earlier in the text', 'Why? Because the tests pass.'],
    ['a question mark followed by text', 'Done?ok'],
  ])('returns false for %s', (_name, text) => {
    expect(endsWithQuestion(text)).toBe(false);
  });
});

describe('a closed session', () => {
  it('is closed whatever else is known about it', () => {
    const known = { turnEnded: true, activeSubagents: 2, activeBackground: 2, subagentsBlocking: true, lastAssistantAt: 5 };

    expect(deriveState({ ...known, closed: true })).toBe('closed');
    expect(deriveState({ ...known, closed: true, registryStatus: 'waiting' })).toBe('closed');
    expect(deriveState({ ...known, closed: false, registryStatus: 'waiting' })).toBe('waitingForYou');
  });
});

describe('a question the user has seen and not answered', () => {
  const asked: StateInputs = { ...quiet, registryStatus: 'idle', lastAssistantAt: 100, endsWithQuestion: true };

  it.each<[string, StateInputs, SessionState]>([
    ['is your turn until it is seen', asked, 'yourTurn'],
    ['stays in view once seen', { ...asked, seenAt: 200 }, 'unanswered'],
    ['stays in view with an unknown status too', { ...asked, registryStatus: undefined, seenAt: 200 }, 'unanswered'],
    ['goes idle once the user sets it aside', { ...asked, seenAt: 200, dismissedAt: 300 }, 'idle'],
    ['goes idle when set aside at the moment it was asked', { ...asked, seenAt: 100, dismissedAt: 100 }, 'idle'],
    ['comes back when a newer question follows the one set aside', { ...asked, lastAssistantAt: 400, seenAt: 500, dismissedAt: 300 }, 'unanswered'],
    ['is your turn again while the newer question is unseen', { ...asked, lastAssistantAt: 400, seenAt: 200, dismissedAt: 300 }, 'yourTurn'],
    ['wins over a background command that still runs', { ...asked, seenAt: 200, runningJobs: 1 }, 'unanswered'],
    ['set aside, a running background command keeps the card', { ...asked, seenAt: 200, dismissedAt: 300, runningJobs: 1 }, 'waitingOnBackground'],
    ['ends when the session works again', { ...asked, registryStatus: 'busy', seenAt: 200 }, 'working'],
    ['yields to background subagents', { ...asked, seenAt: 200, activeSubagents: 1, activeBackground: 1 }, 'waitingOnSubagents'],
    ['is not claimed for a message that is no question', { ...asked, endsWithQuestion: false, seenAt: 200 }, 'idle'],
    ['is never claimed for a closed session', { ...asked, closed: true, seenAt: 200 }, 'closed'],
  ])('%s', (_name, inputs, expected) => {
    expect(deriveState(inputs)).toBe(expected);
  });
});
