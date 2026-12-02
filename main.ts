import { promises as fsp } from "fs";
import {
  addIcon,
  App,
  FileSystemAdapter,
  FuzzySuggestModal,
  MarkdownView,
  Menu,
  Notice,
  Platform,
  Plugin,
  PluginSettingTab,
  Setting,
  setIcon,
  TAbstractFile,
  TFile,
  TFolder,
  WorkspaceLeaf,
} from "obsidian";

type ConflictPolicy = "skip" | "overwrite" | "rename";
type RibbonMode = "hidden" | "spread" | "menu";

interface ExternalFolderSettings {
  watchedFolders: string[];
  vaultImportFolder: string;
  extensions: string;
  recursive: boolean;
  ignorePatterns: string;
  openOnCreate: boolean;
  openAllOnCreate: boolean;
  openOnStartup: boolean;
  startupCount: number;
  openInNewTab: boolean;
  openInPreview: boolean;
  debounceMs: number;
  pollIntervalMs: number;
  importHistoryOnFirstRun: boolean;
  conflictPolicy: ConflictPolicy;
  showNotice: boolean;
  debugLog: boolean;
  ribbonMode: RibbonMode;
  importedFiles: Record<string, number>;
}

const DEFAULT_SETTINGS: ExternalFolderSettings = {
  watchedFolders: [],
  vaultImportFolder: "Inbox",
  extensions: "md",
  recursive: true,
  ignorePatterns: "",
  openOnCreate: true,
  openAllOnCreate: false,
  openOnStartup: true,
  startupCount: 1,
  openInNewTab: true,
  openInPreview: true,
  debounceMs: 1500,
  pollIntervalMs: 5000,
  importHistoryOnFirstRun: false,
  conflictPolicy: "skip",
  showNotice: true,
  debugLog: false,
  ribbonMode: "spread",
  importedFiles: {},
};

type ExternalEntry = {
  abs: string;
  rel: string;
  size: number;
  mtimeMs: number;
};

interface ElectronRemoteBridge {
  shell: { openPath: (path: string) => Promise<string> };
  dialog: {
    showOpenDialog: (options: {
      properties: string[];
    }) => Promise<{ canceled: boolean; filePaths: string[] }>;
  };
}

interface ElectronBridge {
  remote: ElectronRemoteBridge;
}

// Obsidian 1.15's icon table has "ear-off" but no plain "ear".
// Original hand-drawn ear icon (final choice, no slash, no dependency on Obsidian's icon set).
const EAR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M8.2 4.2 C5.2 6.2 4.6 10 6.2 14 C8 18.4 10.8 21.2 13.8 20.6 C16.4 20.1 17.2 17.4 15.6 15.4"/>' +
  '<path d="M10.8 8.2 C9.8 9.8 9.8 11.8 10.9 13.6"/>' +
  "</svg>";

// Same ear with a diagonal slash, shown only while scanning is paused.
const EAR_SVG_PAUSED = EAR_SVG.replace("</svg>", '<path d="M4.8 4.8 L19.2 19.2"/></svg>');

export default class ExternalFolderAutoImporterPlugin extends Plugin {
  settings: ExternalFolderSettings = { ...DEFAULT_SETTINGS };

  private pendingPaths = new Set<string>();
  private openTimer: number | null = null;
  private lastOpened: { path: string; at: number } | null = null;
  private suppressVaultOpens = false;
  private initialScanDone = false;
  private scanning = false;
  // Session-only: pause directory scanning until Obsidian restarts. Never persisted.
  private scanPaused = false;
  private scanRibbonEl: HTMLElement | null = null;
  private menuRibbonEl: HTMLElement | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    // Suppress vault-create opens from the very start: Obsidian can replay
    // file-create bursts (vault reconciliation) right after the plugin loads,
    // before layout-ready.
    this.suppressVaultOpens = true;
    void this.debug(
      `onload; external=${this.isExternalSource()}; desktop=${Platform.isDesktop}; version=${this.manifest.version}`,
    );

    this.addSettingTab(new ExternalFolderSettingTab(this.app, this));

