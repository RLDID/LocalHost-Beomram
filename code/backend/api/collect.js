import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { collectKmaWeather } from './kma-weather.js';
import {
  collectKmaWarningHistory, collectKmaWarningStatus, resolveKmaWarningHistory,
} from './kma-warnings.js';
import { collectFloodNotices, collectRiverLevels } from './hrfco.js';

const credentialNames = {
  weather: 'KMA_FORECAST_SERVICE_KEY',
  'warning-status': 'KMA_WARNING_SERVICE_KEY',
  'warning-history': 'KMA_WARNING_SERVICE_KEY',
  'river-levels': 'HRFCO_API_KEY',
  'flood-notices': 'HRFCO_API_KEY',
};
const publicCodes = new Set([
  'INVALID_CONFIGURATION', 'UPSTREAM_UNAVAILABLE', 'UPSTREAM_REJECTED', 'UPSTREAM_INVALID_RESPONSE',
]);

async function collect(mode, config, serviceKey) {
  switch (mode) {
    case 'weather':
      return collectKmaWeather({
        operation: config.operation,
        site: config.site,
        now: config.now === undefined ? undefined : new Date(config.now),
        serviceKey,
      });
    case 'warning-status':
      return collectKmaWarningStatus({ serviceKey });
    case 'warning-history': {
      const { areaCode, fromDate, toDate, warningType, stationId } = config;
      const history = await collectKmaWarningHistory({
        serviceKey, areaCode, fromDate, toDate, warningType, stationId,
      });
      const asOf = config.asOf === undefined ? new Date() : new Date(config.asOf);
      return {
        ...history,
        historyState: resolveKmaWarningHistory(history.records, { areaCode, warningType, asOf }),
      };
    }
    case 'river-levels':
      return collectRiverLevels({ serviceKey, stationCode: config.stationCode });
    case 'flood-notices':
      return collectFloodNotices({ serviceKey, date: config.date });
    default:
      throw new TypeError('Unknown collection operation.');
  }
}

try {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { config: { type: 'string' } },
  });
  const [mode] = positionals;
  if (positionals.length !== 1 || !Object.hasOwn(credentialNames, mode)) {
    throw new TypeError('Select a collection operation.');
  }
  const serviceKey = process.env[credentialNames[mode]];
  if (!serviceKey) throw new TypeError('A provider service key is required.');
  const config = values.config ? JSON.parse(await readFile(values.config, 'utf8')) : {};
  if (!config || Array.isArray(config) || typeof config !== 'object') {
    throw new TypeError('Expected a configuration object.');
  }
  const result = await collect(mode, config, serviceKey);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  const code = publicCodes.has(error?.code) ? error.code
    : error instanceof TypeError || error instanceof SyntaxError || error?.code === 'ENOENT'
      ? 'INVALID_CONFIGURATION' : 'COLLECTION_FAILED';
  console.error(JSON.stringify({ error: { code } }));
  process.exitCode = 1;
}
