// The panel's UI text in English and Turkish. Pure; shared by the extension host and the webview.

const EN = {
  'view.title': 'Sessions',
  'state.working': 'Working',
  'state.waitingOnSubagents': 'Waiting on subagents',
  'state.waitingOnBackground': 'Waiting on background work',
  'state.waitingForYou': 'Waiting for you',
  'state.yourTurn': 'Your turn',
  'state.idle': 'Idle',
  'state.closed': 'Closed',
  'state.question': 'question',
  'subagents.count': '{0} subagents',
  'subagents.count.one': '1 subagent',
  'idle.count': '{0} idle sessions',
  'idle.count.one': '1 idle session',
  'action.open': 'Go to session',
  'action.copyName': 'Copy name',
  'action.copied': 'Copied',
  'action.markSeen': 'Mark as seen',
  'field.unknown': 'unknown',
  'empty.none': 'No live sessions.',
  'empty.noActive': 'No active sessions.',
  'empty.noHome': 'Claude Code data was not found on this machine.',
  'summary.needsYou': '{0} need you',
  'summary.needsYou.one': '1 needs you',
  'card.loading': 'Loading…',
  'card.dismiss': 'Remove this card',
  'tokens.partial': 'Subagents not counted yet',
  'viewMode.auto': 'Auto',
  'viewMode.cards': 'Cards',
  'viewMode.rows': 'Rows',
  'viewMode.placeholder': 'How the Sessions view lays out sessions',
  'open.notVsCodeSession': 'This session runs outside VS Code, so it cannot be opened from here.',
  'open.otherWindow': 'This session belongs to another VS Code window.',
  'open.extensionMissing': 'The Claude Code extension is not installed in this window.',
  'open.failed': 'Could not open the session "{0}".',
  'field.state': 'State',
  'field.name': 'Name',
  'field.location': 'Location',
  'field.model': 'Model',
  'field.tokens': 'Tokens',
  'field.context': 'Context',
  'field.input': 'Input',
  'field.output': 'Output',
  'field.cacheRead': 'Cache read',
  'field.cacheWrite': 'Cache write',
  'field.main': 'Main session',
  'field.subagents': 'Subagents',
  'field.tasks': 'Tasks',
  'preview.close': 'Close',
  'status.more': 'and {0} more',
  'status.openPanel': 'Open the Sessions panel',
  'status.aria.some': '{0} sessions need you',
  'status.aria.one': '1 session needs you',
  'status.aria.none': 'No session needs you',
  'status.active.some': '{0} active sessions',
  'status.active.one': '1 active session',
  'status.active.none': 'No active sessions',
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
  'state.closed': 'Kapalı',
  'state.question': 'soru',
  'subagents.count': '{0} alt ajan',
  'subagents.count.one': '1 alt ajan',
  'idle.count': '{0} boşta oturum',
  'idle.count.one': '1 boşta oturum',
  'action.open': 'Oturuma git',
  'action.copyName': 'Kimliği kopyala',
  'action.copied': 'Kopyalandı',
  'action.markSeen': 'Görüldü işaretle',
  'field.unknown': 'bilinmiyor',
  'empty.none': 'Açık oturum yok.',
  'empty.noActive': 'Etkin oturum yok.',
  'empty.noHome': 'Bu makinede Claude Code verisi bulunamadı.',
  'summary.needsYou': '{0} oturum sizi bekliyor',
  'summary.needsYou.one': '1 oturum sizi bekliyor',
  'card.loading': 'Yükleniyor…',
  'card.dismiss': 'Bu kartı kaldır',
  'tokens.partial': 'Alt ajanlar henüz sayılmadı',
  'viewMode.auto': 'Otomatik',
  'viewMode.cards': 'Kartlar',
  'viewMode.rows': 'Satırlar',
  'viewMode.placeholder': 'Oturumlar görünümünün düzeni',
  'open.notVsCodeSession': 'Bu oturum VS Code dışında çalışıyor; buradan açılamaz.',
  'open.otherWindow': 'Bu oturum başka bir VS Code penceresine ait.',
  'open.extensionMissing': 'Claude Code eklentisi bu pencerede kurulu değil.',
  'open.failed': '"{0}" oturumu açılamadı.',
  'field.state': 'Durum',
  'field.name': 'Kimlik',
  'field.location': 'Çalışma yeri',
  'field.model': 'Model',
  'field.tokens': 'Token',
  'field.context': 'Bağlam',
  'field.input': 'Girdi',
  'field.output': 'Çıktı',
  'field.cacheRead': 'Önbellek okuma',
  'field.cacheWrite': 'Önbellek yazma',
  'field.main': 'Ana oturum',
  'field.subagents': 'Alt ajanlar',
  'field.tasks': 'Görevler',
  'preview.close': 'Kapat',
  'status.more': 've {0} tane daha',
  'status.openPanel': 'Oturumlar panelini aç',
  'status.aria.some': '{0} oturum sizi bekliyor',
  'status.aria.one': '1 oturum sizi bekliyor',
  'status.aria.none': 'Sizi bekleyen oturum yok',
  'status.active.some': '{0} etkin oturum',
  'status.active.one': '1 etkin oturum',
  'status.active.none': 'Etkin oturum yok',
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
export function fillCount(strings: Strings, key: 'subagents.count' | 'idle.count' | 'summary.needsYou', count: number): string {
  return count === 1 ? strings[`${key}.one`] : fill(strings[key], count);
}
