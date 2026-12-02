# Changelog

## 2.1.0

- Watch multiple folders: the watched-folder setting is now a list. Each entry can be a vault path, `/` (whole vault), or an external absolute path. Existing single-folder configs and import records migrate automatically.
- Import records are now namespaced per source folder, so identical relative paths in different watched folders never collide.
- Pausing scans is now visible: the ribbon menu icon switches to a slashed ear while scanning is paused, and its tooltip shows the paused state.
- Fixed: the dedupe timestamp for auto-open is recorded only after a successful open, so a failed open no longer blocks a retry.
- Fixed: a watched folder of `/` is now treated as "the whole vault" instead of being misdetected as an external path.


## 2.0.10

- Ribbon menu icon is now registered through Obsidian's official `addIcon` API instead of injecting SVG into the DOM.
- Removed an unnecessary type assertion in settings migration.


## 2.0.9

- Sidebar shortcuts: new "Sidebar shortcuts" setting with three modes — spread (four separate icons), collapsed into a single menu (custom hand-drawn ear icon, no slash), or hidden.
- Startup auto-open now opens exactly the files newly imported by the startup scan: N new files open N tabs, and nothing opens when nothing is new (previously it always opened the latest file regardless of new imports).
- The "scan now" command and shortcut became a session pause toggle: pause/resume directory scanning for the current run only; scanning resumes automatically after Obsidian restarts.


## 2.0.8

- Fixed the scan crash on load: `import("fs/promises")` does not resolve in Obsidian's renderer. File-system access now goes through a static `fs` import (compiled to `require("fs")`), which restores importing, conflict handling, and debug logging.

## 2.0.7

- A file that vanishes or is unreadable mid-scan is now skipped instead of aborting the whole scan.
- Error notices now include the underlying error message for easier diagnosis.

## 2.0.6

- Removed the plugin name from the settings heading (Obsidian shows it in the tab already); the desktop-only note moved into the watched-folder description.

## 2.0.5

- An empty watched-folder setting now means "do not watch" instead of "watch the whole vault". Enter `/` to watch the entire vault explicitly.
- Startup auto-open is skipped while no folder is configured, so a fresh install no longer pops "no files found" notices.
- Settings hint updated to explain the empty/`/` semantics.

## 2.0.4

- Fixed all `no-unsafe-*` lint warnings: the Electron bridge is now fully typed instead of `any`.
- Settings `onChange` callbacks no longer return floating Promises.
- Settings tab declares `getSettingDefinitions()` (declarative adoption pending; rendering stays imperative for backward compatibility).
- Debug-log description no longer hardcodes the `.obsidian` config folder name.
- Replaced the deprecated `builtin-modules` package with Node's built-in `node:module` list.

## 2.0.3

- Replaced `vault.getAllFolders()` with a `getAllLoadedFiles()`-based filter so the plugin works on Obsidian versions as old as the declared `minAppVersion`.
- Settings tab now uses `Setting.setHeading()` instead of a manually created heading element.

## 2.0.2

- Added a scan lock: overlapping external scans can no longer double-import files.
- File-stability checks now run concurrently instead of a serial 700 ms wait per file.
- Import records for external files that no longer exist are pruned on each scan, so `data.json` stays small.
- The initial scan no longer waits on stability checks.
- An unreadable external root (e.g. unmounted drive) aborts the scan instead of wiping import records.

## 2.0.1

- Set `isDesktopOnly` to `true` in `manifest.json` (the plugin uses Electron APIs).

## 2.0.0

- Repositioned as **External Folder Auto-Importer**.
- Added external-folder mode with desktop folder picker.
- Added conflict policy: skip / overwrite / numbered copy.
- Added file-stability check before importing.
- Added recursive watching, extension filters, and ignore patterns.
- Added commands: scan now, reset import state, open import folder.
- Added debug-log setting (off by default).
- Added explicit error reporting.
- Fixed reading-view mode not being applied.
- Fixed silent skip when a destination file already exists.

## 1.0.3

- Added diagnostic logging.

## 1.0.2

- Fixed reading-view mode.

## 1.0.1

- Added external absolute-folder watching and import.

## 1.0.0

- Initial release.