    this.addCommand({
      id: "toggle-scan-pause",
      name: "暂停/恢复目录扫描（本次运行有效）",
      callback: () => this.commandToggleScanPause(),
    });

    this.addCommand({
      id: "reset-import-state",
      name: "重置导入记录",
      callback: () => void this.commandResetImportState(),
    });

    this.addCommand({
      id: "open-import-folder",
      name: "打开导入目录",
      callback: () => void this.openImportFolder(),
    });

    if (this.settings.ribbonMode === "spread") {
      this.addRibbonIcon("folder-open", "打开导入目录", () => void this.openImportFolder());
      this.addRibbonIcon("circle-power", "切换启动时自动打开（点击开/关）", () =>
        this.commandToggleOpenOnStartup(),
      );
      this.scanRibbonEl = this.addRibbonIcon(
        "circle-pause",
        "暂停扫描目录（本次运行有效）",
        () => this.commandToggleScanPause(),
      );
      this.addRibbonIcon("rotate-ccw", "重置导入记录", () => void this.commandResetImportState());
    } else if (this.settings.ribbonMode === "menu") {
      addIcon("efai-ear", EAR_SVG);
      addIcon("efai-ear-paused", EAR_SVG_PAUSED);
      this.menuRibbonEl = this.addRibbonIcon(
        "efai-ear",
        "External Folder Auto-Importer 快捷操作",
        (evt: MouseEvent) => this.showRibbonMenu(evt),
      );
    }

    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        this.onFileCreated(file);
      }),
    );

    if (this.isExternalSource() && Platform.isDesktop) {
      this.registerInterval(
        window.setInterval(
          () => {
            if (this.initialScanDone && !this.scanPaused) void this.scanExternal(true);
          },
          Math.max(1000, this.settings.pollIntervalMs),
        ),
      );
    } else if (this.isExternalSource() && !Platform.isDesktop) {
      new Notice("External Folder Auto-Importer：外部目录模式仅桌面端可用。");
    }

    this.app.workspace.onLayoutReady(async () => {
      void this.debug("layout ready");
      let startupNew: string[] = [];
      if (this.isExternalSource() && Platform.isDesktop) {
        try {
          startupNew = await this.scanExternal(false);
          void this.debug(`initial scan finished; new=${startupNew.length}`);
        } catch (error) {
          this.reportError("首次扫描失败", error);
        }
        this.initialScanDone = true;
      }
      window.setTimeout(() => {
        this.suppressVaultOpens = false;
      }, 3000);
      if (this.settings.openOnStartup && startupNew.length > 0) {
        try {
          await this.openStartupImports(startupNew);
        } catch (error) {
          this.reportError("启动时打开文件失败", error);
        }
      }
    });
  }

  onunload(): void {
    if (this.openTimer !== null) {
      window.clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    this.pendingPaths.clear();
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as
      | (Partial<ExternalFolderSettings> & { showRibbonIcons?: boolean; watchedFolder?: string })
      | null;
    this.settings = { ...DEFAULT_SETTINGS, ...(saved ?? {}) };
    if (!this.settings.importedFiles) this.settings.importedFiles = {};

    // Migrate the old boolean showRibbonIcons flag (pre-2.0.9) to ribbonMode.
    if (saved && typeof saved.showRibbonIcons === "boolean" && saved.ribbonMode === undefined) {
      this.settings.ribbonMode = saved.showRibbonIcons ? "spread" : "hidden";
    }

    // Migrate the pre-2.1.0 single watchedFolder string to the watchedFolders list.
    if (saved && !Array.isArray(saved.watchedFolders)) {
      const legacy = typeof saved.watchedFolder === "string" ? saved.watchedFolder : "";
      this.settings.watchedFolders = legacy.trim() ? [legacy] : [];
      // Import records used to be keyed by bare relative path; namespace them
      // with the single external source so they stay valid.
      const source = this.settings.watchedFolders.find((f) => this.isExternalPath(f));
      if (source && Object.keys(this.settings.importedFiles).length > 0) {
        const namespaced: Record<string, number> = {};
        for (const [key, sig] of Object.entries(this.settings.importedFiles)) {
          namespaced[`${source.trim()}\n${key}`] = sig;
        }
        this.settings.importedFiles = namespaced;
        void this.saveSettings();
      }
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private async debug(message: string): Promise<void> {
    if (!this.settings.debugLog || !Platform.isDesktop) return;
    try {
        const adapter = this.app.vault.adapter as FileSystemAdapter;
      const rel = `${this.app.vault.configDir}/plugins/external-folder-auto-importer/debug.log`;
      await fsp.appendFile(adapter.getFullPath(rel), `[${new Date().toISOString()}] ${message}\n`);
    } catch {
      // Debug logging must never break the plugin.
    }
  }

  private reportError(message: string, error: unknown): void {
    console.error(`[External Folder Auto-Importer] ${message}`, error);
    void this.debug(`${message}: ${String(error)}`);
    if (this.settings.showNotice) {
      const detail = error instanceof Error ? error.message : String(error);
      new Notice(`External Folder Auto-Importer：${message}（${detail}）`, 10000);
    }
  }

  private normalizeFolder(folder: string): string {
    return folder.trim().replace(/^\/+|\/+$/g, "");
  }

  private isExternalPath(folder: string): boolean {
    const value = folder.trim();
    return value !== "/" && (value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value));
  }

  private externalSources(): string[] {
    return this.settings.watchedFolders.map((f) => f.trim()).filter((f) => this.isExternalPath(f));
  }

  private isExternalSource(): boolean {
    return this.externalSources().length > 0;
  }

  private getImportFolder(): string {
    return this.normalizeFolder(this.settings.vaultImportFolder || "Inbox");
  }

  // Vault paths whose new files should be opened automatically. In external
  // mode this is the import folder; vault-mode entries add their own
  // prefixes; an empty string entry means the whole vault.
  private watchedVaultPrefixes(): string[] {
    const prefixes: string[] = [];
    if (this.isExternalSource()) prefixes.push(this.getImportFolder());
    for (const raw of this.settings.watchedFolders) {
      const value = raw.trim();
      if (!value || this.isExternalPath(value)) continue;
      prefixes.push(value === "/" ? "" : this.normalizeFolder(value));
    }
    return prefixes;
  }

  private extensionList(): string[] {
    return this.settings.extensions
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
  }

  private ignoreList(): string[] {
    return this.settings.ignorePatterns
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  private shouldIgnore(relPath: string): boolean {
    const lower = relPath.toLowerCase();
    return this.ignoreList().some((pattern) => lower.includes(pattern.toLowerCase()));
  }

  private isWatched(file: TFile): boolean {
    if (!this.isConfigured()) return false;

    const exts = this.extensionList();
    if (exts.length > 0 && !exts.includes(file.extension.toLowerCase())) {
      return false;
    }

    const prefixes = this.watchedVaultPrefixes();
    if (prefixes.includes("")) return true; // an explicit "/" means the whole vault
    return prefixes.some((prefix) => file.path.startsWith(prefix + "/"));
  }

  private isConfigured(): boolean {
    return this.settings.watchedFolders.some((f) => f.trim().length > 0);
  }

  private onFileCreated(file: TAbstractFile): void {
    if (!this.settings.openOnCreate) return;
    if (this.suppressVaultOpens) return;
    if (!(file instanceof TFile)) return;
    if (!this.isWatched(file)) return;

    this.pendingPaths.add(file.path);

    if (this.openTimer !== null) {
      window.clearTimeout(this.openTimer);
    }
    this.openTimer = window.setTimeout(() => {
      this.openTimer = null;
      void this.flushPending();
    }, Math.max(100, this.settings.debounceMs));
  }

  private async flushPending(): Promise<void> {
    const paths = Array.from(this.pendingPaths);
    this.pendingPaths.clear();

    const files = paths
      .map((path) => this.app.vault.getAbstractFileByPath(path))
      .filter((f): f is TFile => f instanceof TFile)
      .sort((a, b) => b.stat.mtime - a.stat.mtime);

    if (files.length === 0) return;

    if (this.settings.openAllOnCreate) {
      for (const file of files) {
        await this.openFile(file, true);
      }
      return;
    }

    await this.openFile(files[0]);
  }

  private parentFolder(path: string): string {
    const parts = path.split("/").filter(Boolean);
    parts.pop();
    return parts.join("/");
  }

  private async ensureVaultFolder(folder: string): Promise<void> {
    if (!folder) return;

    let current = "";
    for (const part of folder.split("/").filter(Boolean)) {
      current = current ? `${current}/${part}` : part;
      if (!this.app.vault.getAbstractFileByPath(current)) {
        await this.app.vault.createFolder(current);
      }
    }
  }

  private uniqueDestRel(destRel: string): string {
    const dot = destRel.lastIndexOf(".");
    const base = dot > 0 ? destRel.slice(0, dot) : destRel;
    const ext = dot > 0 ? destRel.slice(dot) : "";
    let n = 2;
    while (this.app.vault.getAbstractFileByPath(`${base} (${n})${ext}`)) {
      n += 1;
    }
    return `${base} (${n})${ext}`;
  }

  private async walkExternal(
    root: string,
    recursive: boolean,
    base: string,
  ): Promise<ExternalEntry[] | null> {
    const result: ExternalEntry[] = [];
    const dir = base ? `${root}/${base}` : root;

    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      // An unreadable root aborts the whole scan (e.g. drive unmounted);
      // an unreadable subfolder is skipped without pruning its records.
      return base ? [] : null;
    }

    for (const entry of entries) {
      const abs = base ? `${root}/${base}/${entry.name}` : `${root}/${entry.name}`;
      const rel = base ? `${base}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        if (recursive) {
          result.push(...((await this.walkExternal(root, recursive, rel)) ?? []));
        }
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.startsWith(".")) continue;

      try {
        const stat = await fsp.stat(abs);
        result.push({ abs, rel, size: stat.size, mtimeMs: stat.mtimeMs });
      } catch {
        // File vanished or is unreadable mid-walk; skip it instead of
        // aborting the entire scan.
        continue;
      }
    }

    return result;
  }

  private async scanExternal(openNew: boolean): Promise<string[]> {
    if (!Platform.isDesktop) return [];

    if (!this.isExternalSource()) return [];
    if (this.scanning) {
      void this.debug("scan skipped: already running");
      return [];
    }
    this.scanning = true;
    try {
      return await this.runScan(openNew);
    } finally {
      this.scanning = false;
    }
  }

  private async runScan(openNew: boolean): Promise<string[]> {
    const imported = { ...(this.settings.importedFiles ?? {}) };
    const exts = this.extensionList();
    const isFirstRun = Object.keys(this.settings.importedFiles ?? {}).length === 0;
    let changed = false;
    const newPaths: string[] = [];

    for (const source of this.externalSources()) {
      const walked = await this.walkExternal(source, this.settings.recursive, "");
      if (walked === null) {
        void this.debug(`scan aborted: source not readable: ${source}`);
        continue;
      }
      const entries = walked;
      void this.debug(`walk ok; source=${source}; entries=${entries.length}`);

      // Import records are namespaced per source folder so the same relative
      // path in different folders never collides. Prune only this source's keys.
      const prefix = `${source}\n`;
      const present = new Set(entries.map((entry) => entry.rel));
      for (const key of Object.keys(imported)) {
        if (key.startsWith(prefix) && !present.has(key.slice(prefix.length))) {
          delete imported[key];
          changed = true;
        }
      }

      const candidates: { entry: ExternalEntry; signature: number; stable: boolean; key: string }[] =
        [];
      for (const entry of entries) {
        const rel = entry.rel;
        if (this.shouldIgnore(rel)) continue;

        const ext = rel.includes(".") ? rel.split(".").pop()!.toLowerCase() : "";
        if (exts.length > 0 && !exts.includes(ext)) continue;

        const signature = Math.round(entry.mtimeMs);
        const key = `${source}\n${rel}`;
        if (imported[key] === signature) continue;

        if (!openNew && isFirstRun && !this.settings.importHistoryOnFirstRun) {
          imported[key] = signature;
          changed = true;
          continue;
        }

        candidates.push({ entry, signature, stable: !openNew, key });
      }

      // Stability checks run concurrently instead of a serial 700 ms wait per file.
      if (openNew && candidates.length > 0) {
        await Promise.all(
          candidates.map(async (candidate) => {
            await new Promise((resolve) => window.setTimeout(resolve, 700));
            try {
              const again = await fsp.stat(candidate.entry.abs);
              candidate.stable =
                again.size === candidate.entry.size &&
                Math.round(again.mtimeMs) === candidate.signature;
            } catch {
              candidate.stable = false;
            }
          }),
        );
      }

      for (const candidate of candidates) {
        if (!candidate.stable) {
          void this.debug(`unstable, skip: ${candidate.entry.rel}`);
          continue;
        }

        const rel = candidate.entry.rel;
        const folder = this.getImportFolder();
        const destRel = folder ? `${folder}/${rel}` : rel;
        const existing = this.app.vault.getAbstractFileByPath(destRel);
        let targetRel = destRel;

        if (existing) {
          if (this.settings.conflictPolicy === "skip") {
            void this.debug(`conflict skip: ${rel}`);
            continue;
          }
          if (this.settings.conflictPolicy === "rename") {
            targetRel = this.uniqueDestRel(destRel);
          }
        }

        try {
          await this.ensureVaultFolder(this.parentFolder(targetRel));
          const adapter = this.app.vault.adapter as FileSystemAdapter;
          await fsp.copyFile(candidate.entry.abs, adapter.getFullPath(targetRel));
          imported[candidate.key] = candidate.signature;
          changed = true;
          newPaths.push(targetRel);
          void this.debug(`imported: ${source} :: ${rel} -> ${targetRel}`);
        } catch (error) {
          this.reportError(`导入失败 ${rel}`, error);
        }
      }
    }

    if (changed) {
      this.settings.importedFiles = imported;
      await this.saveSettings();
    }

    if (!openNew || newPaths.length === 0 || !this.settings.openOnCreate) return newPaths;

    const files = newPaths
      .map((path) => this.app.vault.getAbstractFileByPath(path))
      .filter((f): f is TFile => f instanceof TFile)
      .sort((a, b) => b.stat.mtime - a.stat.mtime);

    if (this.settings.openAllOnCreate) {
      for (const file of files) {
        await this.openFile(file, true);
      }
      return newPaths;
    }

    await this.openFile(files[0]);
    return newPaths;
  }

  // Open exactly the files that were newly imported during the startup scan:
  // N new files -> N tabs, zero new files -> nothing opened.
  private async openStartupImports(newPaths: string[]): Promise<void> {
    const files = newPaths
      .map((path) => this.app.vault.getAbstractFileByPath(path))
      .filter((f): f is TFile => f instanceof TFile)
      .sort((a, b) => b.stat.mtime - a.stat.mtime);
    if (files.length === 0) return;

    const targets = this.settings.openAllOnCreate
      ? files
      : files.slice(0, Math.max(1, this.settings.startupCount));

    for (let i = 0; i < targets.length; i += 1) {
      await this.openFile(targets[i], i > 0 || this.settings.openInNewTab);
    }
    void this.debug(`startup opened ${targets.length} file(s)`);
  }

  private async openFile(file: TFile, forceNewTab = false): Promise<void> {
    const now = Date.now();
    if (this.lastOpened?.path === file.path && now - this.lastOpened.at < 3000) {
      return;
    }

    let leaf: WorkspaceLeaf;
    if (forceNewTab || this.settings.openInNewTab) {
      leaf = this.app.workspace.getLeaf("tab");
    } else {
      leaf =
        this.app.workspace.getActiveViewOfType(MarkdownView)?.leaf ??
        this.app.workspace.getLeaf(false);
    }

    await leaf.openFile(file, { active: true });
    // Record the dedupe timestamp only after a successful open, so a failed
    // open (e.g. file locked) does not block a retry within the window.
    this.lastOpened = { path: file.path, at: Date.now() };

    if (this.settings.openInPreview && leaf.view instanceof MarkdownView) {
      const state = leaf.view.getState();
      await leaf.setViewState({
        type: "markdown",
        state: { ...state, mode: "preview" },
      });
      void this.debug(`opened ${file.path} in preview`);
    } else {
      void this.debug(`opened ${file.path} in source/non-markdown`);
    }

    if (this.settings.showNotice) {
      new Notice(`已打开：${file.basename}`);
    }
  }

  private commandToggleScanPause(): void {
    this.scanPaused = !this.scanPaused;
    new Notice(
      this.scanPaused
        ? "External Folder Auto-Importer：已暂停扫描目录（本次运行有效，重启后自动恢复）"
        : "External Folder Auto-Importer：已恢复扫描目录",
    );
    void this.debug(`scan paused=${this.scanPaused}`);
    const scanTitle = this.scanPaused ? "恢复扫描目录" : "暂停扫描目录（本次运行有效）";
    if (this.scanRibbonEl) {
      this.scanRibbonEl.title = scanTitle;
      this.scanRibbonEl.setAttribute("aria-label", scanTitle);
    }
    if (this.menuRibbonEl) {
      const menuTitle = this.scanPaused
        ? "External Folder Auto-Importer（扫描已暂停，点击恢复）"
        : "External Folder Auto-Importer 快捷操作";
      setIcon(this.menuRibbonEl, this.scanPaused ? "efai-ear-paused" : "efai-ear");
      this.menuRibbonEl.title = menuTitle;
      this.menuRibbonEl.setAttribute("aria-label", menuTitle);
    }
  }

  private async commandResetImportState(): Promise<void> {
    this.settings.importedFiles = {};
    await this.saveSettings();
    new Notice("External Folder Auto-Importer：导入记录已重置");
  }

  private commandToggleOpenOnStartup(): void {
    this.settings.openOnStartup = !this.settings.openOnStartup;
    void this.saveSettings().then(() => {
      new Notice(
        this.settings.openOnStartup
          ? "External Folder Auto-Importer：已恢复启动时自动打开"
          : "External Folder Auto-Importer：已停止启动时自动打开",
      );
    });
  }

  private showRibbonMenu(evt: MouseEvent): void {
    const menu = new Menu().setNoIcon();
    menu.addItem((item) =>
      item.setTitle("打开导入目录").onClick(() => void this.openImportFolder()),
    );
    menu.addItem((item) =>
      item
        .setTitle(
          this.settings.openOnStartup ? "停止启动时自动打开" : "恢复启动时自动打开",
        )
        .onClick(() => this.commandToggleOpenOnStartup()),
    );
    menu.addItem((item) =>
      item
        .setTitle(this.scanPaused ? "恢复扫描目录" : "本次暂停扫描目录")
        .onClick(() => this.commandToggleScanPause()),
    );
    menu.addItem((item) =>
      item.setTitle("重置导入记录").onClick(() => void this.commandResetImportState()),
    );
    menu.showAtMouseEvent(evt);
  }

  private async openImportFolder(): Promise<void> {
    const folder = this.getImportFolder();
    if (!folder) {
      new Notice("External Folder Auto-Importer：请先设置导入目录");
      return;
    }

    await this.ensureVaultFolder(folder);

    if (!Platform.isDesktop) {
      new Notice("External Folder Auto-Importer：打开目录仅桌面端可用");
      return;
    }

    try {
      const electron = (window as unknown as { require: (id: string) => ElectronBridge }).require("electron");
      await electron.remote.shell.openPath(
        (this.app.vault.adapter as FileSystemAdapter).getFullPath(folder),
      );
    } catch (error) {
      this.reportError("打开导入目录失败", error);
    }
  }

  async pickExternalFolder(onPick: (path: string) => void): Promise<void> {
    if (!Platform.isDesktop) {
      new Notice("External Folder Auto-Importer：外部目录选择仅桌面端可用");
      return;
    }

    try {
      const electron = (window as unknown as { require: (id: string) => ElectronBridge }).require("electron");
      const result = await electron.remote.dialog.showOpenDialog({
        properties: ["openDirectory"],
      });
      if (!result.canceled && result.filePaths?.length > 0) {
        onPick(result.filePaths[0]);
      }
    } catch (error) {
      this.reportError("无法打开文件夹选择器", error);
    }
  }
}

class FolderSuggestModal extends FuzzySuggestModal<TFolder> {
  private onChoose: (path: string) => void;

  constructor(app: App, onChoose: (path: string) => void) {
    super(app);
    this.onChoose = onChoose;
  }

  getItems(): TFolder[] {
    return this.app.vault.getAllLoadedFiles().filter((f): f is TFolder => f instanceof TFolder);
  }

  getItemText(item: TFolder): string {
    return item.path;
  }

  onChooseItem(item: TFolder): void {
    this.onChoose(item.path);
  }
}

class ExternalFolderSettingTab extends PluginSettingTab {
  plugin: ExternalFolderAutoImporterPlugin;

  constructor(app: App, plugin: ExternalFolderAutoImporterPlugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  /**
   * Persist settings after mutation, optionally redrawing the tab.
   * Keeps onChange callbacks synchronous so they satisfy void-return typings.
   */
  private applyChange(mutate: () => void, redraw = false): void {
    mutate();
    void this.plugin.saveSettings().then(
      () => {
        if (redraw) this.display();
      },
      () => {
        if (redraw) this.display();
      },
    );
  }

  /**
   * Declarative settings definitions are not adopted yet; the tab renders
   * imperatively in display() to stay compatible with older Obsidian versions.
   */
  getSettingDefinitions(): [] {
    return [];
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("监听文件夹")
      .setDesc(
        "留空表示不监听。每行一个：vault 内相对路径、/（整个 vault）或外部绝对路径（外部目录模式仅桌面端可用）；外部目录统一导入到下方目录，重名按冲突策略处理。",
      )
      .addExtraButton((button) =>
        button
          .setIcon("plus-circle")
          .setTooltip("添加监听文件夹")
          .onClick(() => {
            this.applyChange(() => {
              this.plugin.settings.watchedFolders.push("");
            }, true);
          }),
      );

    const watchedContainer = containerEl.createDiv();
    const renderWatchedFolders = (): void => {
      watchedContainer.empty();
      const folders = this.plugin.settings.watchedFolders;
      if (folders.length === 0) {
        new Setting(watchedContainer).setDesc("（未添加监听文件夹）");
      }
      folders.forEach((folder, index) => {
        new Setting(watchedContainer)
          .setName(`文件夹 ${index + 1}`)
          .addText((text) =>
            text
              .setPlaceholder("Inbox、/（整个 vault）或 /绝对路径")
              .setValue(folder)
              .onChange((value) => {
                this.applyChange(() => {
                  folders[index] = value;
                });
              }),
          )
          .addExtraButton((button) =>
            button
              .setIcon("folder")
              .setTooltip("选择 vault 目录")
              .onClick(() => {
                new FolderSuggestModal(this.app, (path) => {
                  this.applyChange(() => {
                    folders[index] = path;
                  }, true);
                }).open();
              }),
          )
          .addExtraButton((button) =>
            button
              .setIcon("hard-drive")
              .setTooltip("选择外部文件夹（桌面端）")
              .onClick(() => {
                void this.plugin.pickExternalFolder((path) => {
                  this.applyChange(() => {
                    folders[index] = path;
                  }, true);
                });
              }),
          )
          .addExtraButton((button) =>
            button
              .setIcon("circle-x")
              .setTooltip("移除")
              .onClick(() => {
                this.applyChange(() => {
                  folders.splice(index, 1);
                }, true);
              }),
          );
      });
    };
    renderWatchedFolders();

    new Setting(containerEl)
      .setName("导入到 vault 的目录")
      .setDesc("外部目录模式下，新文件会复制到这里再打开。")
      .addText((text) =>
        text
          .setPlaceholder("Inbox")
          .setValue(this.plugin.settings.vaultImportFolder)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.vaultImportFolder = value;
            });
            }),
      )
      .addExtraButton((button) =>
        button
          .setIcon("folder")
          .setTooltip("选择 vault 目录")
          .onClick(() => {
            new FolderSuggestModal(this.app, (path) => {
              this.applyChange(() => {
                this.plugin.settings.vaultImportFolder = path;
              }, true);
            }).open();
          }),
      );

    new Setting(containerEl)
      .setName("文件扩展名")
      .setDesc("逗号分隔，例如 md,txt；留空表示不限制扩展名。")
      .addText((text) =>
        text
          .setPlaceholder("md")
          .setValue(this.plugin.settings.extensions)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.extensions = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("递归监听子目录")
      .setDesc("关闭时只监听监听文件夹的第一层。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.recursive)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.recursive = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("忽略规则")
      .setDesc("逗号或换行分隔；路径中包含任一关键词的文件会被跳过。")
      .addTextArea((text) =>
        text
          .setPlaceholder("tmp, .DS_Store")
          .setValue(this.plugin.settings.ignorePatterns)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.ignorePatterns = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("同名文件冲突策略")
      .setDesc("目标文件已存在时：跳过、覆盖，或另存为带编号的副本。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("skip", "跳过（保留 vault 文件）")
          .addOption("overwrite", "覆盖")
          .addOption("rename", "另存为副本")
          .setValue(this.plugin.settings.conflictPolicy)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.conflictPolicy = value as ConflictPolicy;
            });
            }),
      );

    new Setting(containerEl)
      .setName("新文件时自动打开")
      .setDesc("导入完成后自动打开新文件。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openOnCreate)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.openOnCreate = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("批量导入时打开全部")
      .setDesc("关闭时只打开修改时间最新的一个。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openAllOnCreate)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.openAllOnCreate = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("启动时打开新导入的文件")
      .setDesc("布局就绪后扫描外部目录，打开本次新导入的文件（新增几个打开几个）；没有新文件则不打开。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openOnStartup)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.openOnStartup = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("启动时打开数量")
      .setDesc("仅当「批量导入时打开全部」关闭时生效：启动时打开本次新导入文件中最新的前 N 个。")
      .addText((text) =>
        text
          .setPlaceholder("1")
          .setValue(String(this.plugin.settings.startupCount))
          .onChange((value) => {
            const parsed = Number.parseInt(value, 10);
            this.applyChange(() => {
              this.plugin.settings.startupCount = Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
            });
          }),
      );

    new Setting(containerEl)
      .setName("外部目录轮询间隔（毫秒）")
      .setDesc("仅外部目录生效；修改后需重启 Obsidian。")
      .addText((text) =>
        text
          .setPlaceholder("5000")
          .setValue(String(this.plugin.settings.pollIntervalMs))
          .onChange((value) => {
            const parsed = Number.parseInt(value, 10);
            this.applyChange(() => {
              this.plugin.settings.pollIntervalMs =
                Number.isFinite(parsed) && parsed >= 1000 ? parsed : 5000;
            });
          }),
      );

    new Setting(containerEl)
      .setName("首次运行导入历史文件")
      .setDesc("关闭时只记录已有文件，之后新生成的才导入；开启会把历史文件全部复制进 vault。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.importHistoryOnFirstRun)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.importHistoryOnFirstRun = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("在新标签页打开")
      .setDesc("关闭时复用当前 Markdown 标签页。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openInNewTab)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.openInNewTab = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("以阅读模式打开")
      .setDesc("关闭时以源码/编辑模式打开。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.openInPreview)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.openInPreview = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("打开时显示通知")
      .setDesc("每次自动打开文件后弹出 Obsidian 通知。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.showNotice)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.showNotice = value;
            });
            }),
      );

    new Setting(containerEl)
      .setName("侧边栏快捷方式")
      .setDesc("不显示、四个图标全部铺开在侧边栏，或收进一个二级菜单；修改后需重载插件生效。")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("hidden", "不显示")
          .addOption("spread", "全部铺开")
          .addOption("menu", "收进二级菜单")
          .setValue(this.plugin.settings.ribbonMode)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.ribbonMode = value as RibbonMode;
            });
          }),
      );

    new Setting(containerEl)
      .setName("写入调试日志")
      .setDesc("开启后在插件数据目录写入 debug.log（位于配置文件夹下），用于排查问题。")
      .addToggle((toggle) =>
        toggle
          .setValue(this.plugin.settings.debugLog)
          .onChange((value) => {
            this.applyChange(() => {
              this.plugin.settings.debugLog = value;
            });
            }),
      );
  }
}
