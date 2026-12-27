// The heading over one other window's folder: its repository and folder, each behind its own icon.
// When that window is open, the heading goes to it: on a click anywhere, or by its button from the keyboard.
import type { Strings } from '../view/strings';
import { el, showText } from './dom';
import type { ViewRecord, WindowGroup } from './protocol';

const SVG_NS = 'http://www.w3.org/2000/svg';
/** Drawn for this extension on a 16 px grid, as outlines in the text's colour. */
const REPO_ICON = 'M2.8 3a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0M2.8 13a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0'
  + 'M9.8 5.5a1.7 1.7 0 1 0 3.4 0a1.7 1.7 0 1 0-3.4 0M4.5 4.7v6.6M11.5 7.2c0 2.8-2.3 3.9-5.4 4.6';
const FOLDER_ICON = 'M1.5 3.5h4.5l1.5 2h7v7.5h-13z';
const GO_ICON = 'M6 3.5h6.5v6.5M12.5 3.5l-9 9';

/** One name with its icon; the icon says what the name is, to a screen reader and on hover. */
class Part {
  readonly element: HTMLElement;
  private readonly name = el('span', 'group-name');
  private readonly icon = document.createElementNS(SVG_NS, 'svg');
  private readonly label = document.createElementNS(SVG_NS, 'title');

  constructor(className: string, path: string) {
    this.element = el('span', className);
    this.icon.setAttribute('class', 'group-icon');
    this.icon.setAttribute('viewBox', '0 0 16 16');
    this.icon.setAttribute('role', 'img');
    const shape = document.createElementNS(SVG_NS, 'path');
    shape.setAttribute('d', path);
    this.icon.append(this.label, shape);
    this.element.append(this.icon, this.name);
  }

  update(name: string | undefined, kind: string): void {
    this.element.hidden = name === undefined;
    showText(this.name, name);
    // A name cut short in a narrow panel is read on hover.
    this.name.title = name ?? '';
    this.icon.setAttribute('aria-label', kind);
    if (this.label.textContent !== kind) this.label.textContent = kind;
  }
}

export class GroupHead {
  readonly element = el('div', 'group');
  private readonly repo = new Part('group-repo', REPO_ICON);
  private readonly slash = el('span', 'group-slash');
  private readonly folder = new Part('group-folder', FOLDER_ICON);
  private readonly count = el('span', 'group-count');
  /** The way to the window from the keyboard; its click reaches the heading's own handler. */
  private readonly go = el('button', 'group-go');
  private key: string | undefined;

  /** `onSwitch` gets the group's key when the user asks for its window. */
  constructor(readonly id: string, onSwitch?: (key: string) => void) {
    this.element.setAttribute('role', 'heading');
    this.element.setAttribute('aria-level', '2');
    this.slash.textContent = '/';
    this.go.type = 'button';
    this.go.hidden = true;
    const icon = document.createElementNS(SVG_NS, 'svg');
    icon.setAttribute('class', 'group-icon');
    icon.setAttribute('viewBox', '0 0 16 16');
    icon.setAttribute('aria-hidden', 'true');
    const shape = document.createElementNS(SVG_NS, 'path');
    shape.setAttribute('d', GO_ICON);
    icon.append(shape);
    this.go.append(icon);
    this.element.append(this.repo.element, this.slash, this.folder.element, this.count, this.go);
    this.element.addEventListener('click', () => {
      if (this.key !== undefined) onSwitch?.(this.key);
    });
  }

  update(group: WindowGroup, count: number, strings: Strings): void {
    this.repo.update(group.repo, strings['group.repo']);
    this.slash.hidden = group.repo === undefined;
    this.folder.update(group.folder, strings['group.folder']);
    showText(this.count, `· ${count}`);
    const reachable = group.reachable === true;
    this.key = reachable ? group.key : undefined;
    this.element.classList.toggle('reachable', reachable);
    this.go.hidden = !reachable;
    const label = strings['group.switch'];
    if (this.go.title !== label) this.go.title = label;
    if (this.go.getAttribute('aria-label') !== label) this.go.setAttribute('aria-label', label);
  }
}

/** One entry of a grouped list: a record (in its group, if it has one) or the heading of a group. */
export type Listed =
  | { id: string; record: ViewRecord; group?: string; head?: undefined }
  | { id: string; head: WindowGroup; count: number };

/**
 * `records` in their order, those of no group first; then each group that has one of them, under its
 * heading. Without groups, the records as they are.
 */
export function listed(records: ViewRecord[], groups: WindowGroup[] = []): Listed[] {
  const groupOf = new Map(groups.flatMap((group) => group.ids.map((id) => [id, group.key] as const)));
  const own: Listed[] = records.filter((r) => !groupOf.has(r.id)).map((record) => ({ id: record.id, record }));
  return own.concat(groups.flatMap((group): Listed[] => {
    const members = records.filter((r) => groupOf.get(r.id) === group.key);
    if (members.length === 0) return [];
    return [
      { id: `group:${group.key}`, head: group, count: members.length },
      ...members.map((record) => ({ id: record.id, record, group: group.key })),
    ];
  }));
}

/** Says on `element` which group it is in, so that a drag stays inside it. */
export function setGroup(element: HTMLElement, group: string | undefined): void {
  if (group === undefined) delete element.dataset.group;
  else element.dataset.group = group;
}
