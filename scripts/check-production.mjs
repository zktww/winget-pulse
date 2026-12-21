import { CATALOG_CATEGORIES, catalogPath } from '../src/shared/catalog.ts';
import { guidePaths } from '../src/shared/guides.ts';
import { PRESET_PACKS } from '../src/shared/presetPacks.ts';
import { createProductionRunner } from '../src/server/production-probes.ts';

export const runProductionChecks = createProductionRunner({ CATALOG_CATEGORIES, catalogPath, guidePaths, PRESET_PACKS });

export async function checkProduction(options = {}) {
  const result = await runProductionChecks({ report: console.log, ...options });
  return result.failed;
}

if (import.meta.main) {
  const scope = process.argv.includes('--basic') ? 'basic' : 'full';
  const summary = await runProductionChecks({
    scope,
    retry: process.argv.includes('--retry'),
    report(line) {
      console.log(line);
      const result = JSON.parse(line);
      if (result.name === 'etaArchive' && result.warning) {
        console.warn('::warning::ETA archive is at least 36 hours old. Check the daily observation workflow.');
      }
    }
  });
  console.log(JSON.stringify({ name: 'productionSummary', scope, ...summary }));
  if (summary.failed.includes('etaArchive')) {
    console.error('::error::ETA archive is missing, invalid or overdue. Check eta-daily.yml and the last successful artifact.');
  }
  if (summary.failed.length || summary.skipped.length) process.exitCode = 1;
}
