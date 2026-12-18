import { createDb } from '@hourmere/db'
import type { TestDatabase } from '@hourmere/db/testing'
import { loadConfig } from './config.ts'
import { configureDeployment } from './entitlement-context.ts'

/** Pick up queued mail with a separately configured worker on the fixture's existing pool. */
export function notificationTestWorker(database: TestDatabase, deployment: string) {
  const config = loadConfig({
    DATABASE_URL: database.url,
    BETTER_AUTH_SECRET: 'synthetic'.repeat(4),
    HOURMERE_DEPLOYMENT: deployment,
    CLOUD_DEFAULT_PLAN: 'team',
    SIGNUP: 'open',
    FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
  })
  const db = createDb(database.pool)
  configureDeployment(db, config, false)
  return { db, followUpHostNotesEnabled: config.FOLLOW_UP_HOST_NOTES_ENABLED }
}
