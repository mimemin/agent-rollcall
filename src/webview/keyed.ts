// Keyed list updates: a node lives as long as its id is in the list, so focus and hover survive a new model.

export interface Keyed { readonly id: string; readonly element: HTMLElement }

/**
 * Makes the children of `container` the views of `items`, in that order: views of ids no longer
 * listed are removed, new ids get a view from `create`, every view is updated, and a node is moved
 * only when it is out of place. A later duplicate id is skipped. Focus inside `container` survives.
 */
export function syncList<T extends { id: string }, V extends Keyed>(
  container: HTMLElement,
  views: Map<string, V>,
  items: T[],
  create: (item: T) => V,
  update: (view: V, item: T) => void,
): void {
  const focused = document.activeElement;
  const wanted = new Set<string>();
  const unique = items.filter((item) => !wanted.has(item.id) && wanted.add(item.id) !== undefined);
  for (const [id, view] of views) {
    if (wanted.has(id)) continue;
    view.element.remove();
    views.delete(id);
  }
  unique.forEach((item, index) => {
    let view = views.get(item.id);
    if (view === undefined) {
      view = create(item);
      views.set(item.id, view);
    }
    update(view, item);
    const at = container.children.item(index);
    if (at !== view.element) container.insertBefore(view.element, at);
  });
  // Moving a focused node blurs it in a browser (the focus falls to the body): give the focus back.
  // A focus that an update moved on purpose, to another node, stays where it was put.
  const lost = document.activeElement === null || document.activeElement === document.body;
  if (focused instanceof HTMLElement && lost && focused.isConnected && container.contains(focused)) {
    focused.focus({ preventScroll: true });
  }
}
