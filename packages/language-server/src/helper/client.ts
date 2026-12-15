import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import {
  PROTOCOL_VERSION,
  type CodeActionParams,
  type CodeActionResult,
  type CompleteActionParams,
  type CompletionResult,
  type ConfigureParams,
  type ConfigureResult,
  type DefinitionParams,
  type DefinitionResult,
  type DiagnosticsParams,
  type DiagnosticsResult,
  type DocumentLinksParams,
  type DocumentLinksResult,
  type DocumentSymbolsParams,
  type DocumentSymbolsResult,
  type FoldingRangeParams,
  type FoldingRangesResult,
  type FormatParams,
  type FormatResult,
  type HoverParams,
  type HoverResult,
  type InitializeResult,
  type ParseTemplateParams,
  type ParseTemplateResult,
  type PrepareRenameParams,
  type PrepareRenameResult,
  type ProjectIndexedNotification,
  type ProjectStatusParams,
  type ProjectStatusResult,
  type ReferencesParams,
  type ReferencesResult,
  type RenameParams,
  type RenameResult,
  type SignatureHelpParams,
  type SignatureHelpResult,
} from '../../../protocol/src/index';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

interface RpcResponse {
  jsonrpc: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

export interface HelperClientOptions {
  binPath: string;
  cwd?: string;
  requestTimeoutMs?: number;
  log?: (message: string) => void;
  onNotification?: (method: string, params: unknown) => void;
}

/**
 * NDJSON JSON-RPC 2.0 client for the native Go helper. The helper starts
 * lazily, is restarted after a crash, and never blocks server startup.
 */
export class HelperClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private lines: Interface | undefined;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private ready: Promise<InitializeResult> | undefined;
  private timeoutMs: number;
  private binPath: string;
  private cwd: string | undefined;
  private readonly log: (message: string) => void;
  private notificationHandler: ((method: string, params: unknown) => void) | undefined;
  private disposed = false;

  constructor(options: HelperClientOptions) {
    this.binPath = options.binPath;
    this.cwd = options.cwd;
    this.timeoutMs = options.requestTimeoutMs ?? 10_000;
    this.log = options.log ?? ((message) => console.error(`[gohtml-helper-client] ${message}`));
    this.notificationHandler = options.onNotification;
  }

  /** Update discovery/timeout settings; restarts the helper if the binary changed. */
  updateOptions(options: { binPath?: string; cwd?: string; requestTimeoutMs?: number }): void {
    let restart = false;
    if (options.binPath && options.binPath !== this.binPath) {
      this.binPath = options.binPath;
      restart = true;
    }
    if (options.cwd !== undefined && options.cwd !== this.cwd) {
      this.cwd = options.cwd;
      restart = true;
    }
    if (options.requestTimeoutMs !== undefined) this.timeoutMs = options.requestTimeoutMs;
    if (restart) this.resetChild('helper launch options changed');
  }

  setNotificationHandler(handler: (method: string, params: unknown) => void): void {
    this.notificationHandler = handler;
  }

  async initialize(): Promise<InitializeResult> {
    return this.ensureReady();
  }

  async configure(params: ConfigureParams): Promise<ConfigureResult> {
    return this.request<ConfigureResult>('configure', params);
  }

  async parseTemplate(params: ParseTemplateParams): Promise<ParseTemplateResult> {
    return this.request<ParseTemplateResult>('parseTemplate', params);
  }

  async completeAction(params: CompleteActionParams): Promise<CompletionResult> {
    return this.request<CompletionResult>('completeAction', params);
  }

  async hover(params: HoverParams): Promise<HoverResult> {
    return this.request<HoverResult>('hover', params);
  }

  async definition(params: DefinitionParams): Promise<DefinitionResult> {
    return this.request<DefinitionResult>('definition', params);
  }

  async diagnostics(params: DiagnosticsParams): Promise<DiagnosticsResult> {
    return this.request<DiagnosticsResult>('diagnostics', params);
  }

  async signatureHelp(params: SignatureHelpParams): Promise<SignatureHelpResult> {
    return this.request<SignatureHelpResult>('signatureHelp', params);
  }

  async references(params: ReferencesParams): Promise<ReferencesResult> {
    return this.request<ReferencesResult>('references', params);
  }

  async prepareRename(params: PrepareRenameParams): Promise<PrepareRenameResult> {
    return this.request<PrepareRenameResult>('prepareRename', params);
  }

  async rename(params: RenameParams): Promise<RenameResult> {
    return this.request<RenameResult>('rename', params);
  }

  async documentSymbols(params: DocumentSymbolsParams): Promise<DocumentSymbolsResult> {
    return this.request<DocumentSymbolsResult>('documentSymbols', params);
  }

  async foldingRanges(params: FoldingRangeParams): Promise<FoldingRangesResult> {
    return this.request<FoldingRangesResult>('foldingRanges', params);
  }

  async documentLinks(params: DocumentLinksParams): Promise<DocumentLinksResult> {
    return this.request<DocumentLinksResult>('documentLinks', params);
  }

  async codeActions(params: CodeActionParams): Promise<CodeActionResult> {
    return this.request<CodeActionResult>('codeActions', params);
  }

  async format(params: FormatParams): Promise<FormatResult> {
    return this.request<FormatResult>('format', params);
  }

