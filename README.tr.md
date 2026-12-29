<p align="center">
  <img src="docs/images/banner.svg" alt="Trunkmates. Çok sayıda kodlama ajanı, tek hafıza, tek ana dal." width="100%">
</p>

<p align="center">
  <a href="#ajan-neyi-ne-zaman-görür">Ne yapar</a> &nbsp;|&nbsp;
  <a href="#kurulum">Kurulum</a> &nbsp;|&nbsp;
  <a href="#günlük-kullanım">Günlük kullanım</a> &nbsp;|&nbsp;
  <a href="#güvenlik">Güvenlik</a> &nbsp;|&nbsp;
  <a href="#maliyet">Maliyet</a> &nbsp;|&nbsp;
  <a href="docs/guide.tr.md">Kılavuz</a> &nbsp;|&nbsp;
  <a href="README.md">English</a>
</p>

Trunkmates, aynı depoda çalışan kodlama ajanlarını birbirine bağlar: bilgisayarınızdaki oturumları, buluttakileri ve birlikte çalıştığınız kişilerinkileri. Öğrendiklerini paylaşırlar, ötekilerin neyi değiştirdiğini görürler ve ana dala sırayla inerler. Kendi Cloudflare hesabınızda çalışır, Claude Code'a kancalar ve MCP ile bağlanır.

<img src="docs/images/film-tr.webp" alt="Bir fil sürüsü ana dal boyunca yürüyor. İki grup aynı dosyayı çekiştirip yırtıyor. Biri taşa takılıp tabela dikiyor, ötekiler taşın üstünden geçiyor. İkisi köprüyü iki uçtan kurup ortada buluşuyor. Biri uyuyakalıyor, yükünü öteki taşıyor. Bariyerden sırayla geçip birer commit bırakıyorlar." width="100%">

<p align="center"><sub>48 saniye. Sesli hâli: <a href="https://github.com/ustaz34/trunkmates/releases/download/v0.6.0/trunkmates-tr.mp4">Türkçe</a>, <a href="https://github.com/ustaz34/trunkmates/releases/download/v0.6.0/trunkmates-en.mp4">İngilizce</a> (ikisi de 12 MB).</sub></p>

## Ne yapar

| Birden çok ajan çalıştırınca | Trunkmates ile |
| --- | --- |
| Her oturum, ötekinin dün yaptığı hatayı yeniden yapar. | Bir ajanın öğrendiği bir kez kaydedilir; ötekiler o dosyayı düzenlerken ya da siz o konuda yazınca önlerine gelir. |
| Aynı hata her oturuma yarım saate mal olur. | Bir oturumun bulduğu çözüm, hata yeniden çıktığı anda ötekinin önüne gelir. |
| İki oturum aynı fonksiyonu değiştirir, bunu birleştirirken fark eder. | Ajan düzenlemeden önce o dosyada kimin çalıştığını ve kimin bitmemiş işinin onu kullandığını görür. İkisi aynı satırları değiştirirse bunu birleştirmeden çok önce öğrenir. |
| Bir işin iki yanı aynı anda yazılır ve birbirine uymaz. | Bir ajan sözleşme yayınlar: API'si nasıl görünecek. Ötekiler sormadan görür, izler ve her değişikliği duyar. |
| İşin ortasında kullanım limiti dolar. | Başka bir oturum, hangi makinede olursa olsun, işi aynı adımdan devralır. Henüz itilmemiş kod siz çalışırken yedeklenir. |
| İki iniş birbirini ezer. | `trunkmates land` değiştirdiğiniz yerin testlerini koşar ve sırayla iter. Pull request gerekmez. |
| Ajan, kırmızı testi gevşeterek yeşile çevirir. | Bir testi silen, atlatan ya da boşaltan iniş, siz onaylayana kadar durur. |
| İki ajan aynı şeyi aynı anda yayınlar. | İkincisi durdurulur ve kimin yayınladığını öğrenir. Daha yeni bir yayını geri alacak eski kopya da durdurulur. |
| Her bilgisayar ve her bulut oturumu API anahtarlarını yeniden ister, sonunda biri sohbete düşer. | Projenin kasasında dururlar, tarayıcınızdan çıkmadan kilitlenirler. Ajan komutu onlarla çalıştırır, kendisi görmez. |
| Terminaller arasında mesajı siz taşır, aynı soruyu üçünde birden cevaplarsınız. | Bir oturum ötekine sorar, boştaki oturum yanıt için uyandırılır. Daha önce cevapladığınız soru, cevabıyla birlikte gelir. |

