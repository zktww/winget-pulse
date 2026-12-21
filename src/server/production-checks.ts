import { CATALOG_CATEGORIES, catalogPath } from '../shared/catalog.js';
import { guidePaths } from '../shared/guides.js';
import { PRESET_PACKS } from '../shared/presetPacks.js';
import { createProductionRunner } from './production-probes.js';

export { fullChecks, fullCheckCount, type ProductionCheckSummary } from './production-probes.js';

export const runProductionChecks = createProductionRunner({ CATALOG_CATEGORIES, catalogPath, guidePaths, PRESET_PACKS });
