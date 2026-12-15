import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { URI } from 'vscode-uri';
import type {
  CompletionItem,
  CompletionList,
  Diagnostic,
  Hover,
  InitializeResult,
  Position,
} from 'vscode-languageserver-protocol';

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
  method: string;
}

export function normalizeUri(uri: string): string {
  try {
    return URI.parse(uri).toString();
  } catch {
    return uri;
  }
}

export function fileUri(fsPath: string): string {
  return normalizeUri(pathToFileURL(fsPath).href);
}

class NormalizedDiagnosticsMap extends Map<string, Diagnostic[]> {
  constructor() {
    super();
  }

  set(uri: string, value: Diagnostic[]): this {
    return super.set(normalizeUri(uri), value);
  }

  get(uri: string): Diagnostic[] | undefined {
    return super.get(normalizeUri(uri));
  }

  has(uri: string): boolean {
    return super.has(normalizeUri(uri));
  }
}

export interface LspClientOptions {
  serverEntry: string;
  cwd: string;
  env?: NodeJS.ProcessEnv;
  args?: string[];
  command?: string[];
  initializationOptions?: unknown;
  capabilities?: Record<string, any>;
}

/**
 * Tiny Content-Length framed LSP client used by Phase 0 integration tests.
 * It speaks UTF-16 positions (the LSP default) and answers server requests
 * generically so Volar's server lifecycle does not stall.
 */
export class LspTestClient {
  private child: ChildProcessWithoutNullStreams | undefined;
  private buffer = Buffer.alloc(0);
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private readonly stderrChunks: string[] = [];
  serverCapabilities: InitializeResult['capabilities'] = {};
  diagnostics = new NormalizedDiagnosticsMap();
  publishDiagnosticsCount = 0;
  notifications: Array<{ method: string; params: any }> = [];

  constructor(private readonly options: LspClientOptions) {}

