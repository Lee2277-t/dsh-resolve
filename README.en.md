# resolve

[![CI](https://github.com/Lee2277-t/resolve/actions/workflows/ci.yml/badge.svg)](https://github.com/Lee2277-t/resolve/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

> Formerly `dsh-resolve` (npm package name `@lee2277/dsh-resolve` is preserved for compatibility; GitHub redirects the old URL automatically).

English | [中文](README.md)

Turn one declarative edit spec into a finished DaVinci Resolve timeline — usable across **all AI harnesses** via stdio MCP (`bin/mcp-server.mjs`), as a standalone Node library (`src/build.mjs`), and as a DeepSeek Harness (DSH) plugin. The same spec drives two backends: `file` writes an importable `.fcpxml` for the free edition, `api` builds the timeline inside a running Resolve Studio project.

## What it does

Resolve's official scripting API is Studio-only: the free edition does not expose the scripting port, which also rules out every Resolve MCP built on that port. This plugin therefore ships two backends around one spec:

| Backend | When it is used | What it does |
|---|---|---|
| `file` | free edition (default) | writes `.fcpxml`, subtitle PNGs and a manifest, ready to import |
| `api` | Resolve Studio with local external scripting | builds the timeline in the open project, exports frames and starts renders |

`resolve_doctor` reports which backend is available, so upgrading to Studio requires no change to tool calls. On the free edition, `resolve_live` queues operations for a bridge script that runs inside Resolve's script panel.

Eleven tools: `resolve_doctor`, `resolve_help`, `resolve_build`, `resolve_preview`, `resolve_import`, `resolve_state`, `resolve_frame`, `resolve_render`, `resolve_py`, `resolve_live`, `resolve_live_status`.

## Requirements

- Node.js 20+
- Python 3.10+ with Pillow (media probing, subtitle PNGs)
- Optional: OpenCV (media probing), ffmpeg (`resolve_preview`)
- Optional: DaVinci Resolve Studio (the `api` backend)
- Windows; macOS and Linux are unverified

## Universal MCP Server (Antigravity / Claude Code / Codex / Cursor / OpenCode / DSH)

```json
{
  "mcpServers": {
    "resolve": {
      "command": "node",
      "args": ["/path/to/resolve/bin/mcp-server.mjs"]
    }
  }
}
```

## DSH Plugin Install

```bash
dsh plugin add github:Lee2277-t/resolve
```

Desktop manages its own profile: install via Settings → Plugins. Without DSH, `src/build.mjs` is a plain Node module that can generate a `.fcpxml` on its own.

## 30-second example

```json
{ "name": "Light and Motion", "width": 1920, "height": 1080, "fps": 25,
  "clips": [{ "file": "D:/media/a.mp4", "duration": 75 }],
  "titles": [{ "text": "Title", "at": 15, "duration": 60, "style": "center" }],
  "transitions": [{ "after": 0, "type": "Cross Dissolve", "duration": 12 }] }
```

Call `resolve_build({ spec })`, then import the generated timeline with *File › Import › Timeline…*. Times are frames by default; `"3s"` is accepted. `resolve_help` documents every field.

## Limits

- No independent music track, title animations, colour grading, speed changes or keyframes — faster by hand in Resolve, or Studio-only.
- The `api` backend was verified against Studio's scripting surface, but a full long-form `resolve_render` run has not been validated.
- Free-edition previews come from ffmpeg; without ffmpeg only image assets preview.

## License

MIT. See [LICENSE](LICENSE).
