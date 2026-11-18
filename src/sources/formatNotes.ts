// What a reader could not place in a tool's files: the kind of shape it expected and did not find, never
// the content. A tool's files are undocumented and move under its updates; a signal the states rest on
// that stops fitting must not fail silently. Pure; shared by every tool.

/** The kinds a tool's files held that its reader did not know, and the newest tool version seen in them. */
export interface FormatStatus {
  version?: string;
  /** Kind names, in the order they were first seen; empty for none. */
  unknown: string[];
}

/** Kinds kept per tool; a reader that reports more has lost its way, and the first ones say enough. */
export const MAX_FORMAT_KINDS = 20;

const DOTTED = /^\d+(\.\d+)*$/;

/** The newer of two version strings: dotted numbers compared part by part, anything else as text; undefined beats nothing. */
export function newerVersion(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  if (DOTTED.test(a) && DOTTED.test(b)) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
      const da = pa[i] ?? 0;
      const db = pb[i] ?? 0;
      if (da !== db) return da > db ? a : b;
    }
    return a;
  }
  return b > a ? b : a;
}

/** Collects, for one tool, the kinds its readers reported and the newest version seen. Nothing is ever forgotten. */
export class FormatNotes {
  private readonly kinds = new Set<string>();
  private version?: string;

  sawVersion(version: string | undefined): void {
    this.version = newerVersion(this.version, version);
  }

  add(kind: string): void {
    if (this.kinds.size < MAX_FORMAT_KINDS) this.kinds.add(kind);
  }

  /** What is known so far, or undefined while every shape fitted. */
  status(): FormatStatus | undefined {
    if (this.kinds.size === 0) return undefined;
    return { ...(this.version === undefined ? {} : { version: this.version }), unknown: [...this.kinds] };
  }

  /** One text per state, for change detection; empty while every shape fitted, so a version alone changes nothing. */
  key(): string {
    return this.kinds.size === 0 ? '' : JSON.stringify([this.version ?? null, [...this.kinds]]);
  }
}
