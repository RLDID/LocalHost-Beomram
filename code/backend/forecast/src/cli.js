import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { openForecastStore, seedDemo, seedGuardianDemo, readGuardianFrame, runFixtureGrid,
  importWeatherCollection, auditWeatherImport, importDepthFile, checkDepthFile } from './index.js';
import { ForecastValidationError } from './errors.js';

function required(values, key) {
  if (!values[key]?.trim()) throw new ForecastValidationError(`--${key} is required.`);
  return values[key];
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    db: { type: 'string' }, input: { type: 'string' }, lat: { type: 'string' }, lon: { type: 'string' },
    'site-code': { type: 'string' }, 'observed-at': { type: 'string' }, 'collected-at': { type: 'string' },
    mode: { type: 'string' }, 'run-id': { type: 'string' }, 'issued-at': { type: 'string' }, 'area-id': { type: 'string' },
    'archive-dir': { type: 'string' }, receipt: { type: 'string' }, 'site-id': { type: 'string' }, at: { type: 'string' },
    'scenario-id': { type: 'string' },
  } });
  const command = positionals[0];
  if (command === 'help' || !command) {
    console.log('Commands: demo [--db path], init --db path, ingest-rain --db path --input file, '
      + 'ingest-road --db path --input response.json --archive-dir directory --collected-at UTC, '
      + 'query-road --db path --site-code code --observed-at "YYYY-MM-DD HH:mm", '
      + 'ingest-weather --db path --input collection.json --archive-dir directory [--receipt receipt.json], '
      + 'audit-weather --db path --receipt receipt.json [--archive-dir directory], '
      + 'query --db path --lat number --lon number --mode fixture|live, guardian-demo --db path, '
      + 'query-guardian --db path --site-id id --at UTC [--scenario-id id], '
      + 'import-depth --db path --input model.json --archive-dir directory, '
      + 'link-depth-file --db path --input model.json --receipt old-receipt.json --archive-dir directory, '
      + 'query-depth-files --db path --run-id id, '
      + 'check-depth --db path --run-id id --site-id id --input observations.json, '
      + 'grid --db path --input file --run-id id --issued-at UTC --area-id id');
    return;
  }
  if (positionals.length !== 1 || !['demo', 'init', 'ingest-road', 'query-road', 'ingest-rain', 'ingest-weather', 'audit-weather',
    'query', 'guardian-demo', 'query-guardian', 'import-depth', 'link-depth-file', 'query-depth-files', 'check-depth', 'grid'].includes(command)) {
    throw new ForecastValidationError('Unknown command. Run help for usage.');
  }
  const filename = command === 'demo' ? (values.db ?? ':memory:') : required(values, 'db');
  // Queries use read-only connections so a typo cannot silently create an empty DB.
  if (command === 'link-depth-file') openForecastStore(filename, { readOnly: true }).close();
  const store = openForecastStore(filename, { readOnly: ['query-road', 'query', 'query-guardian', 'audit-weather',
    'query-depth-files', 'check-depth'].includes(command) });
  let result;
  try {
    switch (command) {
      case 'init': result = { status: 'initialized' }; break;
      case 'demo':
        seedDemo(store);
        result = store.readLatestForecast(35.54, 129.31, 'fixture');
        break;
      case 'query':
        result = store.readLatestForecast(Number(required(values, 'lat')), Number(required(values, 'lon')), required(values, 'mode'));
        break;
      case 'guardian-demo':
        result = seedGuardianDemo(store);
        break;
      case 'query-guardian':
        result = readGuardianFrame(store, { site_id: required(values, 'site-id'), at: required(values, 'at'),
          scenario_id: values['scenario-id'] });
        break;
      case 'ingest-rain':
        result = store.ingestRain(JSON.parse(readFileSync(required(values, 'input'), 'utf8')));
        break;
      case 'ingest-road':
        result = store.importRoadObservations({ inputPath: required(values, 'input'),
          archiveDirectory: required(values, 'archive-dir'), collectedAt: required(values, 'collected-at') });
        break;
      case 'query-road':
        result = store.readRoadObservations(required(values, 'site-code'), required(values, 'observed-at'));
        break;
      case 'ingest-weather':
        result = importWeatherCollection(store, {
          inputPath: required(values, 'input'), archiveDirectory: required(values, 'archive-dir'),
          ...(values.receipt === undefined ? {} : { receiptPath: required(values, 'receipt') }),
        });
        break;
      case 'audit-weather':
        result = auditWeatherImport(store, { receiptPath: required(values, 'receipt'),
          relocatedArchiveDirectory: values['archive-dir'] });
        break;
      case 'link-depth-file':
      case 'import-depth':
        result = importDepthFile(store, {
          inputPath: required(values, 'input'), archiveDirectory: required(values, 'archive-dir'),
          receiptPath: command === 'link-depth-file' ? required(values, 'receipt') : undefined,
        });
        break;
      case 'query-depth-files':
        result = store.readDepthFiles(required(values, 'run-id'));
        break;
      case 'check-depth':
        result = checkDepthFile(store, {
          inputPath: required(values, 'input'), runId: required(values, 'run-id'), siteId: required(values, 'site-id'),
        });
        break;
      case 'grid': {
        const input = JSON.parse(readFileSync(required(values, 'input'), 'utf8'));
        result = runFixtureGrid(store, { run_id: required(values, 'run-id'), issued_at: required(values, 'issued-at'),
          area_id: required(values, 'area-id'), grids: Array.isArray(input) ? input : [input] });
        break;
      }
    }
  } finally { store.close(); }
  console.log(JSON.stringify(result));
}

try { main(); }
catch (error) {
  const known = ['INVALID_INPUT', 'INVALID_COORDINATES', 'CONFLICT', 'SERVICE_UNAVAILABLE'].includes(error.code);
  console.error(JSON.stringify({ error: { code: known ? error.code : 'COMMAND_FAILED',
    message: known ? error.message : 'Check command arguments, input JSON and file access.' } }));
  process.exitCode = 1;
}
