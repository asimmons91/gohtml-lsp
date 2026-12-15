import type { ReleaseInventory } from './release-inventory.mjs';

export interface CycloneDxSbom {
  bomFormat: 'CycloneDX';
  specVersion: '1.5';
  serialNumber: string;
  version: number;
  metadata: {
    timestamp: string;
    lifecycles: { phase: string }[];
    tools: { vendor: string; name: string; version: string }[];
    component: {
      type: string;
      'bom-ref': string;
      name: string;
      version: string;
      licenses: unknown[];
      purl: string;
    };
  };
  components: any[];
  dependencies: { ref: string; dependsOn: string[] }[];
}

export function buildSbom(version?: string, inventory?: ReleaseInventory): CycloneDxSbom;
export function validateSbom(sbom: CycloneDxSbom | unknown, version: string, inventory?: ReleaseInventory): string[];
export function writeSbom(version?: string, outFile?: string): { sbom: CycloneDxSbom; outFile: string };
