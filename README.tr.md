# Agent Rollcall

[English](README.md) · **Türkçe**

Açık Claude Code, Codex ve GitHub Copilot oturumlarınızı VS Code'un alt panelinde kartlar olarak görün: her biri ne yapıyor, hangileri sizi bekliyor. Her pencere kendi oturumlarını listeler.

[![CI](https://github.com/mimemin/agent-rollcall/actions/workflows/ci.yml/badge.svg)](https://github.com/mimemin/agent-rollcall/actions/workflows/ci.yml)
[![Son sürüm](https://img.shields.io/github/v/release/mimemin/agent-rollcall?include_prereleases&sort=semver)](https://github.com/mimemin/agent-rollcall/releases)
[![Lisans: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![Uydurma verilerle Oturumlar paneli: bu pencerenin Claude Code ve Codex oturum kartları, diğer pencerelerinkiler klasör başlıkları altında, kapalı ve boşta oturumlar için katlanmış satırlar](docs/images/hero.png)

*Uydurma örnek veri; VS Code dışında, temsili koyu tema renkleriyle çizildi. Burada **Göster** açık, bu yüzden diğer pencerelerin oturumları bu pencereninkilerin ardından geliyor. Klasör adının yanındaki ok o klasörün penceresine gider. Resimdeki panel İngilizce.*

![Durum çubuğunda sekme olarak üç pencere: bu pencere olan webshop, docs-site ve bekleyen bir oturumu olan webshop-api](docs/images/window-tabs.png)

*Açık pencereler durum çubuğunda sekme olarak, aynı yolla çizildi. Dolu nokta bu penceredir; sayı, başka bir pencerede sizi bekleyen oturumları sayar.*

## Neden

Birkaç yapay zekâ kodlama oturumu açıkken hangisinin hâlâ çalıştığını, hangisinin izin beklediğini, hangisinin
bittiğini öğrenmek için hepsine tek tek bakmanız gerekir. Agent Rollcall; Claude Code, OpenAI Codex ve GitHub
Copilot'un makinenizde tuttuğu dosyaları okur ve hiçbirini açmadan hepsini tek görünümde gösterir.

## Özellikler

- **Durumu bir bakışta görün.** Meşgul her oturum için bir kart: ne yaptığı ya da neyi beklediği, son mesajının sonu,
  plan ilerlemesi, dal, model ve token sayısı.
- **Size ihtiyaç olduğunda bilin.** Durum çubuğundaki öğe ve bir rozet, sizi bekleyen oturumları sayar.
- **Her pencere kendi oturumlarını gösterir.** Her VS Code penceresi kendi klasörlerinin oturumlarını listeler. Tek bir
  satır diğerlerini sayar; **Göster** onları repo ve klasöre göre gruplayarak listeler.
- **Oturuma gidin.** Bir karta tıklayınca sekmesine, terminaline ya da yan paneline gidersiniz.
- **Penceresine gidin.** Başka bir pencerenin kartı ya da klasör başlığı o pencereyi öne getirir; durum çubuğu açık
  pencereleri sekme olarak listeler (`Alt+1` … `Alt+9`, macOS dışında). Hiçbir pencere yeniden yüklenmez, yani
  içinde çalışan hiçbir şey kesilmez.
- **Geçiş yapmadan göz atın.** İmleci bir kartın mesajı üzerinde bekletince daha uzun metin, token sayıları ve görevler
  açılır.
- **Yerini korur.** Kartlar koyduğunuz yerde kalır; etkinlik sıralarını değiştirmez.
- **Kaldığınız yerden sürer.** Yeniden yüklemeden sonra biten oturumlar katlanmış tek satırın altında bekler; işinin
  ortasında kesilen bir oturum **Yarıda kesildi** kartı olarak geri gelir.

Panel İngilizcedir; VS Code'un görüntüleme dili Türkçe ise Türkçe olur.

## Desteklenen araçlar

| Araç | Nerede çalışır | Bilmeye değer |
| --- | --- | --- |
| **Claude Code** | Terminal ve resmî VS Code eklentisi | Panelin gösterdiği her şey. |
| **OpenAI Codex** | Terminalde `codex` ve Codex VS Code eklentisi | Alt ajan, eş adı ve arka plan komutu yok. *Sizi bekliyor*, bir komutun onayınızı beklediği anlamına gelir. |
| **GitHub Copilot** | Terminalde `copilot` ve VS Code Chat görünümündeki "Copilot CLI" oturumları | Alt ajan, bağlam boyutu ve plan ilerlemesi yok. Satır içi tamamlamalar listelenmez. |

## Kurulum

**Agent Rollcall**'ı
[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=mimemin.agent-rollcall)'ten kurun,
VS Code'un Eklentiler görünümünde arayın ya da şunu çalıştırın:

```sh
code --install-extension mimemin.agent-rollcall
```

VS Code 1.95 ya da sonrası gerekir. Paketi kendiniz derlemek için [CONTRIBUTING.md](CONTRIBUTING.md) dosyasına bakın
(İngilizce).

## Başlarken

1. Alt panelde, Terminal'in yanındaki **Oturumlar** görünümünü açın ya da **Agent Rollcall: Oturumları Göster**
   komutunu çalıştırın.
2. Desteklenen araçlardan birinde bir oturum başlatın ya da sürdürün. Kartı kendiliğinden belirir.
3. Oturuma gitmek için karta tıklayın. Sıralamak için kartları sürükleyin (ya da Alt ile bir ok tuşuna basın).

## Oturum durumları

| Durum | Anlamı |
| --- | --- |
| **Çalışıyor** | Oturum kendi işini yapıyor. |
| **Alt ajan bekliyor** / **Arka plan işi bekliyor** | Başlattığı bir şey hâlâ çalışırken kendisi bir şey üretmiyor. |
| **Sizi bekliyor** | Bir izin ya da soru penceresi açık. |
| **Sıra sizde** | Tur bitti ve henüz bakmadınız. |
| **Soru yanıtsız** | Bir soruya baktınız ve yanıtlamadınız. |
| **Boşta** | Bitti, görüldü, açık bir şey yok. En altta tek satıra katlanır. |

Her durumun bir simgesi ve bir sözcüğü vardır; hiçbiri yalnızca renkle anlatılmaz. Kuralların tamamı
[kılavuzda](docs/guide.md#cards-and-states) (İngilizce).

## Ayarlar

| Ayar | Varsayılan | Anlamı |
| --- | --- | --- |
| `agentRollcall.viewMode` | `auto` | `auto`, `cards` ya da `rows`. |
| `agentRollcall.sessionsFrom` | `thisWindow` | Bir pencerenin hangi oturumları listeleyeceği: kendininkiler ve diğerleri için tek satır, ya da `allWindows` ile bu makinedeki bütün oturumlar. |
| `agentRollcall.claudeHome` | boş | Claude Code verilerinin bulunduğu klasör. Boşsa, ayarlıysa `CLAUDE_CONFIG_DIR`, değilse `~/.claude`. Yalnızca kullanıcı ayarı: çalışma alanı bunu ayarlayamaz. |
| `agentRollcall.claudeCode.enabled` | `true` | Claude Code oturumlarını göster. Kapalıyken Claude Code'un dosyaları okunmaz. |
| `agentRollcall.codexHome` | boş | Codex verilerinin bulunduğu klasör. Boşsa, ayarlıysa `CODEX_HOME`, değilse `~/.codex`. Yalnızca kullanıcı ayarı. |
| `agentRollcall.codex.enabled` | `true` | Codex oturumlarını göster. Kapalıyken Codex'in dosyaları okunmaz. |
| `agentRollcall.copilotHome` | boş | GitHub Copilot verilerinin bulunduğu klasör. Boşsa, ayarlıysa `COPILOT_HOME`, değilse `~/.copilot`. Yalnızca kullanıcı ayarı. |
| `agentRollcall.copilot.enabled` | `true` | GitHub Copilot oturumlarını göster. Kapalıyken Copilot'un dosyaları okunmaz. |
| `agentRollcall.previewDelayMs` | `350` | Önizleme açılmadan önce imlecin bir kartın mesajı üzerinde beklediği süre, milisaniye. |
| `agentRollcall.windowTabs.enabled` | `true` | Açık pencereleri tuşlarıyla birlikte durum çubuğunda sekme olarak göster. Kapalıyken de başka pencerenin kartı penceresine gider. |

## Komutlar

| Komut | Ne yapar |
| --- | --- |
| **Agent Rollcall: Oturumları Göster** | Oturumlar görünümünü gösterir ve odağı oraya alır. |
| **Agent Rollcall: Oturumları Yenile** | Araçların dosyalarını iki saniyelik bir sonraki denetimi beklemeden şimdi yeniden okur. |
| **Agent Rollcall: Görünüm Modunu Seç** | Listeden Otomatik, Kartlar ya da Satırlar seçilir. |
| **Agent Rollcall: Sonraki Pencere** / **Önceki Pencere** | Sonraki ya da önceki açık pencereye gider: `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp` (bu tuşların kaydırma yaptığı terminalin dışında). `Alt+1` … `Alt+9` sekmesine göre bir pencereye gider. |

## Gizlilik

Agent Rollcall yerel dosyaları okur ve gösterir. Başka bir şey yapmaz.

- **Yalnızca okur.** Üç aracın dosyalarını ve VS Code'un kendi birkaç kaydını okur; onlara hiç yazmaz, kimlik bilgisi
  dosyalarını hiç açmaz.
- **Ağ yok.** İstek yok, telemetri yok.
- **Süreç yok.** Hiçbir süreç başlatmaz, süreç listesi okumaz.
- **Az şey saklar.** Oturum kimlikleri, zamanlar, kart sırası ve token sayıları; bir pencere açıkken de diğer
  pencereler ona gidebilsin diye klasörleri ve adı. Konuşma metni asla.
- **Ekranda.** Başlıklar ve mesajlarınızın parçaları panelde görünür: ekranınızı paylaşırken aklınızda olsun.

Okuduğu ve yazdığı her dosya [docs/privacy.md](docs/privacy.md) içinde listelidir (İngilizce).

## Bilinen sınırlar

- Araçların dosyaları belgelenmemiştir. Bir aracın güncellemesi onları değiştirebilir; o zaman Agent Rollcall
  güncellenene kadar panel bunu söyler ya da bir alan bilinmiyor olarak görünür.
- Bir oturum, klasörü üzerinden bir pencereye aittir. Aynı klasördeki iki pencere birbirinin oturumlarını listeler.
- **Oturuma git**, bu pencerenin VS Code içinde çalışan oturumları için
  [şu kurallarla](docs/guide.md#which-sessions-can-be-opened) çalışır.
- Başka pencereye gitmek, bu makinede bir klasör ya da kayıtlı bir çalışma alanı açık olan pencereler için çalışır.
  Klasörsüz bir pencere, birkaç klasörlü kaydedilmemiş bir çalışma alanı, uzak bir pencere ve Kısıtlı Mod'daki bir
  pencere listelenmez. İki ya da daha çok pencere listelenirken `Alt+1` … `Alt+9`, VS Code'un bir gruptaki ilk dokuz
  düzenleyici için kullandığı kendi tuşlarının yerini alır ve terminaldeki programa ulaşmaz. macOS'ta bu tuşlar
  karakter yazdığı için orada bağlanmazlar.
- İlerleme yalnızca oturum bir görev listesi tutuyorsa görünür; bu çoğu zaman kapalıdır
  ([nasıl açılır](docs/guide.md#progress)).
- Panel gösterir ve götürür. Onay vermeyi, yanıtlamayı ve istem yazmayı oturumun kendisinde yaparsınız.

## Durum

**Erken sürüm.** Bu sürüm 0.9.1 ([neler değişti](CHANGELOG.md)). Otomatik testlerle kapsanmıştır ve yazarı onu
her gün Windows'ta VS Code içinde kullanır.

- **Windows'ta denendi:** Claude Code ve GitHub Copilot'un Chat görünümü oturumları.
- **macOS'ta geliştirildi, Windows'ta baştan sona denenmedi:** Codex ve terminalde `copilot`.
- **Linux:** çalışması beklenir, bir pencerede denenmedi.
- **Uzak pencereler** (SSH, WSL, konteynerler): test edilmedi.

Dosyaları okunan sürümler [uyumluluk](docs/guide.md#compatibility) başlığı altında listelidir.

## Katkı

Hata bildirimleri, fikirler ve pull request'ler memnuniyetle karşılanır. [CONTRIBUTING.md](CONTRIBUTING.md); eklentinin
nasıl derleneceğini, test edileceğini ve yapay bir oturum kümesiyle (`node scripts/demo-home.mjs`) nasıl deneneceğini
anlatır. Güvenlik sorunlarını lütfen [SECURITY.md](SECURITY.md) içinde anlatıldığı gibi özel olarak bildirin. Katılan
herkesin [Davranış Kuralları](CODE_OF_CONDUCT.md)'na uyması beklenir. Bu belgeler ve depodaki kod, yorumlar ve commit
mesajları İngilizcedir.

## Ticari markalar

Agent Rollcall bağımsız, ticari olmayan bir açık kaynak projesidir. Anthropic, OpenAI, GitHub, Microsoft, Google ya
da ürününü okuduğu veya adını andığı başka herhangi bir şirket tarafından yapılmamış, onaylanmamış, desteklenmemiştir
ve onlarla bağlantılı değildir.

- *Claude* ve *Claude Code*, Anthropic, PBC'nin ticari markalarıdır. *OpenAI* ve *Codex*, OpenAI'ın ticari
  markalarıdır. *Visual Studio Code*, Microsoft Corporation'ın ticari markasıdır. Bu sayfadaki diğer her ürün adı
  sahibinin ticari markasıdır.
- Bu adlar tek bir amaçla kullanılır: bir oturumun hangi araca ait olduğunu ve eklentinin hangi yazılımla çalıştığını
  söylemek. Hiçbir ad, bir ortaklık ya da onay izlenimi verecek biçimde kullanılmaz.
- Paneldeki logolar araçları tanıtır, [Simple Icons](https://simpleicons.org)'tan (CC0) çizilmiştir ve sahiplerine
  aittir.
- [MIT lisansı](LICENSE) bu projenin kendi kodunu, belgelerini ve simgesini kapsar. Başkasının adları, logoları ya da
  markaları üzerinde hiçbir hak vermez.

**Bu markalardan birinin sahibiyseniz** ve buradaki kullanımının değiştirilmesini ya da kaldırılmasını istiyorsanız,
bir [issue](https://github.com/mimemin/agent-rollcall/issues) açıp hangisi olduğunu söyleyin. Hemen değiştirilir ya da
çıkarılır; resmî bir bildirim gerekmez.

## Lisans

[MIT](LICENSE)
