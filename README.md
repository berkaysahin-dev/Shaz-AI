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
- **Plasma (GLSL), Galaxy & Classic Modes:** Custom GLSL volumetric neural plasma core, spiral galaxy with dust arms, or the classic particle orb — switchable in Settings.
- **Audio Synchronization:** Connected to the Web Audio Analyser API so the orb reacts continuously to live microphone input and spoken replies.

### 2. Real-Time Voice, Local Wake Word & Audio Ducking
- **Gemini Live API (WebSocket):** Full-duplex streaming voice with sub-second response latency, live barge-in interruption, and mid-conversation tool execution.
- **Gemini HD + Edge Neural Fallback:** Natural Turkish and English speech using Gemini TTS (`Charon`, `Orus`, `Kore`, etc.), falling back cleanly to 96 kbps Microsoft Edge Neural voices or the system voice.
- **Zero-API Local Wake Word:** On-device wake-phrase spotting (`"Wake Up Shaz"` / `"Hey Shaz"`) runs without consuming cloud API quota while idle.
- **Smart Audio Ducking:** Automatically lowers background media volume while Shaz listens or speaks and restores it afterward.

### 3. Multi-Model Router, Local Ollama & MCP Ecosystem
- **Multi-Provider AI Brain:** Routes seamlessly across Google Gemini, Anthropic Claude, OpenAI, and local **Ollama** (100% offline fallback). All API keys are encrypted on Windows using DPAPI (`safeStorage`).
- **Model Context Protocol (MCP) Client:** Connect external `stdio` or Streamable HTTP MCP servers (Filesystem, GitHub, Web Fetch, custom tools) directly from the Command Center.

### 4. Lightweight Background Startup & Dynamic Island HUD
- **Lazy Main Window:** Starts silently at Windows logon (`--hidden --mini`) without loading the heavy 3D renderer until opened.
- **Dynamic Island (`Alt+Space`):** Always-on-top compact capsule that expands in place into a Spotlight command & voice bar with SSE streaming replies, active window awareness, smart clipboard actions (Translate / Explain / Summarize / Fix), screen vision, and edge-snapping. Automatically hides during fullscreen games or videos.

### 5. Persistent Memory, Reminders, Workspaces & System Controls
- **Local SQLite Storage:** Conversations, long-term user memories, clipboard history, and reboot-proof one-shot or recurring reminders survive restarts.
- **Workspaces & Window Tiling:** Launch customizable presets (Coding, Focus, Meeting, Creative) and snap open windows side-by-side.
- **Desktop Automation & Mobile Remote:** Windows UI Automation control inspection, numbered overlays, approval-gated actions, and an upgraded LAN Mobile Remote web app via QR code.

### 6. Pro Hand Tracking, OS Air-Mouse & Spatial Control
- **Windows OS Air-Mouse:** Control the real Windows cursor across any application with your hand (toggleable from the Quick Ring or Gesture Dock; `Ctrl+Alt+H` panic off). Thumb+index pinch left-clicks, double-pinch double-clicks, thumb+middle pinch right-clicks, and fist clutch freezes the cursor while repositioning your arm.
- **Precision Ergonomics:** VisionOS-style magnetic target snapping inside Shaz, 3-second Comfort-Box Calibration, and an optional translucent 21-point hand skeleton telemetry HUD.
- **Analog & Macro Gestures:** Thumb+ring pinch activates the continuous Air Volume Dial; two-finger vertical movement scrolls smoothly; thumbs-up / thumbs-down approve or cancel pending confirmations; open-hand swipes switch virtual desktops; two-hand spread/pinch maximizes or tiles windows.
- **Flick-to-Select Quick Ring & Mirror Mode:** Two-finger hold opens the radial ring with directional flick selection for Workspaces, OS Air-Mouse, Live Voice, Apps, Files, and Media.

### 7. In-App YouTube Player & Daily News Briefing
- **In-App YouTube:** Searches and plays videos inside a floating draggable glass panel with voice playback controls.
- **News Source Comparison:** Aggregates Turkish outlets (BBC Türkçe, AA, TRT, NTV, Habertürk, Sözcü, Cumhuriyet, DW Türkçe, Euronews), groups stories, and compares outlet framing.

---

## Tech Stack

| Component | Technology |
| :--- | :--- |
| **Desktop Shell** | Electron 43 (Windows, context-isolated preload, DPAPI safeStorage) |
| **Frontend** | React 19 (TypeScript) + Vite 8 |
| **3D Graphics** | Three.js + React Three Fiber + Custom GLSL Shaders |
| **AI & Agents** | Gemini Live API, Gemini / Claude / OpenAI / Local Ollama Router, MCP Client |
| **Storage** | Built-in SQLite (WAL) |
| **Hand Tracking** | Google MediaPipe Hand Landmarker + Win32 Native Input (`koffi`) |
| **Text-to-Speech** | Gemini TTS (HD) + Microsoft Edge Neural TTS |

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
