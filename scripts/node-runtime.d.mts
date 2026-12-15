export const PINNED_NODE_VERSION: string;
export interface NodeRuntimeInfo {
  target: string;
  version: string;
  archive: string;
  archiveSha256: string;
  binaryPath: string;
  binaryName: string;
  binarySha256: string;
}
export function expectedNodeBinarySha256(label: string): string;
export function fetchNodeRuntime(label: string): Promise<NodeRuntimeInfo>;
