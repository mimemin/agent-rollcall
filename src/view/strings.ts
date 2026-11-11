// The panel's UI text in English and Turkish. Pure; shared by the extension host and the webview.

const EN = {
  'view.title': 'Sessions',
  'state.working': 'Working',
  'state.waitingOnSubagents': 'Waiting on subagents',
  'state.waitingOnBackground': 'Waiting on background work',
  'state.waitingForYou': 'Waiting for you',
  'state.yourTurn': 'Your turn',
  'state.idle': 'Idle',
  'state.question': 'question',
  'subagents.count': '{0} subagents',
  'subagents.count.one': '1 subagent',
  'idle.count': '{0} idle sessions',
  'idle.count.one': '1 idle session',
  'action.open': 'Go to session',
  'action.copyName': 'Copy name',
  'action.markSeen': 'Mark as seen',
  'field.unknown': 'unknown',
  'empty.none': 'No live sessions.',
  'empty.noHome': 'Claude Code data was not found on this machine.',
  'summary.needsYou': '{0} need you',
  'card.loading': 'Loading…',
  'tokens.partial': 'Subagents not counted yet',
  'viewMode.auto': 'Auto',
  'viewMode.cards': 'Cards',
  'viewMode.rows': 'Rows',
  'viewMode.placeholder': 'How the Sessions view lays out sessions',
} as const;

export type StringKey = keyof typeof EN;
export type Strings = Record<StringKey, string>;

const TR: Strings = {
  'view.title': 'Oturumlar',
  'state.working': 'Çalışıyor',
  'state.waitingOnSubagents': 'Alt ajan bekliyor',
  'state.waitingOnBackground': 'Arka plan işi bekliyor',
  'state.waitingForYou': 'Sizi bekliyor',
  'state.yourTurn': 'Sıra sizde',
  'state.idle': 'Boşta',
  'state.question': 'soru',
  'subagents.count': '{0} alt ajan',
  'subagents.count.one': '1 alt ajan',
  'idle.count': '{0} boşta oturum',
  'idle.count.one': '1 boşta oturum',
  'action.open': 'Oturuma git',
  'action.copyName': 'Kimliği kopyala',
  'action.markSeen': 'Görüldü işaretle',
  'field.unknown': 'bilinmiyor',
  'empty.none': 'Açık oturum yok.',
  'empty.noHome': 'Bu makinede Claude Code verisi bulunamadı.',
  'summary.needsYou': '{0} oturum sizi bekliyor',
  'card.loading': 'Yükleniyor…',
  'tokens.partial': 'Alt ajanlar henüz sayılmadı',
  'viewMode.auto': 'Otomatik',
  'viewMode.cards': 'Kartlar',
  'viewMode.rows': 'Satırlar',
  'viewMode.placeholder': 'Oturumlar görünümünün düzeni',
};

/** Turkish for every locale starting with 'tr' ('tr', 'tr-TR'), English for anything else. Returns a copy. */
export function getStrings(locale: string): Strings {
  return { ...(locale.toLowerCase().startsWith('tr') ? TR : EN) };
}

/** `template` with `{0}`, `{1}`, … replaced by `values`; a placeholder without a value stays as it is. */
export function fill(template: string, ...values: (string | number)[]): string {
  return template.replace(/\{(\d+)\}/g, (whole, index: string) => {
    const value = values[Number(index)];
    return value === undefined ? whole : String(value);
  });
}

/** The text for `count` things: the `.one` form for exactly 1, the `{0}` form for every other count. */
export function fillCount(strings: Strings, key: 'subagents.count' | 'idle.count', count: number): string {
  return count === 1 ? strings[`${key}.one`] : fill(strings[key], count);
}
