import { once } from 'node:events'
import { createDb, createPool } from '@hourmere/db'
import { createTlsAskServer } from './booking-domain-tls-listener.ts'
import { createTlsAdmission, type TlsSettings } from './booking-domain-tls-policy.ts'
import { checkTlsExpiry, createTlsQueue } from './booking-domain-tls-queue.ts'
import { closeServer } from './shutdown.ts'

/** Web role only. Neither an untrusted handshake flood nor a stalled edge
 * gets to consume a booking connection. Leave room for both probe lanes. */
export async function startBookingTls(settings: TlsSettings) {
  const db = createDb(
    createPool(settings.config.DATABASE_URL, {
      max: 10,
      connectionTimeoutMillis: 150,
      statement_timeout: 200,
      query_timeout: 300,
    }),
  )
  const { ask, invalidate } = createTlsAdmission(db, settings)
  const server = createTlsAskServer(settings.peer, ask)
  try {
    server.listen(settings.port, settings.bind)
    await once(server, 'listening')
  } catch (error) {
    await db.destroy()
    throw error
  }

  const run = createTlsQueue(db, settings, invalidate)
  function poll(task: () => Promise<void>, interval = 5000) {
    let running: Promise<void> | undefined
    function tick() {
      if (running) return
      running = task()
        .catch(() => console.error('ERROR booking-domain-tls: queue unavailable'))
        .finally(() => {
          running = undefined
        })
    }
    const timer = setInterval(tick, interval)
    tick()
    return () => {
      clearInterval(timer)
      return running
    }
  }
  const stopInitial = poll(async () => {
    if (!server.blocked()) await run('verified')
  })
  const stopMaintenance = poll(() => run('active'))
  const stopAlerts = poll(() => checkTlsExpiry(db), 12 * 60 * 60 * 1000)
  return {
    async close() {
      await Promise.all([
        stopInitial(),
        stopMaintenance(),
        stopAlerts(),
        closeServer(server),
      ]).finally(() => db.destroy())
    },
  }
}