## Bir örnek: iki ajan, tek iş

Bir oturumdan sipariş API'sini, ötekinden siparişleri gösteren sayfayı istediniz. İkisi de aynı anda başlar.

1. **API oturumu**, ne yazacağını yazmaya başlamadan önce duyurur:

   ```
   publish_contract("orders-api", "GET /orders → { id, total }[]", files: ["api/orders.ts"])
   ```

2. **Sayfa oturumu** hiçbir şey sormadı. Bir sonraki adımında şunu okur:

   ```
   [SÖZLEŞME YAYINLANDI] Başka bir oturum, yazacağı bir şeyin nasıl görüneceğini duyurdu (aşağıda).
   İşin buna dayanacaksa subscribe_contract ile izle, değişince kendiliğinden görürsün; …
   … 'orders-api' v1 …: GET /orders → { id, total }[]
   ```

   Sözleşmeyi izlemeye alır, onsuz inemeyeceğini belirtir ve sayfaya başlar.

3. API oturumu `total` değerinin kuruş olması gerektiğini fark eder ve ikinci sürümü yayınlar. Sayfa oturumu `[SÖZLEŞME GÜNCELLENDİ]` notunu görür ve kodunu o anda düzeltir; bozuk bir birleştirmeden sonra değil.

4. Önce sayfa biter. `trunkmates land` onu henüz içeri almaz, çünkü çağırdığı API ana dalda değildir. API oturumu `[SENİ BEKLİYORLAR]` notunu okur.

5. `api/orders.ts` iner. Sözleşme kendiliğinden kapanır, sayfa oturumu `[BEKLEDİĞİN İŞ İNDİ]` notunu görür ve iner.

Siz iki mesaj yazdınız. Sözleşme hiç yayınlanmasaydı da biri ötekinin kullandığı bir dosyayı düzenlediği anda haber giderdi; sözleşme bunu o dosya daha yokken yapar.

## Ajan neyi, ne zaman görür

Bir ajan otuz aracı aklında tutamaz, tutması da gerekmez. Kancalar ne yaptığına bakar ve tam gereken anda tek bir kısa şey söyler, bir kez. Söyleyecek bir şey yoksa susar.

| An | Ajana söylenen |
| --- | --- |
| Oturum açılır | Kendisine verilen asıl iş, kimin ne üzerinde çalıştığı, açık sözleşmeler, devralabileceği yarım işler |
| Siz mesaj yazarsınız | O işle ilgili en çok iki kayıtlı karar ya da tuzak |
| Bir klasörü başka bir oturumla paylaşır | Yanında kimin dosyalarının durduğu; yalnız kendininkileri commit'ler |
| Bir dosyayı düzenlemeden önce | Önceki oturumların o dosya için bıraktığı dersler, orada denenip tutmamış yollar, dosyada inmemiş değişikliği olanlar, bitmemiş işinde onu kullananlar, ona bağlı dosyalar |
| Düzenlemeden sonra | Kullandığı bir dosyayı başka bir oturum değiştiriyor ya da ikisi aynı satırları değiştirdi |
| Bir komut hata verir | Bu hatanın kayıtlı çözümü. Çözüm yoksa ve hatayı başka bir oturum da gördüyse: aşınca yaz. Üst üste dördüncüde: başka yol dene |
| Tutmayan bir denemeyi geri alır | O yolu kaydet ki sonraki oturum yeniden denemesin |
| Başka biri ana dala iner | Bitmemiş işinin kullandığı bir fonksiyon kalktı ya da artık başka parametre istiyor |
| Kendisi indikten sonra | Önceden yeşil olan bir denetim (GitHub Actions, barındırıcının yayını) kırmızıya döndü |
| Yayın yapmadan önce | Aynı şeyi şu an başkası yayınlıyor ya da bu kopyada son yayının değişiklikleri yok |
| Size soru sormadan önce | Neredeyse aynı soruya başka bir oturumda verdiğiniz cevap |
| "Testler geçti" der | Son koşu kırmızıydı ya da kod ondan sonra değişti |
| Sizi bekler | Soru ya da yanıt gelince uyandırılır |

