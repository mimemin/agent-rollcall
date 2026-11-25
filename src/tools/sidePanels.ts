// Which side panel view containers this window shows, from what VS Code saved of its layout. Read only.
//
// The window has three parts that hold view containers: the primary side bar, the secondary side bar and the panel.
// Each shows one container at a time, or none while it is hidden. VS Code saves, per window, which containers each
// part holds, which one it shows, and whether it is hidden (docs/design/open-here.md, "Which panel is shown"). A
// tool's side panel session is open here only while its container is the one shown. The values hold ids only.
import { CLICK_GRACE_MS } from './openHere';
import { WindowStateWatch } from './windowState';

/** One part of the window, as saved: the keys of its containers, of the one it shows, and of its being hidden. */
interface PartKeys { containers: string; active: string; hidden: string; defaultActive?: string }

const PARTS: readonly PartKeys[] = [
  // VS Code leaves the key out while the side bar shows its default container, the Explorer.
  { containers: 'workbench.activity.viewletsWorkspaceState', active: 'workbench.sidebar.activeviewletid', hidden: 'workbench.sideBar.hidden', defaultActive: 'workbench.view.explorer' },
  { containers: 'workbench.auxiliarybar.viewContainersWorkspaceState', active: 'workbench.auxiliarybar.activepanelid', hidden: 'workbench.auxiliaryBar.hidden' },
  { containers: 'workbench.panel.viewContainersWorkspaceState', active: 'workbench.panelpart.activepanelid', hidden: 'workbench.panel.hidden' },
];

/** The keys this module reads from the window's state. */
export const SIDE_PANEL_KEYS: readonly string[] = PARTS.flatMap((part) => [part.containers, part.active, part.hidden]);

/** One part as saved: the containers it holds, the one it shows (undefined when not known), and whether it is hidden. */
export interface Part { containers: string[]; active?: string; hidden: boolean }

/** A view container's id as VS Code writes it; anything else is not taken for one. */
const CONTAINER_ID = /^[\w.~-]{1,200}$/;

function containersOf(text: string | undefined): string[] | undefined {
  if (text === undefined) return undefined;
  try {
    const list = JSON.parse(text) as unknown;
    if (!Array.isArray(list)) return undefined;
    return list.flatMap((item: unknown) => {
      const id = (item as { id?: unknown } | null)?.id;
      return typeof id === 'string' && CONTAINER_ID.test(id) ? [id] : [];
    });
  } catch {
    return undefined;
  }
}

/** The parts whose list of containers was saved; a part without one is not known and left out. */
export function savedParts(values: ReadonlyMap<string, string>): Part[] {
  return PARTS.flatMap((keys) => {
    const containers = containersOf(values.get(keys.containers));
    if (containers === undefined) return [];
    const saved = values.get(keys.active);
    const active = saved !== undefined && CONTAINER_ID.test(saved) ? saved : keys.defaultActive;
    return [{ containers, active, hidden: values.get(keys.hidden) === 'true' }];
  });
}

/** A side panel this extension just showed a session in: the containers it may be, and when (epoch ms). */
export interface PanelClick { containers: readonly string[]; at: number }

/**
 * Whether one of `containers` is shown: in a part that is not hidden, as the container that part shows. A click
 * that a save has not caught up with yet (`CLICK_GRACE_MS`, as in `openHere.ts`) shows its containers, and hides
 * the others of the parts they are in. Undefined when that is not known: no saved layout, or none of the containers
 * in a known part, or a part whose shown container was not saved.
 */
export function panelShown(
  parts: readonly Part[] | undefined, savedAt: number | undefined, containers: readonly string[], click?: PanelClick,
): boolean | undefined {
  if (parts === undefined || savedAt === undefined) return undefined;
  const clicked = click !== undefined && click.at + CLICK_GRACE_MS > savedAt ? click.containers : [];
  let known = false;
  for (const container of containers) {
    const part = parts.find((p) => p.containers.includes(container));
    if (part === undefined) continue;
    const clickedHere = clicked.filter((id) => part.containers.includes(id));
    if (clickedHere.length > 0) {
      if (clickedHere.includes(container)) return true;
      known = true;
      continue;
    }
    if (part.hidden) {
      known = true;
      continue;
    }
    if (part.active === undefined) continue;
    if (part.active === container) return true;
    known = true;
  }
  return known ? false : undefined;
}

/** What a tool asks of the window's side panels; see `SidePanels`. */
export interface PanelView {
  /** Whether one of the containers is shown; undefined when not known. Never throws. */
  shown(containers: readonly string[]): boolean | undefined;
  /** This extension just showed a session in one of the containers. Never throws. */
  noteShown(containers: readonly string[]): void;
}

/**
 * The window's side panels, shared by the tools: a click on one tool's card shows its panel, which hides another
 * tool's panel in the same part. VS Code writes the layout about once a minute, so the click counts until a save
 * catches up with it. `onChange` hears of a save that changed the layout or ended a click.
 */
export class SidePanels implements PanelView {
  private readonly watch: WindowStateWatch<Part[]>;
  private click: PanelClick | undefined;

  constructor(path: string | undefined, private readonly onChange: () => void, private readonly now: () => number = Date.now) {
    this.watch = new WindowStateWatch(path, SIDE_PANEL_KEYS, savedParts, (valueChanged) => this.saved(valueChanged));
  }

  start(): void {
    this.watch.start();
  }

  /** Reads the file again if it was written since; for tests and a caller that knows it changed. */
  check(): void {
    this.watch.check();
  }

  shown(containers: readonly string[]): boolean | undefined {
    const { value, writtenAt } = this.watch.snapshot();
    return panelShown(value, writtenAt, containers, this.click);
  }

  noteShown(containers: readonly string[]): void {
    this.click = { containers: [...containers], at: this.now() };
  }

  dispose(): void {
    this.watch.dispose();
  }

  private saved(valueChanged: boolean): void {
    const writtenAt = this.watch.snapshot().writtenAt;
    const ended = this.click !== undefined && (writtenAt === undefined || this.click.at + CLICK_GRACE_MS <= writtenAt);
    if (ended) this.click = undefined;
    if (valueChanged || ended) this.onChange();
  }
}
