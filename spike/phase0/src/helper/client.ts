import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import {
  HELPER_PROTOCOL_VERSION,
  type CompleteActionParams,
  type CompleteActionResult,
  type InitializeResult,
  type ParseTemplateParams,
  type ParseTemplateResult,
} from './protocol';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

interface RpcResponse {
  jsonrpc: string;
  id: number | string | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const DEFAULT_HELPER_REQUEST_TIMEOUT_MS = 60_000;

export interface HelperClientOptions {
  binPath: string;
  cwd?: string;
  requestTimeoutMs?: number;
  log?: (message: string) => void;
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
  private readonly timeoutMs: number;
  private readonly log: (message: string) => void;
  private disposed = false;

  constructor(private readonly options: HelperClientOptions) {
    this.timeoutMs = options.requestTimeoutMs ?? DEFAULT_HELPER_REQUEST_TIMEOUT_MS;
    this.log = options.log ?? ((message) => console.error(`[gohtml-helper-client] ${message}`));
  }

  async initialize(): Promise<InitializeResult> {
    return this.ensureReady();
  }

  async parseTemplate(params: ParseTemplateParams): Promise<ParseTemplateResult> {
    return this.request<ParseTemplateResult>('parseTemplate', params);
  }

  async completeAction(params: CompleteActionParams): Promise<CompleteActionResult> {
    return this.request<CompleteActionResult>('completeAction', params);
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
        protocolVersion: HELPER_PROTOCOL_VERSION,
        rootUri: this.options.cwd,
      });
      if (result.protocolVersion !== HELPER_PROTOCOL_VERSION) {
        throw new Error(
          `helper protocol mismatch: expected ${HELPER_PROTOCOL_VERSION}, got ${result.protocolVersion}`,
        );
      }
      return result;
    } catch (error) {
      // A helper that failed initialization must not stay alive and be lost
      // when the next request spawns a replacement process.
      if (this.child === child) {
        this.restartHelper(`helper initialization failed: ${String(error)}`);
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
    this.log(`starting helper ${this.options.binPath}`);
    const child = spawn(this.options.binPath, [], {
      cwd: this.options.cwd,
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
    if (message.id === null || message.id === undefined) return;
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

  private restartHelper(reason: string): void {
    const child = this.child;
    if (!child) return;
    this.log(reason);
    this.child = undefined;
    this.ready = undefined;
    this.closeLines();
    this.rejectPending(reason);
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
        this.restartHelper(`${message}; restarting helper`);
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
