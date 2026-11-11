import * as vscode from 'vscode';
import { SessionsViewProvider } from './view/sessionsViewProvider';

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SessionsViewProvider.viewId, new SessionsViewProvider(context.extensionUri)),
    vscode.commands.registerCommand('agentRollcall.focus', () =>
      vscode.commands.executeCommand(`${SessionsViewProvider.viewId}.focus`),
    ),
  );
}

export function deactivate(): void {}