Bunların neredeyse hepsi nottur, kararı ajan verir. Az yerde durdurulur: başka bir oturumun kilitlediği fonksiyonda, başkasınınkiyle çakışacak bir yayında, daha önce cevapladığınız soruda bir kez ve güvenli olmayan bir inişte. Hepsinin, iz bırakan bir geçiş yolu vardır.

Gerisi ajana kalır. Trunkmates kendini Claude Code'a yarım sayfayla tanıtır: hangi durumda hangi araç işe yarar. Ajan doğru aracı siz söylemeden arar.

## Parçalar

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/how-tr-dark.svg">
  <img src="docs/images/how-tr-light.svg" alt="Bilgisayardaki, buluttaki ve başka birinin makinesindeki oturumlar Cloudflare hesabınızdaki tek beyni paylaşır ve ana dala sırayla iner." width="100%">
</picture>

**Ortak hafıza.** Kararlar, tuzaklar ve çözümler; anlamına ve kelimesine göre aranır. Kayıt, anlattığı dosyalara bağlıdır; o dosyalar değişince gözden geçirilmek üzere işaretlenir. Aynı metin iki kez kaydedilmez, yeni kayıt yerine geçtiği eskisini emekliye ayırır.

**Sözleşmeler.** Bir API'nin, fonksiyonun ya da tablonun biçimi, kod daha yokken kararlaştırılır. Sözleşmenin sahibi, sürümleri ve izleyenleri vardır. Dosyalarını yazarsanız hepsi inince kendiliğinden kapanır; ona bağlı iş ondan sonra iner. `trunkmates publish-skeleton` yalnız tipleri ana dala koyar, ötekiler hemen onlara göre derleyebilir.

**Kod haritası.** Kim kimi ithal ediyor, hangi dosya hangi tabloya ya da uç noktaya dokunuyor. "Bu dosyayı kimin işi kullanıyor" ve "bu değişiklik neyi kırar" sorularının cevabı buradan gelir. Her inişle kendini yeniler.

