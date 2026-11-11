import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';

/** Hosts the Sessions webview in the bottom panel. */
export class SessionsViewProvider implements vscode.WebviewViewProvider {
  static readonly viewId = 'agentRollcall.sessions';

  constructor(private readonly extensionUri: vscode.Uri) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const dist = vscode.Uri.joinPath(this.extensionUri, 'dist');
    view.webview.options = { enableScripts: true, localResourceRoots: [dist] };
    view.webview.html = this.html(view.webview, dist);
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
<main id="app"></main>
<script nonce="${nonce}" src="${scriptUri.toString()}"></script>
</body>
</html>`;
  }
}
