# Shaz — AI Desktop Voice & Vision Assistant

<p align="center">
  <a href="README.md"><b>English</b></a> | <a href="README.tr.md"><b>Türkçe</b></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/berkaysahin-dev/Shaz-AI/main/docs/preview.jpg" alt="Shaz Desktop Interface" width="100%" style="border-radius: 14px; box-shadow: 0 12px 36px rgba(0,0,0,0.6);" />
</p>

<p align="center">
  <b>Yapay Zeka Masaüstü Asistanı — Ses, Görsel Analiz ve Sistem Kontrolü</b><br/>
  Powered by <a href="https://shazagency.com">Shaz Agency</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Electron-43.8-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron" />
  <img src="https://img.shields.io/badge/React-19.2-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React" />
  <img src="https://img.shields.io/badge/Three.js-0.185-000000?style=for-the-badge&logo=three.js&logoColor=white" alt="Three.js" />
  <img src="https://img.shields.io/badge/Google_Gemini-Flash-8E75B2?style=for-the-badge&logo=google&logoColor=white" alt="Google Gemini" />
  <img src="https://img.shields.io/badge/Edge_Neural_TTS-tr--TR--Ahmet-0078D7?style=for-the-badge&logo=microsoft&logoColor=white" alt="Edge Neural TTS" />
</p>

---

## Özellikler

### 1. 3D Ses Duyarlı Küre
- **Plazma (GLSL), Galaksi ve Klasik Mod:** Özel GLSL hacimsel plazma çekirdeği, yıldız alanlı galaksi küresi veya klasik parçacık küresi — Ayarlar'dan değiştirilebilir.
- **Canlı Ses Senkronizasyonu:** Web Audio Analyser API ile mikrofon girişi ve konuşma çıkışına göre gerçek zamanlı tepki verir.

### 2. Gerçek Zamanlı Ses, Sıfır-API Uyandırma ve Akıllı Ses Kısma
- **Gemini Live API (WebSocket):** Alt-saniye tepki süreli tam çift yönlü canlı ses, konuşurken doğal araya girme (barge-in) ve sohbet ortasında araç çalıştırma.
- **Gemini HD + Edge Neural Yedek:** Doğal Türkçe/İngilizce Gemini HD sesler; kota veya bağlantı durumunda otomatik 96 kbps Microsoft Edge nöral seslere geçer.
- **Lokal Wake-Word:** Boşta beklerken bulut API kotası harcamadan `"Wake Up Shaz"` / `"Hey Shaz"` ile uyanır.
- **Audio Ducking:** Shaz dinlerken veya konuşurken arka plan medya sesini otomatik kısar, bitince eski seviyesine getirir.

### 3. Çoklu AI Sağlayıcı, Yerel Ollama ve MCP Ekosistemi
- **Çoklu Model Yönlendirici:** Google Gemini, Anthropic Claude, OpenAI ve %100 internetsiz yerel **Ollama** desteği. API anahtarları Windows DPAPI (`safeStorage`) ile şifreli saklanır.
- **MCP (Model Context Protocol) İstemcisi:** `stdio` veya Streamable HTTP tabanlı dış MCP sunucularını (Dosya Sistemi, GitHub, Web Fetch vb.) Komuta Merkezi üzerinden doğrudan bağlayın.

### 4. Hafif Arka Plan Başlangıcı ve Dynamic Island HUD
- **Tembel Ana Pencere (Lazy Main Window):** Windows açılışında (`--hidden --mini`) ağır 3D pencereyi yüklemeden yalnızca küçük Dynamic Island ve sistem tepsisiyle başlar.
- **Dynamic Island (`Alt+Space`):** Ana pencereyi açmadan kendi içinde Spotlight komut ve ses barına genişler; akışlı (streaming) yanıt, aktif uygulama bağlamı, akıllı pano aksiyonları (Çevir / Açıkla / Özetle / Çöz), ekran analizi ve kenara yapışma (edge-snap) sunar. Tam ekran oyun veya videoda otomatik gizlenir.

### 5. Kalıcı SQLite Hafıza, Hatırlatıcılar ve Çalışma Modları
- **Kalıcı Yerel Veritabanı:** Sohbet arşivi, uzun süreli kullanıcı hafızası, pano geçmişi ve yeniden başlatmalarda kaybolmayan tek seferlik/tekrarlı hatırlatıcılar.
- **Çalışma Modları (Workspaces) ve Pencere Hizalama:** Kodlama, Odak, Toplantı ve Tasarım modlarını tek komutla başlatın; pencereleri yan yana hizalayın.
- **Masaüstü Otomasyonu ve Mobil Uzaktan Kontrol:** Windows UI Automation ile ekran kontrolü, numaralandırma, onay kapılı işlemler ve yenilenmiş QR kodlu LAN mobil kontrol arayüzü.

