// Small DOM helpers for the webview. Text only ever enters the page through `textContent`.

let lastId = 0;

/** An element id unique within this page, made from a counter: never from record text. */
export function uniqueId(prefix: string): string {
  lastId += 1;
  return `${prefix}-${lastId}`;
}

/** A new element with the given classes. */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = ''): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className) element.className = className;
  return element;
}

/** Sets `text` and shows the element, or clears and hides it when `text` is undefined or empty. */
export function showText(element: HTMLElement, text: string | undefined): void {
  const shown = text !== undefined && text !== '';
  if (element.textContent !== (shown ? text : '')) element.textContent = shown ? text : '';
  element.hidden = !shown;
}

/** Sets an attribute when `value` is given and removes it otherwise; skips writes that change nothing. */
export function setAttr(element: HTMLElement, name: string, value: string | undefined): void {
  if (value === undefined) {
    if (element.hasAttribute(name)) element.removeAttribute(name);
  } else if (element.getAttribute(name) !== value) {
    element.setAttribute(name, value);
  }
}

/** Calls `activate` on a click and on Enter that reach `element` itself, not one of its controls. */
export function onActivate(element: HTMLElement, activate: () => void): void {
  element.addEventListener('click', (event) => {
    const control = event.target instanceof Element ? event.target.closest('button') : null;
    if (control !== null && control !== element) return;
    activate();
  });
  element.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.target !== element) return;
    event.preventDefault();
    activate();
  });
}
