export interface ZipEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  mode: number;
  localHeaderOffset: number;
}
export function listZipEntries(file: string): ZipEntry[];
export function readZipEntry(file: string, entryOrName: ZipEntry | string, zipBuffer?: Buffer): Buffer;
export function extractZip(file: string, destDir: string): ZipEntry[];
export function findEntry(entries: ZipEntry[], predicate: (name: string) => boolean): ZipEntry | undefined;