### 6. Profesyonel El Takibi, Windows OS Air-Mouse ve Uzamsal Kontrol
- **Windows OS Air-Mouse:** Yalnızca Shaz içinde değil tüm Windows uygulamalarında gerçek fare imlecini elinizle kontrol edin (`Ctrl+Alt+H` ile anında acil kapatma). Başparmak+işaret sol tık, çift sıkıştırma çift tık, başparmak+orta parmak sağ tık, yumruk (clutch) imleci dondurup kolu rahatça yeniden konumlandırma.
- **Hassasiyet ve Ergonomi:** VisionOS tarzı manyetik hedef kilidi, 3 saniyelik Rahat Alan Kalibrasyonu ve isteğe bağlı 21 noktalı minimal el iskeleti telemetri HUD'ı.
- **Analog ve Makro Jestler:** Başparmak+yüzük parmağı ile sürekli **Hava Ses Kadranı**, iki parmakla dikey hava kaydırması, başparmak yukarı/aşağı ile onay/iptal, açık el savurma ile sanal masaüstü geçişi ve iki elle pencere büyütme/yan yana hizalama.
- **Flick-to-Select Hızlı Çark ve Ayna Modu:** İki parmakla açılan radyal çarkta hedef yöne kaydırarak hızlı seçim; Çalışma Modları, OS Air-Mouse, Canlı Ses, Uygulamalar, Dosyalar ve Medya tek çarkta.

### 7. Uygulama İçi YouTube ve Günlük Haber Karşılaştırması
- **Uygulama İçi YouTube:** Sürüklenebilir cam pencerede sesli oynatma kontrolü.
- **Haber Kaynak Karşılaştırması:** BBC Türkçe, AA, TRT Haber, NTV, Habertürk, Sözcü, Cumhuriyet, DW Türkçe ve Euronews başlıklarını olay bazında gruplar ve kaynak vurgularını karşılaştırır.

---

## Teknoloji Yığını

| Bileşen | Teknoloji |
| :--- | :--- |
| **Masaüstü Çatısı** | Electron 43 (Windows, contextIsolation preload, DPAPI safeStorage) |
| **Arayüz** | React 19 (TypeScript) + Vite 8 |
| **3D Grafik** | Three.js + React Three Fiber + Özel GLSL Shader |
| **Yapay Zeka ve Ajanlar** | Gemini Live API, Gemini / Claude / OpenAI / Ollama Router, MCP İstemcisi |
| **Depolama** | Yerleşik SQLite (WAL) |
| **El Takibi** | Google MediaPipe Hand Landmarker + Win32 Native Kontrol (`koffi`) |
| **Ses Sentezi** | Gemini TTS (HD) + Microsoft Edge Neural TTS |

---

## İndir (Windows)

Güncel sürümü **[Releases](https://github.com/berkaysahin-dev/Shaz-AI/releases/latest)** sayfasından indirebilirsiniz:

- **`Shaz.Setup.x.y.z.exe`**: Başlat menüsü ve masaüstü kısayolu ile kurulum.
- **`Shaz.x.y.z.exe`**: Taşınabilir sürüm, kurulum gerektirmez.

2.2.x veya daha eski bir sürümden geçiyorsanız: önce eski uygulamayı Windows Ayarlar › Uygulamalar’dan kaldırın, ardından API anahtarınızı yeniden girin (eski uygulamanın ayarları taşınmaz).

İlk açılışta Ayarlar'dan kendi ücretsiz [Google Gemini API anahtarınızı](https://aistudio.google.com/apikey) girin. Anahtar yalnızca bilgisayarınızda saklanır.  
Uygulama henüz dijital olarak imzalı olmadığı için Windows SmartScreen uyarısı çıkarsa **Ek bilgi › Yine de çalıştır** seçeneğini kullanın.

## Geliştirici Kurulumu

### Gereksinimler
- **Node.js** 18+
- [Google AI Studio](https://aistudio.google.com/) üzerinden alınmış **Google Gemini API Key**

### Yerelde Çalıştırma

1. Depoyu klonlayın:
   ```bash
   git clone https://github.com/berkaysahin-dev/Shaz-AI.git
   cd Shaz-AI
   ```

2. Bağımlılıkları yükleyin:
   ```bash
   npm install
   ```

3. Uygulamayı başlatın:
   ```bash
   BASLAT.bat
   ```
   veya geliştirici modunda:
   ```bash
   npm run electron:dev
   ```

### Mobil Uzaktan Erişim (LAN)
1. `TELEFON.bat` dosyasını (veya `npm run dev -- --host` komutunu) çalıştırın.
2. Telefonunuzdan ekrandaki yerel IP adresini açın ya da kenar çubuğundaki QR kodu okutun.

---

## Yapılandırma

1. Shaz'ı açın.
2. Kenar çubuğundan **Ayarlar** bölümüne girin.
3. **Google Gemini API Anahtarınızı** yapıştırıp kaydedin.

---

## Geliştirici

**[Shaz Agency](https://shazagency.com)**  
Depo: [github.com/berkaysahin-dev/Shaz-AI](https://github.com/berkaysahin-dev/Shaz-AI)

## Lisans

Bu proje [MIT Lisansı](LICENSE) ile lisanslanmıştır.
