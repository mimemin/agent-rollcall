import { describe, expect, it } from 'vitest';
import { fill, fillCount, getStrings } from '../../src/view/strings';

/** The copy pinned by the design, English and Turkish. */
const PINNED: [string, string, string][] = [
  ['view.title', 'Sessions', 'Oturumlar'],
  ['state.working', 'Working', 'Çalışıyor'],
  ['state.waitingOnSubagents', 'Waiting on subagents', 'Alt ajan bekliyor'],
  ['state.waitingOnBackground', 'Waiting on background work', 'Arka plan işi bekliyor'],
  ['state.waitingForYou', 'Waiting for you', 'Sizi bekliyor'],
  ['state.yourTurn', 'Your turn', 'Sıra sizde'],
  ['state.idle', 'Idle', 'Boşta'],
  ['state.closed', 'Closed', 'Kapalı'],
  ['card.dismiss', 'Remove this card', 'Bu kartı kaldır'],
  ['state.question', 'question', 'soru'],
  ['subagents.count', '{0} subagents', '{0} alt ajan'],
  ['idle.count', '{0} idle sessions', '{0} boşta oturum'],
  ['idle.count.one', '1 idle session', '1 boşta oturum'],
  ['subagents.count.one', '1 subagent', '1 alt ajan'],
  ['action.open', 'Go to session', 'Oturuma git'],
  ['action.openSidebar', 'Open {0}', '{0} yan panelini aç'],
  ['action.copyName', 'Copy name', 'Kimliği kopyala'],
  ['action.copied', 'Copied', 'Kopyalandı'],
  ['action.markSeen', 'Mark as seen', 'Görüldü işaretle'],
  ['field.unknown', 'unknown', 'bilinmiyor'],
  ['empty.none', 'No live sessions.', 'Açık oturum yok.'],
  ['empty.noActive', 'No active sessions.', 'Etkin oturum yok.'],
  ['empty.noneHere', 'No live sessions in this window.', 'Bu pencerede açık oturum yok.'],
  ['others.count', '{0} sessions in other windows', 'Diğer pencerelerde {0} oturum'],
  ['others.count.one', '1 session in another window', 'Diğer pencerelerde 1 oturum'],
  ['others.show', 'Show', 'Göster'],
  ['others.shown', 'Showing the sessions of every window', 'Bütün pencerelerin oturumları gösteriliyor'],
  ['others.hide', 'This window only', 'Yalnız bu pencere'],
  ['group.repo', 'Repository', 'Repo'],
  ['closed.count', '{0} closed sessions', '{0} kapalı oturum'],
  ['closed.count.one', '1 closed session', '1 kapalı oturum'],
  ['closed.removeAll', 'Remove all', 'Tümünü kaldır'],
  ['closed.remove', 'Remove from the list', 'Listeden kaldır'],
  ['group.folder', 'Folder', 'Klasör'],
  ['empty.noHome', '{0} data was not found on this machine.', 'Bu makinede {0} verisi bulunamadı.'],
  ['empty.noTools', 'Every tool is switched off in the Agent Rollcall settings.', 'Agent Rollcall ayarlarında bütün araçlar kapalı.'],
  ['summary.needsYou', '{0} need you', '{0} oturum sizi bekliyor'],
  ['summary.needsYou.one', '1 needs you', '1 oturum sizi bekliyor'],
  ['card.loading', 'Loading…', 'Yükleniyor…'],
  ['tokens.partial', 'Subagents not counted yet', 'Alt ajanlar henüz sayılmadı'],
  ['open.notVsCodeSession', 'This session runs outside VS Code, so it cannot be opened from here.', 'Bu oturum VS Code dışında çalışıyor; buradan açılamaz.'],
  ['open.otherWindow', 'This session belongs to another VS Code window.', 'Bu oturum başka bir VS Code penceresine ait.'],
  ['open.extensionMissing', 'The {0} extension is not installed in this window.', '{0} eklentisi bu pencerede kurulu değil.'],
  ['open.failed', 'Could not open the session "{0}".', '"{0}" oturumu açılamadı.'],
  ['open.askLocation', 'Claude Code is set to open sessions in editor tabs, and this window has no session tab. Open this session in the side bar instead? That changes the Claude Code setting "Preferred Location" to Sidebar.', 'Claude Code oturumları editör sekmesinde açacak şekilde ayarlı ve bu pencerede oturum sekmesi yok. Bu oturum yan panelde açılsın mı? Bu seçim Claude Code ayarlarındaki "Preferred Location" değerini Sidebar yapar.'],
  ['open.inSidebar', 'Open in Side Bar', 'Yan panelde aç'],
  ['open.inTab', 'Open in a Tab', 'Sekmede aç'],
  ['jobs.label', 'Background', 'Arka plan'],
  ['field.jobs', 'Background commands', 'Arka plan işleri'],
  ['job.running', 'running', 'çalışıyor'],
  ['job.done', 'done', 'bitti'],
  ['job.failed', 'failed', 'hata verdi'],
  ['job.stopped', 'stopped', 'durduruldu'],
  ['job.unnamed', 'Command', 'Komut'],
  ['field.state', 'State', 'Durum'],
  ['field.name', 'Name', 'Kimlik'],
  ['field.location', 'Location', 'Çalışma yeri'],
  ['field.model', 'Model', 'Model'],
  ['field.tokens', 'Tokens', 'Token'],
  ['field.context', 'Context', 'Bağlam'],
  ['field.input', 'Input', 'Girdi'],
  ['field.output', 'Output', 'Çıktı'],
  ['field.cacheRead', 'Cache read', 'Önbellek okuma'],
  ['field.cacheWrite', 'Cache write', 'Önbellek yazma'],
  ['field.main', 'Main session', 'Ana oturum'],
  ['field.subagents', 'Subagents', 'Alt ajanlar'],
  ['field.tasks', 'Tasks', 'Görevler'],
  ['preview.close', 'Close', 'Kapat'],
  ['state.unanswered', 'Unanswered question', 'Soru yanıtsız'],
  ['card.setAside', 'Move to idle', 'Boşa al'],
  ['status.more', 'and {0} more', 've {0} tane daha'],
  ['status.openPanel', 'Open the Sessions panel', 'Oturumlar panelini aç'],
  ['status.aria.some', '{0} sessions need you', '{0} oturum sizi bekliyor'],
  ['status.aria.one', '1 session needs you', '1 oturum sizi bekliyor'],
  ['status.aria.none', 'No session needs you', 'Sizi bekleyen oturum yok'],
  ['status.active.some', '{0} active sessions', '{0} etkin oturum'],
  ['status.active.one', '1 active session', '1 etkin oturum'],
  ['status.active.none', 'No active sessions', 'Etkin oturum yok'],
];

