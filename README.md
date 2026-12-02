# External Folder Auto-Importer

An Obsidian plugin that watches vault folders **and/or external desktop folders** (multiple entries supported), imports new files into your vault, and opens them automatically.

一个 Obsidian 插件：监听 **vault 内目录** 或 **桌面端外部目录**，把新文件自动导入 vault 并打开。

## Features / 功能

- Watch a vault-relative folder or an absolute external folder (external mode: desktop only)
- Import new files into a configurable vault folder, then open them automatically
- Recursive watching, extension filters, and ignore patterns
- Conflict policy: skip, overwrite, or save as a numbered copy
- File-stability check to avoid importing partially written files
- Open in a new tab, reading view, or source mode
- Startup option: open exactly the files newly imported at startup (N new files → N tabs, nothing new → nothing opened)
- Sidebar shortcuts, three modes: spread (four icons), collapsed into one menu (custom ear icon), or hidden
- Session pause: pause directory scanning until Obsidian restarts (resumes automatically on next launch)
- Commands: pause/resume scanning, reset import state, open import folder
- Optional debug log, no telemetry, no network access

## Installation

### Manual

1. Copy `main.js`, `manifest.json`, and `styles.css` into:
   `<vault>/.obsidian/plugins/external-folder-auto-importer/`
2. Restart Obsidian.
3. Enable **External Folder Auto-Importer** in Settings → Community plugins.

## Quick start

1. Open **Settings → External Folder Auto-Importer**.
2. Set **监听文件夹 / Watched folder**:
   - A vault path such as `Inbox`, or
   - An absolute desktop path such as `/Users/you/automaton/briefings`
3. Set **导入到 vault 的目录 / Import folder**.
4. Wait for the next poll (default every 5 s); a scan also runs once at startup.

## Settings

| Setting | Default | Description |
|---|---|---|
| Watched folders | empty | List of vault-relative paths, `/` (whole vault), or external absolute paths (external mode: desktop only) |
| Import folder | `Inbox` | Destination folder inside the vault |
| Extensions | `md` | Comma-separated; empty means no filter |
| Recursive | on | Include subfolders |
| Ignore patterns | empty | Comma/newline-separated substrings to skip |
| Conflict policy | skip | Skip / overwrite / numbered copy |
| Open on create | on | Open imported files automatically |
| Open all on batch | off | Open every file or only the newest |
| Open on startup | on | Open the files newly imported by the startup scan (N new → N tabs; none → none) |
| Startup count | 1 | When "open all on batch" is off: open the newest N of the new files |
| Sidebar shortcuts | spread | Ribbon: spread (four icons) / menu (one ear icon) / hidden |
| Poll interval | 5000 ms | External folder polling interval |
| Import history on first run | off | Avoid importing all existing files on first run |
| New tab | on | Open in a new tab |
| Reading view | on | Open in preview mode |
| Show notice | on | Show Obsidian notices |
| Debug log | off | Write diagnostics to `debug.log` |

## Commands

- **Pause/resume scanning (this session)** — stop directory scanning until Obsidian restarts; restarting Obsidian always resumes scanning
- **Reset import state** — forget all imported-file records
- **Open import folder** — reveal the vault import folder

## Notes

- External-folder mode uses desktop-only APIs. On mobile, keep the watched folder inside the vault.
- The plugin reads only the folder you configure and writes only inside your vault.
- No telemetry, analytics, ads, or network requests.

## Development

```bash
npm install
npm run build
```

## License

MIT
