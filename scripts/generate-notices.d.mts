import type { ReleaseInventory } from './release-inventory.mjs';

export function renderNotices(inventory: ReleaseInventory): string;
export function generateNotices(version?: string): string;
