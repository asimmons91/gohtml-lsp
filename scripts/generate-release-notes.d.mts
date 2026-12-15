export function generateReleaseNotes(version: string, options?: { repository?: string; changes?: string }): string;
export function validateReleaseNotes(content: string, version: string): string[];
export function writeReleaseNotes(version: string, outFile?: string, options?: { repository?: string; changes?: string }): { content: string; outFile: string };