  async projectStatus(params: ProjectStatusParams): Promise<ProjectStatusResult> {
    return this.request<ProjectStatusResult>('projectStatus', params);
  }

  private async request<T>(method: string, params: unknown): Promise<T> {
    await this.ensureReady();
    return this.rawRequest<T>(method, params);
  }

  private ensureReady(): Promise<InitializeResult> {
    if (this.disposed) return Promise.reject(new Error('helper client disposed'));
    if (!this.ready) {
      this.ready = this.spawnAndInitialize().catch((error) => {
        this.ready = undefined;
        throw error;
      });
    }
    return this.ready;
  }

  private async spawnAndInitialize(): Promise<InitializeResult> {
    if (this.disposed) throw new Error('helper client disposed');
    const child = this.spawnChild();
    try {
      const result = await this.rawRequest<InitializeResult>('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        rootUri: this.cwd,
      });
      if (result.protocolVersion !== PROTOCOL_VERSION) {
        throw new Error(
          `helper protocol mismatch: expected ${PROTOCOL_VERSION}, got ${result.protocolVersion}`,
        );
      }
      return result;
    } catch (error) {
      // A helper that failed initialization must not stay alive and be lost
      // when the next request spawns a replacement process.
      if (this.child === child) {
        this.resetChild(`helper initialization failed: ${String(error)}`);
      } else {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      throw error;
    }
  }

  private spawnChild(): ChildProcessWithoutNullStreams {
    this.log(`starting helper ${this.binPath}`);
    const winScript = process.platform === 'win32' && /\.(?:mjs|cjs|js)$/i.test(this.binPath);
    const child = spawn(winScript ? process.execPath : this.binPath, winScript ? [this.binPath] : [], {
      cwd: this.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.lines = lines;
    lines.on('line', (line) => this.handleLine(line));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/)) {
        if (line.trim()) this.log(`helper: ${line}`);
      }
    });
    child.on('error', (error) => this.handleExit(child, `spawn error: ${error.message}`));
    child.on('exit', (code, signal) => {
      if (!this.disposed) this.handleExit(child, `helper exited code=${code} signal=${signal}`);
    });
    return child;
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;
    let message: RpcResponse;
    try {
      message = JSON.parse(line) as RpcResponse;
    } catch (error) {
      this.log(`invalid helper response line: ${String(error)}`);
      return;
    }
    if (message.id === undefined || message.id === null) {
      if (message.method && this.notificationHandler) {
        try {
          this.notificationHandler(message.method, message.params);
        } catch (error) {
          this.log(`notification handler failed: ${String(error)}`);
        }
      }
      return;
    }
    const id = typeof message.id === 'number' ? message.id : Number(message.id);
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (message.error) {
      pending.reject(new Error(`${pending.method} failed (${message.error.code}): ${message.error.message}`));
    } else {
      pending.resolve(message.result);
    }
  }

  private closeLines(): void {
    try {
      this.lines?.close();
    } catch {
      // ignore
    }
    this.lines = undefined;
  }

  private rejectPending(reason: string): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new Error(`helper unavailable: ${reason}`));
    }
  }

  private handleExit(child: ChildProcessWithoutNullStreams, reason: string): void {
    // Ignore exit events from a helper we already replaced after a timeout.
    if (this.child !== child) return;
    this.log(reason);
    this.child = undefined;
    this.ready = undefined;
    this.closeLines();
    this.rejectPending(reason);
  }

  private resetChild(reason: string): void {
    const child = this.child;
    if (!child) return;
    this.handleExit(child, reason);
    try {
      child.kill();
    } catch {
      // ignore
    }
  }

  private rawRequest<T>(method: string, params: unknown): Promise<T> {
    const child = this.child;
    if (!child || child.killed || !child.stdin.writable) {
      return Promise.reject(new Error('helper process is not running'));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        const message = `helper request ${method} timed out after ${this.timeoutMs}ms`;
        reject(new Error(message));
        // The Go helper handles requests sequentially. Kill the stuck process so
        // queued requests fail fast and the next request starts a clean one.
        if (this.child === child) {
          this.resetChild(`${message}; restarting helper`);
        }
      }, this.timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        method,
      });
      child.stdin.write(payload + '\n', (error) => {
        if (!error) return;
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id);
          clearTimeout(pending.timer);
          pending.reject(error);
        }
      });
    });
  }

  /** Ask the helper to shut down, then terminate it. Never throws. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    const child = this.child;
    try {
      if (child && child.exitCode === null && this.ready) {
        await Promise.race([
          this.rawRequest('shutdown', {}).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 500)),
        ]);
      }
    } finally {
      this.disposed = true;
      this.ready = undefined;
      this.closeLines();
      try {
        child?.kill();
      } catch {
        // ignore
      }
      if (this.child === child) this.child = undefined;
      this.rejectPending('helper client disposed');
    }
  }

  kill(): void {
    this.disposed = true;
    const child = this.child;
    this.child = undefined;
    this.ready = undefined;
    this.closeLines();
    this.rejectPending('helper client killed');
    try {
      child?.kill();
    } catch {
      // ignore
    }
  }
}

export function isProjectIndexedNotification(params: unknown): params is ProjectIndexedNotification {
  return typeof params === 'object' && params !== null && 'rootUri' in params && 'state' in params;
}
