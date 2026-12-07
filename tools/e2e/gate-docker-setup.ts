import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'

const execute = promisify(execFile)

export async function waitForGateDocker(gateHome: string, runId: string, signal: AbortSignal) {
  try {
    for (;;) {
      const { stdout } = await execute(join(gateHome, 'bin', 'gate'), ['log', runId], { signal })
      // The gate records this line after the Docker job exits, including its cleanup trap.
      if (/^docker exit=\d+ \d+s$/m.test(stdout)) return
      await delay(1_000, undefined, { signal })
    }
  } catch {
    throw new Error(
      signal.aborted
        ? 'The gate Docker job did not finish before browser setup expired'
        : 'Browser setup could not read the gate Docker job status',
    )
  }
}

export default async function setup() {
  const { GATE_HOME, GATE_RUN_ID, PW_TEST_CONNECT_WS_ENDPOINT } = process.env
  if (process.platform !== 'linux' || !GATE_HOME || !GATE_RUN_ID || !PW_TEST_CONNECT_WS_ENDPOINT)
    return

  // Docker Compose adds and removes bridge interfaces on the shared Chrome host.
  // Wait before Playwright starts its tests, using the gate's existing Docker job limit.
  await waitForGateDocker(GATE_HOME, GATE_RUN_ID, AbortSignal.timeout(20 * 60_000))
}