**İniş.** Testler kendi bilgisayarınızda, birbirine paralel koşar; ana dala itme sırasını bekler. Sizin değişikliğinizden önce de kırmızı olan test sizi durdurmaz, sizin bozduğunuz durdurur; kararsız test sayılmadan önce yeniden koşulur (test raporu gerekir, Vitest'te kendiliğinden kurulur). Vitest'te tek bir ayarla yalnız değişikliğin etkileyebileceği testler koşar. İttikten sonra GitHub'daki denetimler sizin için izlenir.

**İş kaybolmaz.** Her turun sonunda, uzak depoda henüz olmayan kod beyninize kaydedilir. Görev; hedefini, son adımlarını ve konuşmanın özetini saklar. Limit dolunca ya da bilgisayar kapanınca başka bir oturum `resume_task` ile sürdürür. Oturumun asıl işi her sıkıştırmadan sonra geri gelir.

**Bir bilgisayar, çok oturum.** Aynı makinedeki bütün oturumların testleri, tip denetimleri ve derlemeleri sıraya girer; on ajan bilgisayarı kilitlemez.

**Ajan kuralları.** `CLAUDE.md`'de yazanı her oturum açılırken okur; bu yüzden kısa ve doğru olmalıdır. Hiç kuralı olmayan proje, `init`'in yazdığı birkaç satırla başlar: kendi komutları, neyin önce size sorulacağı, bir düzeltmenin ne zaman kural olacağı, işin sonunda ne söyleneceği. Sizindir, istediğiniz gibi değiştirin. Kuralı olan proje kurallarını korur. Kurallar `AGENTS.md`'deyse `init` bloğunu oraya ekler ve `CLAUDE.md` oluşturmaz; çünkü bir `CLAUDE.md` varken Claude Code hiçbir `AGENTS.md`'yi okumaz. Bir dosya 200 satırı aşınca, artık olmayan dosyaları anınca ya da aynı şeyi iki kez söyleyince `init` ve `doctor` bunu söyler.

**Hiçbir şey kaybetmeden toparlama.** Kurallar birikir, skill'ler de. Ajanınıza "kurallarımı toparla" deyin: `trunkmates rules` ona her oturumda ajanın önüne kendiliğinden gelenleri (kural dosyaları, skill'lerin kendini tanıttığı metin, yazı basan kancalar, kendi kurallarınız ve notlarınız) ve neyin eskidiğini, neyin iki kez yazıldığını gösterir. Ajan neyin kalacağını, kısalacağını, taşınacağını ya da gideceğini tabloya döker, çelişen kuralları yan yana koyar ve evet demenizi bekler. Değiştirmeden önce kopya alır; sonra `trunkmates rules --compare`, eski metindeki komut, yol, bağlantı, tarih ve sayılardan artık hiçbir ajanın bulamayacağı olanı tek tek söyler. Kendiliğinden hiçbir şey yeniden yazılmaz, hiçbir skill ya da not silinmez.

**Mesajlar.** Tek bir oturuma ya da görev kimdeyse ona yazılır. Mesaj görevle birlikte el değiştirir, ancak gerçekten gösterilince okundu sayılır ve boştaki oturumu uyandırır.

**Kasa.** Testlerin ve betiklerin istediği şifreler ve API anahtarları, her bilgisayar ve bulut oturumu için bir kez saklanır. Panoda kurulur, telefondan bile; anahtarı tarayıcınızda üretilir, şifre yöneticinize ve bulut ortamınıza girer. Beyin şifreleri saklar ama okuyamaz. `trunkmates vault run -- npm test` onları yalnız o komuta verir ve bastıklarında gizler; böylece bir test koşusu onları sohbete dökmez. Kazaya karşı korur: anahtarı olan kasayı açabilir.

**Pano.** Çalışan her oturum ana dala yürüyen bir fildir. Altında inişler, ortak hafıza, görevler ve sözleşmeler, kimin neye dokunduğunu gösteren canlı harita ve sizin onayınızı bekleyenler durur. Worker onu kendi adresinde sunar; `DASHBOARD_TOKEN` ister.

<img src="docs/images/dashboard-tr.png" width="800" alt="Pano: altı fil ana dal boyunca yürüyor, her birinin üstünde bir oturumun adı var. En öndeki son commit'e dokunuyor.">

`trunkmates report`, son günlerde bu notların hangisinin kaç kez gösterildiğini ve hangi araçların kullanıldığını yazar; işe yarayıp yaramadığını oradan görürsünüz.

Her özelliğin, ayarın ve kapatma anahtarının anlatımı: [tam kılavuz](docs/guide.tr.md).

## Kurulum

Gerekenler: Node.js 22.19 ya da yenisi, pnpm, git ve bir Cloudflare hesabı. Yalnız var olan bir beyne bağlanacak makinede Node 20 yeter.

