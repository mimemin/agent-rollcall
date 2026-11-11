// Makes chosen `node:fs/promises` calls fail the way a locked or unreadable file does on Windows
// (a sharing violation, an antivirus scan), so the code under test meets a real non-ENOENT error.
// The spy replaces the function on the builtin module and `syncBuiltinESMExports()` makes every
// `import { open } from 'node:fs/promises'` see it; `restoreFs()` undoes both.
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { vi } from 'vitest';

type FsCall = 'open' | 'stat';

const lockedError = (): NodeJS.ErrnoException => Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });

/** Fails the next call of `call` on each path ending with one of `suffixes`; every other call goes through. */
export function failNext(call: FsCall, ...suffixes: string[]): void {
  const real = fsp[call] as (...args: unknown[]) => Promise<unknown>;
  const left = [...suffixes];
  vi.spyOn(fsp, call).mockImplementation(((...args: unknown[]) => {
    const hit = left.findIndex((suffix) => String(args[0]).endsWith(suffix));
    if (hit !== -1) {
      left.splice(hit, 1);
      return Promise.reject(lockedError());
    }
    return real(...args);
  }) as never);
  syncBuiltinESMExports();
}

/** Call after `vi.restoreAllMocks()`. */
export function restoreFs(): void {
  syncBuiltinESMExports();
}
