# Shaz — AI Desktop Voice & Vision Assistant

<p align="center">
  <a href="README.md"><b>English</b></a> | <a href="README.tr.md"><b>Türkçe</b></a>
</p>

<p align="center">
  <img src="https://raw.githubusercontent.com/berkaysahin-dev/Shaz-AI/main/docs/preview.jpg" alt="Shaz Desktop Interface" width="100%" style="border-radius: 14px; box-shadow: 0 12px 36px rgba(0,0,0,0.6);" />
</p>

<p align="center">
  <b>Desktop AI Assistant — Voice, Vision & System Control</b><br/>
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

## Features

### 1. 3D Audio-Reactive Orb
- **Galaxy & Classic Modes:** Spiral galaxy core with star field and dust arms, or the classic particle orb — switchable in Settings.
- **Audio Synchronization:** Connected to the Web Audio Analyser API so the orb pulses with live microphone input and spoken replies.

### 2. Voice Output (Gemini HD + Neural Fallback)
- **Gemini HD Voices:** Natural Turkish and English speech using Gemini TTS voices (`Charon`, `Orus`, `Kore`, and more).
- **Automatic Fallback:** Falls back to Microsoft Edge neural voices (96 kbps with pitch/speed controls) or the system voice if quota runs out or HD TTS is unavailable.
- **Voice Preview:** Pick your engine and voice in Settings and test playback before saving.

### 3. Voice Input & Model Selection
- **Direct Microphone Capture:** Records with echo cancellation, noise suppression, and automatic end-of-utterance detection.
- **Transcripts & Context:** Transcribes speech via Gemini, shows what was heard in the chat, and keeps session conversation memory until you quit.
- **Automatic Model Discovery:** Queries the Gemini API for available Flash models for your key and handles invalid key, quota, microphone, and network errors separately.

### 4. Instant Interrupt & Barge-In
- Interrupt speech or active tasks at any time by saying *"stop"*, *"quiet"*, *"shaz stop"*, or *"cancel"*, pressing `Escape`, or clicking **[STOP]**.

### 5. System Telemetry & Desktop Controls
- **CPU & RAM Ring Gauges:** Live CPU load and memory usage rings in the sidebar.
- **Tool Calling:** Launch installed apps, open websites, search Google / YouTube / Maps, control media and volume, manage notes and reminders, search files, lock the PC, and analyze the screen or camera.
- **Custom Voice Commands:** Configure phrase-to-reply and action routines in Settings (ships with `"Wake Up Shaz"`).

### 6. Always Available: Mini Menu, Tray & Wake Word
- **Desktop Mini Menu:** Draggable always-on-top capsule showing status, time, screen analysis, microphone, and talk controls.
- **"Wake Up Shaz" Wake Word:** Closing the main window minimizes Shaz to the system tray while background wake listening stays active.
- **Start with Windows:** Optional background autostart at login (configurable in Settings or the tray menu).
- **Mobile Remote (LAN):** Connect a phone on the same Wi-Fi network via QR code to view status and send commands.

### 7. In-App YouTube Player
- **Plays inside Shaz:** "Play the Avengers trailer" or "put on some lo-fi" searches YouTube and plays the top result in a floating, draggable glass window, no browser needed.
- **Voice control:** Pause, resume, mute, next / previous video and close by voice; the "More videos" strip shows the other results.
- **Smart ducking:** The video turns down while Shaz listens or talks, and Shaz waits for "Wake Up Shaz" instead of mistaking the video's sound for a request.

### 8. Daily News Briefing with Source Comparison
- **Turkish outlets:** Headlines from BBC Türkçe, Anadolu Ajansı, TRT Haber, NTV, Habertürk, Sözcü, Cumhuriyet, DW Türkçe and Euronews.
- **Grouped by story:** Gemini merges headlines about the same event, ranks the day's top stories by category and reads a short spoken briefing.
- **Source comparison:** For each story, see how every outlet framed it (emphasis, tone, what was left out), with links to the originals.

### 9. Hand Gestures & Mirror Mode
- **Air pointer:** On-device hand tracking (Google MediaPipe, nothing leaves the PC) turns your hand into a pointer. Close your fingers (thumb and index together, or a fist) to click whatever is under it: buttons, tabs, cards, the video.
- **Gestures:** A fast sweep with an open hand moves to the next / previous video or story; waving closes the open panel.
- **Mirror mode:** The webcam fills the window behind a Lock Screen–style clock and a scrolling headline ticker, with panels floating on top.

---

## Tech Stack

| Component | Technology |
| :--- | :--- |
| **Desktop Shell** | Electron 43 (Windows) |
| **Frontend** | React 19 (TypeScript) + Vite 8 |
| **3D Graphics** | Three.js + React Three Fiber + Drei |
| **AI & Vision** | Google Gemini REST API |
| **Text-to-Speech** | Gemini TTS (HD) + Microsoft Edge Neural TTS fallback |
| **UI Font** | Inter |

---

## Download (Windows)

Get the latest release from **[Releases](https://github.com/berkaysahin-dev/Shaz-AI/releases/latest)**:

- **`Shaz.Setup.x.y.z.exe`**: Installer with Start menu and desktop shortcuts.
- **`Shaz.x.y.z.exe`**: Portable build, runs without installation.

Upgrading from 2.2.x or earlier: uninstall the old app from Windows Settings › Apps first, then enter your API key again (settings from the old app are not carried over).

On first launch, enter your free [Google Gemini API key](https://aistudio.google.com/apikey) in Settings. Your key is stored locally on your machine.  
Since the binaries are not code-signed yet, Windows SmartScreen may show a prompt — click **More info › Run anyway**.

## Development Setup

### Prerequisites
- **Node.js** 18+
- **Google Gemini API Key** from [Google AI Studio](https://aistudio.google.com/)

### Run Locally

1. Clone the repository:
   ```bash
   git clone https://github.com/berkaysahin-dev/Shaz-AI.git
   cd Shaz-AI
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Start the app:
   ```bash
   BASLAT.bat
   ```
   Or run in dev mode:
   ```bash
   npm run electron:dev
   ```

### Mobile Remote Access (LAN)
1. Run `TELEFON.bat` (or `npm run dev -- --host`).
2. Open the local IP address on your phone or scan the QR code from the sidebar.

---

## Configuration

1. Launch Shaz.
2. Open **Settings** from the sidebar.
3. Paste your **Google Gemini API Key** and save.

---

## Developer

**[Shaz Agency](https://shazagency.com)**  
Repository: [github.com/berkaysahin-dev/Shaz-AI](https://github.com/berkaysahin-dev/Shaz-AI)

## License

This project is licensed under the [MIT License](LICENSE).