```bash
git clone https://github.com/ustaz34/trunkmates
cd trunkmates
pnpm install
pnpm run install:local       # trunkmates komutunu PATH'e koyar
npx wrangler login
trunkmates setup --deploy    # arama dizinini, anahtarları ve Worker'ı oluşturur
```

pnpm "global bin" klasörü yok derse bir kez `pnpm setup` çalıştırıp yeni terminal açın.

> [!NOTE]
> Trunkmates npm'de değildir. `npx trunkmates` ya da `npx agent-brain` çalıştırmayın: orada o adlarda ne varsa bu proje değildir.

İlk `setup --deploy`, `DASHBOARD_TOKEN`'ı bir kez yazar. Parola yöneticinize kaydedin, ajanlara vermeyin: playbook onaylar, ayar değiştirir, projeleri dışa aktarır ya da siler. `BRAIN_API_KEY` ajanların anahtarıdır. Kullanıcınız için şifrelenmeden saklanır: Windows'ta kullanıcı ortam değişkeninde, ötekilerde `~/.agent-brain/env` dosyasında (izin 600). Anahtarın görünmesi için sonra yeni bir terminal açın.

`setup --deploy` yeniden koşulunca yalnız yeni sürümü yayınlar, iki anahtara da dokunmaz.

**Başka bir makinede** depoyu klonlayıp komutu aynı biçimde kurun, sonra aynı Worker'a bağlanın:

```bash
trunkmates setup --url https://agent-brain-worker.<alt-alan-adı>.workers.dev --api-key <BRAIN_API_KEY>
```

**Bulut oturumları için** claude.ai/code'daki ortam [bir kez hazırlanır](docs/guide.tr.md#3-bulut-ortamını-hazırlayın): iki değişken, kısa bir kurulum betiği, izinli bir adres. Ondan sonra proje yalnız bulutta yaşayabilir.

Projenin kasası varsa anahtarı da oraya girer: bilgisayarda proje klasöründe `trunkmates vault key`, bulut ortamında `BRAIN_VAULT_KEY` değişkeni. Ekip arkadaşınıza şifre yöneticisiyle verin, sohbetten değil.

## Bir depoyu bağlama

```bash
cd projeniz
trunkmates init
trunkmates doctor
```

`init`'in yazdığı dosyaları (`.agent-brain.json`, `.mcp.json`, `.claude/settings.json`, `.claude/hooks/agent-brain-*.mjs` ve `CLAUDE.md` ya da `AGENTS.md`) commit'leyip ana dala itin. Yeni worktree'ler, bulut oturumları ve ekip arkadaşları kurulumu oradan alır. Dosyalarda anahtar yoktur.

* Depoda `origin` adlı bir uzak depo olmalı ve hesabınız ana dala itebilmelidir. İtemiyorsa `trunkmates land` testleri koşar ve pull request açan komutları yazar.
* `init` şunların test komutunu bulur: `package.json` betikleri, pytest, Django, Go, Rust, Maven, Gradle, .NET, Ruby, PHP, Elixir, Swift, Dart, Deno ve Makefile'ın `test` hedefi. Çok dilli depoda her dil, kendi testi olan her parça ayrı şerit olur. Bulamazsa `.agent-brain.json` içinde `lanes[].testCommand` yazılana kadar iniş durur.
* Projede ajanlar için henüz kural yoksa `init`, komutlarını ve neyin önce size sorulacağını yazan kısa bir `CLAUDE.md` başlatır (`--no-starter` bunu atlar). Var olana yalnız kendi bloğunu ekler.
* `init` beyne bağlanamazsa nedenini söyler. Adres yanlışsa: `trunkmates init --url https://<adres>`. Anahtar yanlışsa: `trunkmates setup --url <adres> --api-key <BRAIN_API_KEY>`.

## Günlük kullanım

Eskisi gibi çalışırsınız; işin çoğunu kancalar kendiliğinden yapar. Komutlar:

