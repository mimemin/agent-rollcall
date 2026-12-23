// The enabled tools seen as one: their records together, whether they are loaded, which of them a record belongs to.
// Pure; no VS Code API. A tool whose records or status cannot be read counts as having no records, loaded, and no home,
// and a record whose tool cannot say whether it opens cannot be opened, so one broken tool never hides the others.
import type { SessionRecord } from '../model/sessionRecord';
import type { Strings } from '../view/strings';
import type { OpenCheck, Tool, ToolStatus } from './tool';

/** What a tool that cannot be read counts as. */
const UNREADABLE: ToolStatus = { homeFound: false, loaded: true };
/** A record that cannot be opened, with no reason to give. */
const NO_OPEN: OpenCheck = { canOpen: false, reason: '' };

export class ToolSet {
  constructor(readonly tools: readonly Tool[]) {}

  /** The tools' records, in the tools' order. */
  records(): SessionRecord[] {
    return this.tools.flatMap(recordsOf);
  }

  /** The record with `recordId` and the tool that holds it. */
  find(recordId: string): { record: SessionRecord; tool: Tool } | undefined {
    for (const tool of this.tools) {
      const record = recordsOf(tool).find((r) => r.id === recordId);
      if (record !== undefined) return { record, tool };
    }
    return undefined;
  }

  /** The tool whose id is the record's source. */
  toolOf(record: Pick<SessionRecord, 'source'>): Tool | undefined {
    return this.tools.find((tool) => tool.info.id === record.source);
  }

  /** What the record's tool says; a record no tool owns, or whose tool cannot tell, cannot be opened, with no reason to give. */
  checkCanOpen(record: SessionRecord, strings: Strings): OpenCheck {
    const tool = this.toolOf(record);
    if (tool === undefined) return NO_OPEN;
    try {
      return tool.checkCanOpen(record, strings);
    } catch {
      return NO_OPEN;
    }
  }

  /** What the record's tool says; a record no tool owns, or whose tool cannot tell, is not known to be open here. */
  isOpenHere(record: SessionRecord): boolean {
    try {
      return this.toolOf(record)?.isOpenHere(record) === true;
    } catch {
      return false;
    }
  }

  /** True with no tools, as soon as any tool has a record, or once every tool finished its first read. */
  loaded(): boolean {
    return this.tools.some((tool) => recordsOf(tool).length > 0) || this.tools.every((tool) => statusOf(tool).loaded);
  }

  /** Whether every tool finished its first read; true with no tools. */
  settled(): boolean {
    return this.tools.every((tool) => statusOf(tool).loaded);
  }

  /** Whether any tool found its data folder. */
  homeFound(): boolean {
    return this.tools.some((tool) => statusOf(tool).homeFound);
  }

  /** The tools whose files held a shape their reader did not know: name, newest version seen and the kinds. */
  formatIssues(): { id: string; name: string; version?: string; unknown: string[] }[] {
    return this.tools.flatMap((tool) => {
      const format = statusOf(tool).format;
      if (format === undefined || !Array.isArray(format.unknown) || format.unknown.length === 0) return [];
      const version = typeof format.version === 'string' ? { version: format.version } : {};
      return [{ id: tool.info.id, name: tool.info.name, ...version, unknown: [...format.unknown] }];
    });
  }

  /** Each tool's name, in the tools' order. */
  names(): string[] {
    return this.tools.map((tool) => tool.info.name);
  }

  /** The id of each tool with a session that runs (a record that is not closed). */
  liveSources(): string[] {
    return this.tools.filter((tool) => recordsOf(tool).some((r) => r.state !== 'closed')).map((tool) => tool.info.id);
  }
}

function recordsOf(tool: Tool): SessionRecord[] {
  try {
    return tool.getRecords();
  } catch {
    return [];
  }
}

function statusOf(tool: Tool): ToolStatus {
  try {
    return tool.status();
  } catch {
    return UNREADABLE;
  }
}
