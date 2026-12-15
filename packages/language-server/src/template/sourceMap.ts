import type { CodeMapping } from '@volar/language-core';
import { scanTemplateActions, type TemplateAction } from './scanner';

export interface HostRange {
  start: number;
  end: number;
}

interface Interval {
  gStart: number;
  gEnd: number;
  sStart: number;
  sEnd: number;
  enabled: boolean;
}

function mappingEnabled(mapping: CodeMapping): boolean {
  const data = mapping.data;
  return Boolean(data.completion || data.navigation || data.format || data.verification || data.semantic);
}

function toIntervals(mappings: CodeMapping[]): Interval[] {
  const out: Interval[] = [];
  for (const mapping of mappings) {
    const genLengths = mapping.generatedLengths ?? mapping.lengths;
    for (let i = 0; i < mapping.sourceOffsets.length; i++) {
      const sStart = mapping.sourceOffsets[i];
      const sLen = mapping.lengths[i] ?? 0;
      const gStart = mapping.generatedOffsets[i] ?? 0;
      const gLen = genLengths[i] ?? sLen;
      out.push({
        gStart,
        gEnd: gStart + gLen,
        sStart,
        sEnd: sStart + sLen,
        enabled: mappingEnabled(mapping),
      });
    }
  }
  return out.sort((a, b) => a.gStart - b.gStart || a.gEnd - b.gEnd);
}

/**
 * Map a virtual range back to a host range, rejecting ranges that touch
 * placeholder-only regions or cross an action boundary. Zero-length insertions
 * are accepted only at an enabled boundary or inside enabled copied text.
 */
export function mapVirtualRangeToHost(
  mappings: CodeMapping[],
  start: number,
  end: number,
): HostRange | undefined {
  if (end < start) return undefined;
  const intervals = toIntervals(mappings);
  if (intervals.length === 0) return undefined;

  if (start === end) {
    // Any enabled interval that contains the offset (including boundaries) wins;
    // positions strictly inside a disabled placeholder are rejected.
    for (const interval of intervals) {
      if (!interval.enabled) continue;
      if (start < interval.gStart || start > interval.gEnd) continue;
      const delta = start - interval.gStart;
      const linearLen = interval.gEnd - interval.gStart;
      const sourceDelta = linearLen === 0 ? 0 : Math.round((delta * (interval.sEnd - interval.sStart)) / linearLen);
      const host = interval.sStart + sourceDelta;
      return { start: host, end: host };
    }
    return undefined;
  }

  // Non-empty range: find an enabled interval containing the start and walk
  // forward across contiguous enabled intervals until `end` is covered.
  let cursor = start;
  let hostStart: number | undefined;
  let hostEnd: number | undefined;
  while (cursor < end) {
    const interval = intervals.find((i) => i.enabled && cursor >= i.gStart && cursor < i.gEnd);
    if (!interval) return undefined;
    const delta = cursor - interval.gStart;
    const len = interval.gEnd - interval.gStart;
    const sourceLen = interval.sEnd - interval.sStart;
    if (len !== sourceLen) return undefined; // placeholder-style non-linear mapping
    if (hostStart === undefined) hostStart = interval.sStart + delta;
    const stepEnd = Math.min(end, interval.gEnd);
    const stepDelta = stepEnd - interval.gStart;
    hostEnd = interval.sStart + stepDelta;
    cursor = stepEnd;
  }
  if (hostStart === undefined || hostEnd === undefined) return undefined;
  return { start: hostStart, end: hostEnd };
}

/** Reject host edits that overlap action spans or land strictly inside an action. */
export function validateHostEdit(text: string, edit: HostRange, actions?: TemplateAction[]): boolean {
  const list = actions ?? scanTemplateActions(text);
  if (edit.end < edit.start) return false;
  if (edit.start === edit.end) {
    for (const action of list) {
      if (edit.start > action.start && edit.start < action.end) return false;
    }
    return true;
  }
  for (const action of list) {
    if (edit.start < action.end && edit.end > action.start) return false;
  }
  return true;
}

/** Formatting must preserve every action body and order byte-for-byte. */
export function actionsPreserved(before: string, after: string, delimiters?: { left: string; right: string }): boolean {
  const a = scanTemplateActions(before, delimiters);
  const b = scanTemplateActions(after, delimiters);
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].raw !== b[i].raw) return false;
  }
  return true;
}

/**
 * Validate a rename/code-action edit generated directly against host template
 * text. The edit must be non-empty and wholly inside one action's content body,
 * so it can never cross an action delimiter or edit placeholder-only regions.
 */
export function validateActionContentEdit(
  text: string,
  edit: HostRange,
  actions?: TemplateAction[],
  delimiters?: { left: string; right: string },
): boolean {
  if (edit.end <= edit.start) return false;
  const list = actions ?? scanTemplateActions(text, delimiters);
  return list.some((action) => edit.start >= action.contentStart && edit.end <= action.contentEnd);
}