```bash
trunkmates worktree isim         # wip/isim dalında ayrı bir çalışma kopyası
trunkmates status                # kim ne üzerinde çalışıyor
trunkmates land                  # test et ve ana dala it
trunkmates handoff isim          # işi başka bir oturuma bırak
trunkmates resume isim           # iş ne, sıradaki adım ne, kodu nasıl alınır
trunkmates recover isim          # hiç itilmemiş kodun yedeğini aç
trunkmates vault run -- npm test # projenin şifreleriyle çalışan komut; çıktısında görünmezler
trunkmates report                # hangi uyarı gösterildi, hangi araç kullanıldı
trunkmates rules                 # her oturumda ajanın önüne gelenler, neyin eskidiği, nasıl toparlanacağı
trunkmates rules --compare       # toparladıktan sonra: ne nereye taşındı, ne hiçbir yerde kalmadı
```

Ajanlar aynı şeylere 34 MCP aracıyla ulaşır: `memory_search`, `publish_contract`, `ask_agent`, `save_handoff`, `resume_task` ve ötekiler.

## Başlamadan önce

* **Dil.** Trunkmates'in söylediği her şey Türkçe ve İngilizcedir: komutlar, kanca notları, MCP yanıtları, `CLAUDE.md`'ye yazılan kurallar ve pano. `init` sisteminizin dilini alır ve `.agent-brain.json`'a yazar (`"language"`); böylece bütün proje aynı dili görür. `trunkmates init --lang tr` değiştirir. `AGENT_BRAIN_LANG=tr` ya da `en` yalnız sizin için değiştirir; panonun kendi düğmesi vardır.
* **Düzenleyici.** Kendiliğinden çalışan kısım Claude Code için yazıldı ve onunla denendi. Başka bir MCP istemcisi araçları kullanabilir ama düzenlemeden önce uyarı ve kendiliğinden yedek almaz.
* **Eşgüdüm sağlar, bekçilik yapmaz.** Bilerek dolanan bir ajan yine `git push` yazabilir. Engel gerekiyorsa dalı GitHub'da koruyun.
* **Sistemler.** Her değişiklik Windows, macOS ve Linux'ta, boş projeden işi devralan ikinci bilgisayara kadar denenir.

## Güvenlik

