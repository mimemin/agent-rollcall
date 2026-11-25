// Invented lines moved to the last minutes: a tool reads them against the real clock, which a stale line fails.

/** `jsonl` with every ISO time in it moved by the same amount, so that the earliest falls `ago` ms before now. */
export function movedToNow(jsonl: string, ago = 60_000): string {
  const times = [...jsonl.matchAll(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g)].map((m) => Date.parse(m[1] ?? ''));
  const shift = Date.now() - ago - Math.min(...times);
  return jsonl.replace(/"(\d{4}-\d\d-\d\dT[\d:.]+Z)"/g, (_, time: string) => JSON.stringify(new Date(Date.parse(time) + shift).toISOString()));
}

/** A workspace memento backed by `map`, as the extension context has it. */
export const workspaceStateOf = (map: Map<string, unknown>) => ({
  get: (key: string) => map.get(key),
  update: (key: string, value: unknown) => {
    map.set(key, value);
    return Promise.resolve();
  },
});
