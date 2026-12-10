<div align="center">
  <img src="web/public/icon.svg" alt="Fovea logo" width="72" />
  <h1>Fovea</h1>
  <p><strong>A calm, simple Markdown editor for your own plain-text files — available as a macOS and Windows desktop app and a self-hosted web app / PWA.</strong></p>
</div>

![Fovea across different color palettes](docs/screenshots/FoveaScreenshot.png)

> [!NOTE]
> **Built with AI:** This application is coded by AI. A human guided the ideas, design, and testing, while the codebase itself was written with AI coding assistants.

Fovea works directly on a regular folder of `.md` files. There is no proprietary database or lock-in — your notes stay plain Markdown files on your own machine or server, ready to use alongside Obsidian or any other text editor.

## Why "Fovea"?

The **fovea** (*fovea centralis*) is the tiny spot at the center of the human eye responsible for sharp, focused vision — the exact part you rely on when reading and writing. That is the idea behind Fovea (and its eye-inspired logo): a quiet space that keeps your attention on your words, without clutter getting in the way.

## What Fovea does

- **Live-view Markdown editor & Reading Mode:** Write in a clean live-view editor with autosave, or switch to Reading Mode (`⌘/Ctrl+E`) with collapsible sections. Includes focus and typewriter mode, smooth cursor, callouts, tables, and an image lightbox.
- **Your files, your folder:** Works directly on a folder of `.md` files (compatible with standard Markdown and Obsidian), watches for external changes on disk, and includes a trash bin with undo.
- **Handy built-in tools:** Kanban boards, Excalidraw sketches, Markdown templates (`{{date}}`, `{{time}}`, `{{title}}`), a Timeline view, quick and full-text search, and built-in image and PDF viewing.
- **Desktop + Web / PWA:** Run it as a native desktop app for macOS and Windows (Tauri v2) with tabs, or self-host it with Docker as a web app and mobile PWA for quick capture on the go.
- **Themes & languages:** Switch between light and dark mode, pick from multiple color palettes, and use the interface in English or Swedish.
- **Optional AI prompt bar:** Off by default. If you want it, you can connect Gemini, OpenAI, OpenRouter, or a local Ollama instance.

## Light & dark mode

| Light mode | Dark mode |
| :---: | :---: |
| <img src="docs/screenshots/Lightmode.png" alt="Fovea macOS desktop app in light mode" width="420" /> | <img src="docs/screenshots/Darkmode.png" alt="Fovea macOS desktop app in dark mode" width="420" /> |

## Getting started

### macOS desktop app

Because I don't have an Apple Developer account, the macOS app is not signed or notarized by Apple. On first launch, macOS Gatekeeper will say the app is damaged or from an unidentified developer.

To open it:

1. Move `Fovea.app` to your `Applications` folder.
2. Open **Terminal** and clear the macOS quarantine attribute:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Fovea.app
   ```

3. Open Fovea normally.

### Windows desktop app

Download the latest `Fovea_*_x64-setup.exe` installer from [GitHub Releases](https://github.com/HerrWallen/fovea/releases) and run it.

Because the installer is not code-signed, Windows SmartScreen may show a warning on first run. Click **More info** → **Run anyway** to install Fovea.

### Self-hosting with Docker

Fovea ships with [`compose.yaml`](compose.yaml) and [`.env.example`](.env.example), and publishes multi-arch images (`linux/amd64`, `linux/arm64`) to `ghcr.io/herrwallen/fovea:latest`.

1. Copy `.env.example` to `.env` (or configure the environment variables in `compose.yaml`), and point your volume to your Markdown folder.
2. Generate the required `AUTH_PASSWORD_HASH` and `SESSION_SECRET`:

   ```bash
   docker compose run --rm fovea node server/dist/hash-password.js
   openssl rand -hex 32
   ```

3. Start the container (using the published image in `compose.yaml` or building locally):

   ```bash
   docker compose up -d --build
   ```

### Local development & building from source

Requires **Node.js 22+** (and **Rust** + **Xcode Command Line Tools** on macOS, or **Visual Studio C++ Build Tools** on Windows, if building the desktop app).

```bash
npm install

# Run the web app (server + client) in development mode
npm run dev

# Run the desktop app in development mode
npm run desktop:dev

# Build the desktop app
npm run desktop:build
```

## Tech stack

TypeScript fullstack with **Node.js (Fastify)**, **React**, **Vite**, and **CodeMirror 6**, plus **Tauri v2 (Rust)** for the macOS and Windows desktop apps.

## Links & license

- [Changelog](CHANGELOG.md)
- [License (MIT)](LICENSE)
- [Third-party notices](THIRD-PARTY-NOTICES)
