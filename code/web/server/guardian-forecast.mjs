import { openForecastStore, seedGuardianDemo } from '../../backend/forecast/src/index.js'

/** An external published database is read-only. A standalone demo owns its seeded in-memory store. */
export function openGuardianForecast(databasePath) {
  if (databasePath) return openForecastStore(databasePath, {readOnly: true})
  const store = openForecastStore(':memory:')
  try {
    seedGuardianDemo(store)
    return store
  } catch (error) {
    store.close()
    throw error
  }
}