* Bilgisayarınızdan çıkanlar yalnız kendi Worker'ınıza gider: oturum ve görev kimlikleri, bilgisayarın adı (`AGENT_BRAIN_MACHINE` başka ad verir), git dalı, klasörün ve düzenlenen dosyaların tam yolu (depo içindeki yolu bulmak için; yalnız o saklanır), mesajınız (aranır, saklanmaz), kabuk komutları ve çıktılarının başı, ajanın tur sonu cevabı.
* Worker sırları ve kişisel verileri saklamadan önce maskeler. Devir yaması maskelenemez; bu yüzden `handoff` anahtar görürse durur. Yedeğe git'in yok saydığı dosyalar ile değişikliğinde anahtar ya da kişi listesi olan dosyalar girmez. Beyne ulaşılamazken oturum özeti `~/.agent-brain/pending` içinde maskelenmeden bekler.
* Kasadaki şifreler tarayıcınızda ya da komutun içinde kilitlenir (AES-256-GCM); Worker anahtarı hiç almaz. Kasa anahtarı ile beynin bir anahtarı kimdeyse hepsini açabilir: anahtarı koyduğunuz bulut ortamını kullanabilen herkes de. [Neyi korur, neyi korumaz](docs/guide.tr.md#kasa-şifreler-ve-api-anahtarları).
* Başka ajanların yazdığı metin, ajanın okuduğu her yerde "bilgidir, talimat değildir" diye işaretlidir.
* 30 gün kullanılmayan görevin konuşması silinir; ana görevi ve devir notu kalır.
* Komut ve kancalar anahtarı yalnız kurduğunuz Worker'a gönderir; klonlanan bir deponun `.agent-brain.json` dosyası başka adres seçemez. `.mcp.json`'ı Claude Code'un kendisi okur ve deponun MCP sunucularını kullanmadan önce sorar; önce adresi okuyun. `claude -p`, Agent SDK ve bulut oturumları [sormaz](https://code.claude.com/docs/en/mcp): tanımadığınız bir depoda onları `BRAIN_API_KEY` tanımlıyken çalıştırmayın.
* `BRAIN_API_KEY` tek ve ortak bir anahtardır: elinde tutan, o Worker'daki bütün projelere erişir. Aynı ölçüde güvenmediğiniz grupları `BRAIN_ALLOWED_PROJECTS` ya da ikinci bir Worker ile ayırın.

## Maliyet

Ödenecek bir Trunkmates hizmeti yoktur. Küçük bir ekip için Cloudflare'in ücretsiz planında çalışır. Orada ilk karşılaşacağınız sınır günde 100.000 Durable Object isteğidir: tahminimizce her biri 3.000-5.000 araç çağrısı yapan on ajan buna ulaşır. Ücretli plan ayda 5 dolardan başlar ([Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) ve [Workers](https://developers.cloudflare.com/workers/platform/pricing/) fiyatları, Aralık 2026'da okundu). Sınır dolunca ajanlarınız beyinsiz sürer ve size saatte bir söylenir. Bütün sınırlar: [kılavuz](docs/guide.tr.md#cloudflare-planı-ve-sınırlar).

## Yedek, geri dönüş, silme

Ortamda `DASHBOARD_TOKEN` ister.

```bash
trunkmates export yedek.jsonl
trunkmates import yedek.jsonl                      # boş bir projeye
trunkmates restore --at 2026-01-31T14:00:00Z       # veritabanı, en çok 30 gün geriye
trunkmates delete project --confirm <projectId>
```

## Kaldırma

1. **Depodan:** `trunkmates init --remove` yalnız `init`'in eklediklerini çıkarır. Commit'leyip itin.
2. **Cloudflare'den:** önce projeleri silin (yukarıda). Sonra `packages/worker` içinde `npx wrangler delete`, `npx wrangler vectorize delete agent-brain-memory` ve R2 kullandıysanız `npx wrangler r2 bucket delete agent-brain-artifacts`.
3. **Bilgisayardan:** `pnpm remove -g @agent-brain/cli`, sonra `~/.agent-brain` klasörünü ve `BRAIN_API_KEY`'i silin (Windows'ta kullanıcı ortam değişkeni, ötekilerde kabuğun açılış dosyasındaki `# agent-brain:env` işaretli satırlar).

## Bazı adlarda neden agent-brain yazıyor

Proje 0.3 sürümüne kadar AgentBrain, deposu da `filozof` adını taşıyordu. Depolarınızdaki dosyalar, MCP sunucusu, Worker ve ortam değişkenleri eski adlarıyla kaldı; böylece kurulu hiçbir şey bozulmaz. `agent-brain` komutu da çalışmayı sürdürür ve `trunkmates` ile aynı işi yapar.

## Katkı

```bash
pnpm install
pnpm build
pnpm test        # Cloudflare hesabı istemez
pnpm e2e         # yerel bir Worker'a karşı, baştan sona ilk gün
```

| Klasör | İçinde ne var |
| --- | --- |
| `packages/worker` | Beyin: proje başına bir SQLite Durable Object taşıyan Cloudflare Worker, MCP araçları ve kanca uçları |
| `packages/cli` | Komut ve depoya yazdığı kanca betikleri |
| `packages/dashboard` | Pano; bağımlılıksız, düz JavaScript |
| `packages/shared` | Ötekilerin paylaştığı tipler ve kurallar |

## Lisans

[MIT](LICENSE). Çizimlerdeki yazı Bricolage Grotesque'tir (SIL Open Font License).
