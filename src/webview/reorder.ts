// Reordering cards: HTML5 drag and drop with the mouse, Alt+Arrow keys on a focused card.
// The cards move in the page at once and the host is told the new card order; its next model
// confirms it. Cards never move by themselves: only these two gestures reorder. Idle rows are not cards.
import type { WebviewMessage } from './protocol';

const CARD = '[data-card]';
/** The data type a card drag carries; never text, so a drop elsewhere inserts nothing. */
const DRAG_TYPE = 'application/x-agent-rollcall-card';

const MOVES: Record<string, -1 | 1> = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 };

/** The card `target` is in, if it is one of `root`'s. */
function cardOf(root: HTMLElement, target: EventTarget | null): HTMLElement | undefined {
  const card = target instanceof Element ? target.closest<HTMLElement>(CARD) : null;
  return card !== null && root.contains(card) ? card : undefined;
}

/** The cards in the order they are shown; every card lives in the same list. */
const cardsIn = (root: HTMLElement): HTMLElement[] => [...root.querySelectorAll<HTMLElement>(CARD)];

/** The cards `card` can move among: those under its heading, or those under none. */
const peersOf = (root: HTMLElement, card: HTMLElement): HTMLElement[] =>
  cardsIn(root).filter((other) => other.dataset.group === card.dataset.group);

const idsOf = (cards: HTMLElement[]): string[] => cards.flatMap((card) => (card.dataset.id ? [card.dataset.id] : []));

/**
 * Lets the user reorder the cards under `root` and posts `{ type: 'reorder', ids }` with the new
 * order of the cards of the moved card's group (all of them when the list is not grouped). A drop on the
 * dragged card itself, or a drag that ends anywhere but on another card of its group, posts nothing. Listeners sit on `root`, so cards added by later models take part.
 */
export function attachReorder(root: HTMLElement, post: (m: WebviewMessage) => void): void {
  /** The id of the card being dragged; looked up again on drop, as a model may replace the list meanwhile. */
  let draggedId: string | undefined;
  let target: HTMLElement | undefined;

  const dragged = (): HTMLElement | undefined => cardsIn(root).find((card) => card.dataset.id === draggedId);

  const setTarget = (card: HTMLElement | undefined): void => {
    if (target === card) return;
    target?.classList.remove('drop-target');
    target = card;
    target?.classList.add('drop-target');
  };

  const finish = (): void => {
    setTarget(undefined);
    for (const card of root.querySelectorAll('.dragging')) card.classList.remove('dragging');
    draggedId = undefined;
  };

  /** Moves `card` to `index` among its peers, keeps its focus and posts their new order. */
  const moveTo = (card: HTMLElement, index: number): void => {
    const cards = peersOf(root, card);
    const from = cards.indexOf(card);
    if (from < 0 || index === from || index < 0 || index >= cards.length) return;
    const focused = document.activeElement === card;
    const others = cards.filter((c) => c !== card);
    const before = others[index];
    if (before === undefined) others[others.length - 1]?.after(card);
    else before.before(card);
    if (focused && document.activeElement !== card) card.focus({ preventScroll: true });
    post({ type: 'reorder', ids: idsOf(peersOf(root, card)) });
  };

  root.addEventListener('dragstart', (event: DragEvent) => {
    const card = cardOf(root, event.target);
    if (card === undefined || card !== event.target || !card.dataset.id) return;
    draggedId = card.dataset.id;
    card.classList.add('dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData(DRAG_TYPE, '');
    }
  });

  /** The card a drag event is over, when it is a valid place to drop the dragged card. */
  const dropCard = (event: DragEvent): HTMLElement | undefined => {
    if (draggedId === undefined) return undefined;
    const card = cardOf(root, event.target);
    const moving = dragged();
    if (card === undefined || moving === undefined || card === moving) return undefined;
    return card.dataset.group === moving.dataset.group ? card : undefined;
  };

  const over = (event: DragEvent): void => {
    const card = dropCard(event);
    setTarget(card);
    if (card === undefined) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  };
  root.addEventListener('dragenter', over);
  root.addEventListener('dragover', over);

  root.addEventListener('dragleave', (event: DragEvent) => {
    if (target !== undefined && !(event.relatedTarget instanceof Node && target.contains(event.relatedTarget))) setTarget(undefined);
  });

  root.addEventListener('drop', (event: DragEvent) => {
    const card = dropCard(event);
    const moving = dragged();
    if (card === undefined || moving === undefined) {
      finish();
      return;
    }
    event.preventDefault();
    // The dragged card takes the place of the card it is dropped on.
    const cards = peersOf(root, moving);
    moveTo(moving, cards.indexOf(card));
    finish();
  });

  root.addEventListener('dragend', finish);

  root.addEventListener('keydown', (event: KeyboardEvent) => {
    const step = MOVES[event.key];
    if (step === undefined || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const card = cardOf(root, event.target);
    if (card === undefined || card !== event.target) return;
    // Handled here: the workbench must not also take Alt+Arrow as "go back" or "go forward".
    event.preventDefault();
    event.stopPropagation();
    moveTo(card, peersOf(root, card).indexOf(card) + step);
  });
}
