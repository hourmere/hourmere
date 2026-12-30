import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { decryptCapture } from '../src/sample-capture.ts'

async function download() {
  const [bucket, id, directory] = process.argv.slice(2)
  const { CAPTURE_KEY, ...env } = process.env
  if (
    !bucket ||
    !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
    !id ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(id) ||
    !directory ||
    !isAbsolute(directory) ||
    !CAPTURE_KEY
  ) {
    console.error(
      'Set CAPTURE_KEY and run npm run download -- <bucket> <uuid> <absolute-new-directory>',
    )
    process.exitCode = 1
    return
  }

  // Keep the key out of Wrangler and allow space for the envelope, IV and tag.
  const object = execFileSync(
    'wrangler',
    ['r2', 'object', 'get', `${bucket}/${id}`, '--remote', '--pipe'],
    {
      env,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    },
  )
  const { raw, envelope } = await decryptCapture(id, object, CAPTURE_KEY)
  await mkdir(directory, { mode: 0o700 })
  const options = { mode: 0o600, flag: 'wx' }
  await writeFile(join(directory, 'message.eml'), raw, options)
  await writeFile(join(directory, 'envelope.json'), envelope, options)
}

download().catch(() => {
  console.error('Capture download, decryption or private file creation failed.')
  process.exitCode = 1
})
