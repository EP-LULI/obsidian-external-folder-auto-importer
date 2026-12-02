# External Folder Auto-Importer

An Obsidian plugin that watches a vault folder **or an external desktop folder**, imports new files into your vault, and opens them automatically.

一个 Obsidian 插件：监听 **vault 内目录** 或 **桌面端外部目录**，把新文件自动导入 vault 并打开。

## Features / 功能

- Watch a vault-relative folder or an absolute external folder (external mode: desktop only)
- Import new files into a configurable vault folder, then open them automatically
- Recursive watching, extension filters, and ignore patterns
- Conflict policy: skip, overwrite, or save as a numbered copy
- File-stability check to avoid importing partially written files
- Open in a new tab, reading view, or source mode
- Startup option to open the latest imported file(s)
- Commands: scan now, reset import state, open import folder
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
4. Click **立即扫描外部目录 / Scan now** or wait for the next poll.

## Settings

| Setting | Default | Description |
|---|---|---|
| Watched folder | empty | Vault-relative path or external absolute path |
| Import folder | `Inbox` | Destination folder inside the vault |
| Extensions | `md` | Comma-separated; empty means no filter |
| Recursive | on | Include subfolders |
| Ignore patterns | empty | Comma/newline-separated substrings to skip |
| Conflict policy | skip | Skip / overwrite / numbered copy |
| Open on create | on | Open imported files automatically |
| Open all on batch | off | Open every file or only the newest |
| Open on startup | on | Open the latest imported file at startup |
| Startup count | 1 | Number of latest files to open |
| Poll interval | 5000 ms | External folder polling interval |
| Import history on first run | off | Avoid importing all existing files on first run |
| New tab | on | Open in a new tab |
| Reading view | on | Open in preview mode |
| Show notice | on | Show Obsidian notices |
| Debug log | off | Write diagnostics to `debug.log` |

## Commands

- **Scan now** — immediately scan the external folder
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