  async start(rootPath: string): Promise<InitializeResult> {
    const serverBin = process.env.GOHTML_TEST_SERVER_BIN;
    const command = this.options.command ?? (serverBin
      ? [serverBin, '--stdio', ...(this.options.args ?? [])]
      : [process.execPath, this.options.serverEntry, '--stdio', ...(this.options.args ?? [])]);
    const [executable, ...commandArgs] = command;
    const env = { ...process.env, ...this.options.env };
    if (serverBin && env.GOHTML_HELPER_BIN) {
      // In packaged-binary regression mode, exercise the embedded helper instead of
      // the source-checkout helper unless a test supplies a deliberate helper override.
      const sourceHelper = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '..', '..', '..', '..',
        'gohelper', 'bin',
        process.platform === 'win32' ? 'gohtml-go-helper.exe' : 'gohtml-go-helper',
      );
      if (path.resolve(env.GOHTML_HELPER_BIN) === sourceHelper) delete env.GOHTML_HELPER_BIN;
    }
    const child = spawn(executable, commandArgs, {
      cwd: this.options.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdout.on('data', (chunk: Buffer) => this.onData(chunk));
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      this.stderrChunks.push(chunk);
      if (process.env.GOHTML_LSP_TEST_VERBOSE) process.stderr.write(`[server] ${chunk}`);
    });
    child.on('exit', (code, signal) => {
      for (const [id, pending] of this.pending) {
        this.pending.delete(id);
        clearTimeout(pending.timer);
        pending.reject(new Error(`server exited code=${code} signal=${signal} during ${pending.method}`));
      }
    });
    const rootUri = pathToFileURL(rootPath).href;
    const result = await this.request<InitializeResult>('initialize', {
      processId: process.pid,
      rootUri,
      rootPath,
      workspaceFolders: [{ uri: rootUri, name: path.basename(rootPath) }],
      capabilities: {
        general: { positionEncodings: ['utf-16'] },
        workspace: {
          workspaceFolders: true,
          configuration: true,
          didChangeWatchedFiles: { dynamicRegistration: false },
        },
        textDocument: {
          synchronization: { dynamicRegistration: false },
          completion: {
            dynamicRegistration: false,
            completionItem: { snippetSupport: false, documentationFormat: ['plaintext', 'markdown'] },
          },
          hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
          publishDiagnostics: { relatedInformation: true },
          ...(this.options.capabilities?.textDocument ?? {}),
        },
        ...Object.fromEntries(
          Object.entries(this.options.capabilities ?? {})
            .filter(([key]) => key !== 'textDocument')
            .map(([key, value]) => [key, { ...(value ?? {}) }]),
        ),
      },
      initializationOptions: this.options.initializationOptions ?? {},
    });
    this.serverCapabilities = result.capabilities;
    this.notify('initialized', {});
    return result;
  }

  get stderr(): string {
    return this.stderrChunks.join('');
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  request<T>(method: string, params: unknown, timeoutMs = 30_000): Promise<T> {
    const child = this.child;
    if (!child) return Promise.reject(new Error('client not started'));
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`LSP request ${method} timed out after ${timeoutMs}ms\nserver stderr:\n${this.stderr.slice(-4000)}`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        method,
      });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  didOpen(uri: string, languageId: string, text: string, version = 1): void {
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId, version, text } });
  }

  didChangeFull(uri: string, text: string, version: number): void {
    this.notify('textDocument/didChange', {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  didClose(uri: string): void {
    this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  async completion(uri: string, position: Position, timeoutMs?: number): Promise<CompletionItem[]> {
    const result = await this.request<CompletionList | CompletionItem[] | null>(
      'textDocument/completion',
      { textDocument: { uri }, position, context: { triggerKind: 1 } },
      timeoutMs,
    );
    if (!result) return [];
    return Array.isArray(result) ? result : result.items;
  }

  async hover(uri: string, position: Position, timeoutMs?: number): Promise<Hover | null> {
    return this.request<Hover | null>('textDocument/hover', { textDocument: { uri }, position }, timeoutMs);
  }

  async diagnostic(uri: string, timeoutMs = 30_000): Promise<Diagnostic[]> {
    if (this.serverCapabilities.diagnosticProvider) {
      const result = await this.request<{ kind?: string; items?: Diagnostic[] }>(
        'textDocument/diagnostic',
        { textDocument: { uri } },
        timeoutMs,
      );
      return result.items ?? [];
    }
    return this.diagnostics.get(uri) ?? [];
  }

  async waitForDiagnostics(
    uri: string,
    predicate: (items: Diagnostic[]) => boolean,
    timeoutMs = 15_000,
  ): Promise<Diagnostic[]> {
    const existing = this.diagnostics.get(uri);
    if (existing && predicate(existing)) return existing;
    return new Promise<Diagnostic[]>((resolve, reject) => {
      const start = Date.now();
      const poll = setInterval(() => {
        const current = this.diagnostics.get(uri);
        if (current && predicate(current)) {
          clearInterval(poll);
          resolve(current);
        } else if (Date.now() - start > timeoutMs) {
          clearInterval(poll);
          reject(new Error(`timed out waiting for diagnostics on ${uri}; last=${JSON.stringify(current)}`));
        }
      }, 50);
      poll.unref?.();
    });
  }

  async dispose(): Promise<void> {
    if (!this.child) return;
    try {
      await this.request('shutdown', null, 3000);
    } catch {
      // ignore
    }
    try {
      this.notify('exit', null);
    } catch {
      // ignore
    }
    await new Promise<void>((resolve) => {
      const child = this.child;
      if (!child || child.exitCode !== null) return resolve();
      const timer = setTimeout(() => {
        child.kill();
        resolve();
      }, 1500);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    this.child = undefined;
  }

  private write(message: unknown): void {
    const child = this.child;
    if (!child || !child.stdin.writable) return;
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin.write(body);
  }

  private onData(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match) {
        this.buffer = this.buffer.subarray(headerEnd + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = headerEnd + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.subarray(start, start + length).toString('utf8');
      this.buffer = this.buffer.subarray(start + length);
      this.handleMessage(JSON.parse(body));
    }
  }

  private handleMessage(message: any): void {
    // Server-to-client request.
    if (message.method !== undefined && message.id !== undefined) {
      if (message.method === 'workspace/configuration') {
        const items = Array.isArray(message.params?.items) ? message.params.items : [];
        this.write({ jsonrpc: '2.0', id: message.id, result: items.map(() => null) });
      } else if (message.method === 'workspace/applyEdit') {
        this.write({ jsonrpc: '2.0', id: message.id, result: { applied: false } });
      } else {
        this.write({ jsonrpc: '2.0', id: message.id, result: null });
      }
      return;
    }
    // Response to our request.
    if (message.id !== undefined) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.error) {
        pending.reject(new Error(`${pending.method} failed (${message.error.code}): ${message.error.message}`));
      } else {
        pending.resolve(message.result);
      }
      return;
    }
    // Notification.
    if (message.method === 'textDocument/publishDiagnostics') {
      this.diagnostics.set(message.params.uri, message.params.diagnostics ?? []);
      this.publishDiagnosticsCount++;
      this.notifications.push({ method: message.method, params: message.params });
      return;
    }
    this.notifications.push({ method: message.method, params: message.params });
  }
}
