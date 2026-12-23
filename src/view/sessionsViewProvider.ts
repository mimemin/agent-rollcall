import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { parseWebviewMessage, type HostMessage, type ViewModel, type WebviewMessage } from '../webview/protocol';
import { fillCount } from './strings';
import { needsYouCount } from './viewModel';

/** What the view needs from the extension: the current model, and somewhere to send the webview's messages. */
export interface SessionsViewHost {
  model(): ViewModel;
  onMessage(message: WebviewMessage): void;
}

/** Hosts the Sessions webview in the bottom panel. Posts a model only while the view is resolved and visible. */
export class SessionsViewProvider implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'agentRollcall.sessions';

  private view?: vscode.WebviewView;
  private viewListeners: vscode.Disposable[] = [];

  constructor(private readonly extensionUri: vscode.Uri, private readonly host: SessionsViewHost) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.releaseView();
    this.view = view;
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
    view.webview.options = { enableScripts: true, localResourceRoots: [dist] };
    view.webview.html = this.html(view.webview, dist);
    this.viewListeners.push(
      view.webview.onDidReceiveMessage((raw: unknown) => {
        const message = parseWebviewMessage(raw);
        if (message === undefined) return;
        if (message.type === 'ready') this.update();
        this.host.onMessage(message);
      }),
      view.onDidDispose(() => {
        if (this.view === view) this.releaseView();
      }),
    );
    this.update();
  }

  /** Sends the current model and sets the badge; does nothing while the view is not resolved. */
  update(): void {
    const view = this.view;
    if (view === undefined) return;
    const model = this.host.model();
    // Another window's sessions, listed on request, are not this window's to count.
    const waiting = needsYouCount(model.records) - (model.others?.shown === true ? model.others.needsYou : 0);
    // A webview view's badge can only be set once VS Code has resolved the view, that is once the user
    // has opened the panel in this window. Until then the status bar item is the signal; the view is
    // never opened to make the badge appear.
    view.badge = waiting > 0 ? { value: waiting, tooltip: fillCount(model.strings, 'summary.needsYou', waiting) } : undefined;
    // A hidden view has no page (retainContextWhenHidden is off); it asks again with `ready` when shown.
    if (!view.visible) return;
    const message: HostMessage = { type: 'model', model };
    void view.webview.postMessage(message);
  }

  dispose(): void {
    this.releaseView();
  }

  private releaseView(): void {
    for (const listener of this.viewListeners) listener.dispose();
    this.viewListeners = [];
    this.view = undefined;
  }

  private html(webview: vscode.Webview, dist: vscode.Uri): string {
    const nonce = randomBytes(16).toString('base64');
    const cspSource = webview.cspSource;
    const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.css'));
    const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(dist, 'webview.js'));
    const csp = `default-src 'none'; style-src ${cspSource}; script-src 'nonce-${nonce}'; img-src ${cspSource};`;
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${styleUri.toString()}">
</head>
<body>
<main class="app"></main>
<script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}
