#!/usr/bin/env node
// Appends a binary verification report to the GitHub Actions step summary when available.
import fs from 'node:fs';

const reportFile = process.argv[2];
if (!reportFile) {
  console.error('usage: node scripts/binary-report-summary.mjs <report.json>');
  process.exit(2);
}
if (!fs.existsSync(reportFile)) {
  console.log(`[binary-report] ${reportFile} not found; skipping summary`);
  process.exit(0);
}
let report;
try {
  report = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
} catch (error) {
  console.error(`[binary-report] invalid JSON in ${reportFile}: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
const target = report.targetVerification ?? {};
const measurements = target.measurements ?? {};
const lines = [
  `### Binary verification: ${target.target ?? report.version ?? 'unknown'}`,
  '',
  `- version: \`${report.version ?? 'unknown'}\``,
  `- executable: \`${target.executable ?? 'unknown'}\``,
  `- size: ${measurements.sizeBytes ?? 'n/a'} bytes (${measurements.sizeMB ?? 'n/a'} MB)`,
  `- cold startup: ${measurements.coldStartupMs ?? 'n/a'} ms`,
  `- warm startup: ${measurements.warmStartupMs ?? 'n/a'} ms`,
  `- first helper extraction: ${measurements.firstHelperExtractionMs ?? 'n/a'} ms`,
  `- warm helper lookup: ${measurements.warmHelperPathMs ?? 'n/a'} ms`,
  `- server RSS: ${measurements.serverRssKB ?? 'n/a'} KiB`,
  `- packaged regression: ${target.packagedRegression === true ? 'passed' : 'n/a'}`,
  `- report: \`${reportFile}\``,
  '',
];
const summaryFile = process.env.GITHUB_STEP_SUMMARY;
if (summaryFile) fs.appendFileSync(summaryFile, `${lines.join('\n')}\n`, 'utf8');
console.log(lines.join('\n'));
