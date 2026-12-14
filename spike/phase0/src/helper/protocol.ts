export const HELPER_PROTOCOL_VERSION = '0.1.0';

export interface HelperPosition {
  line: number;
  character: number;
}

export interface HelperRange {
  start: HelperPosition;
  end: HelperPosition;
}

export interface HelperAction {
  start: HelperPosition;
  end: HelperPosition;
  raw: string;
  kind: 'comment' | 'block' | 'expression' | 'empty';
  keyword?: string;
  terminated: boolean;
}

export interface HelperDiagnostic {
  range: HelperRange;
  severity: number;
  code: string;
  message: string;
  source: string;
}

export interface InitializeParams {
  protocolVersion: string;
  rootUri?: string;
}

export interface InitializeResult {
  protocolVersion: string;
  helperVersion: string;
  capabilities: Record<string, boolean>;
}

export interface ParseTemplateParams {
  uri: string;
  text: string;
}

export interface ParseTemplateResult {
  actions: HelperAction[];
  diagnostics: HelperDiagnostic[];
}

export interface CompleteActionParams {
  uri: string;
  text: string;
  position: HelperPosition;
}

export interface HelperLocation {
  uri: string;
  range: HelperRange;
}

export interface HelperCompletionItem {
  label: string;
  kind: 'field' | 'method' | 'keyword' | 'function' | 'variable' | string;
  detail?: string;
  location?: HelperLocation;
}

export interface CompleteActionResult {
  status: 'ok' | 'unknown' | 'not-in-action' | 'unsupported' | string;
  reason?: string;
  dotType?: string;
  items: HelperCompletionItem[];
  replacement?: HelperRange;
}