describe('strings', () => {
  it('has a Turkish text for every English one', () => {
    expect(Object.keys(getStrings('tr')).sort()).toEqual(Object.keys(getStrings('en')).sort());
    expect(getStrings('tr')['state.yourTurn']).toBe('Sıra sizde');
  });

  it('keeps the pinned copy in both languages', () => {
    const en = getStrings('en') as Record<string, string>;
    const tr = getStrings('tr') as Record<string, string>;

    for (const [key, english, turkish] of PINNED) {
      expect(en[key], key).toBe(english);
      expect(tr[key], key).toBe(turkish);
    }
  });

  it('has no empty text', () => {
    for (const strings of [getStrings('en'), getStrings('tr')]) {
      expect(Object.entries(strings).filter(([, text]) => text.trim() === '')).toEqual([]);
    }
  });

  it('picks Turkish for every tr locale and English for anything else', () => {
    expect(getStrings('tr-TR')['state.idle']).toBe('Boşta');
    expect(getStrings('TR')['state.idle']).toBe('Boşta');
    expect(getStrings('en-US')['state.idle']).toBe('Idle');
    expect(getStrings('de')['state.idle']).toBe('Idle');
    expect(getStrings('')['state.idle']).toBe('Idle');
  });

  it('says the badge count in the singular for one session', () => {
    expect(fillCount(getStrings('en'), 'summary.needsYou', 1)).toBe('1 needs you');
    expect(fillCount(getStrings('en'), 'summary.needsYou', 2)).toBe('2 need you');
    expect(fillCount(getStrings('tr'), 'summary.needsYou', 1)).toBe('1 oturum sizi bekliyor');
  });

  it('fills numbered placeholders', () => {
    expect(fill('{0} idle sessions', 3)).toBe('3 idle sessions');
    expect(fill('{0} of {1}', 'a', 'b')).toBe('a of b');
    expect(fill('{1} stays', 'a')).toBe('{1} stays');
  });
});
