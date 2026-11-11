// Webview entry: receives models from the host, draws them, and keeps the ages ticking between models.
// The hover preview and card reordering are attached once; they follow the cards of every model.
import { attachPreview } from './preview';
import type { HostMessage, ViewModel, WebviewMessage } from './protocol';
import { readUiState, renderApp, tickAges, type UiStateStore } from './render';
import { attachReorder } from './reorder';

interface VsCodeApi {
  postMessage(message: WebviewMessage): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/** How often the ages on the chips are rewritten between models. */
const AGE_TICK_MS = 1_000;

const vscode = acquireVsCodeApi();
const root = document.querySelector<HTMLElement>('.app') ?? document.body;
const ui: UiStateStore = {
  load: () => readUiState(vscode.getState()),
  save: (state) => vscode.setState(state),
};
const post = (message: WebviewMessage): void => vscode.postMessage(message);

let model: ViewModel | undefined;

const preview = attachPreview(root, (id) => model?.records.find((r) => r.id === id), () => model, post);
attachReorder(root, post);

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data as Partial<HostMessage> | null;
  if (message?.type !== 'model' || typeof message.model !== 'object' || message.model === null) return;
  model = message.model;
  renderApp(root, model, post, ui);
  preview.update();
});

setInterval(() => {
  if (model !== undefined) tickAges(root, Date.now(), model.locale);
}, AGE_TICK_MS);

post({ type: 'ready' });
