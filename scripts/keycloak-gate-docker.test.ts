import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { waitForGateDocker } from '../tools/e2e/gate-docker-setup.ts'

it('waits for the gate Docker job to exit before starting browser tests', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hourmere-gate-docker-'))
  const bin = join(directory, 'bin')
  const summary = join(bin, 'summary')
  const queries = join(bin, 'queries')
  const controller = new AbortController()
  try {
    await mkdir(bin)
    await writeFile(summary, 'check exit=0 42s\ne2e-build exit=0 12s\n')
    await writeFile(queries, '')
    await writeFile(
      join(bin, 'gate'),
      `#!/bin/sh
set -eu
test "$1" = log && test "$2" = fixture-run
cat "$(dirname "$0")/summary"
echo read >> "$(dirname "$0")/queries"
`,
      { mode: 0o700 },
    )

    const ready = waitForGateDocker(directory, 'fixture-run', controller.signal)
    // Keep setup failures handled if an assertion stops this test before the wait resolves.
    void ready.catch(() => undefined)
    try {
      await expect.poll(() => readFile(queries, 'utf8'), { timeout: 3_000 }).toBe('read\nread\n')
      // A failed Compose job also exits and runs cleanup. The gate grades its exit separately.
      await writeFile(summary, 'check exit=0 42s\ndocker exit=1 30s\n')
      await expect(ready).resolves.toBeUndefined()
    } finally {
      controller.abort()
      await ready.catch(() => undefined)
    }
  } finally {
    await rm(directory, { recursive: true })
  }
})
