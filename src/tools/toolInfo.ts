// What the extension knows about one AI tool: its name, its logo and what its sessions carry. Pure; no VS Code API.

export interface ToolInfo {
  /** The `source` of the tool's records, and so the part of each record's id before the colon. */
  readonly id: string;
  /** The product's name as its maker writes it; never translated. */
  readonly name: string;
  /** A single-path drawing on a 24×24 grid, and the colour it is drawn in (#RRGGBB). */
  readonly logo: { readonly path: string; readonly colour: string };
  /** Whether the tool's sessions carry a peer name. */
  readonly peerNames: boolean;
  /** Whether the tool's sessions have subagents whose tokens are counted apart. */
  readonly subagents: boolean;
  /** A model id as a card shows it; left out when the id is shown as it is. */
  readonly shortModel?: (model: string) => string;
}
