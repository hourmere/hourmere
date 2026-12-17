import { hkdfSync, randomUUID } from 'node:crypto'
import { link, lstat, open, readdir, readFile, unlink } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { decryptCredential, encryptCredential } from '@hourmere/calendars'
import { z } from 'zod'

const exclusion = z.strictObject({
  receipt: z.uuid(),
  generation: z.uuid(),
  scope: z.enum(['organization', 'account']),
  subject: z.uuid(),
  organization: z.uuid().nullable(),
  requestedAt: z.iso.datetime(),
})
export type Exclusion = z.infer<typeof exclusion>

export interface ExclusionStore {
  directory: string | undefined
  secret: string
}

async function directoryFor(store: ExclusionStore) {
  const dir = store.directory
  if (!dir || !isAbsolute(dir)) throw new Error('Missing restore exclusion directory')
  const info = await lstat(dir)
  if (!info.isDirectory() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.())
    throw new Error('Insecure restore exclusion directory')
  return dir
}

const key = (secret: string) =>
  Buffer.from(hkdfSync('sha256', secret, 'Hourmere deletion', 'restore-exclusion-v1', 32))

async function readEntry(dir: string, name: string, secret: string) {
  const path = join(dir, name)
  const info = await lstat(path)
  if (!info.isFile() || info.mode & 0o077 || info.uid !== process.getuid?.())
    throw new Error('Insecure restore exclusion')
  const value = decryptCredential(key(secret), name, await readFile(path))
  const entry = exclusion.parse(JSON.parse(value))
  if (name !== `${entry.receipt}.excluded`) throw new Error('Invalid restore exclusion')
  return entry
}

// Publish once with a hard link. Sync both the file and the containing directory
// before allowing the first destructive batch, including after a process crash.
export async function persistExclusion(store: ExclusionStore, data: Exclusion) {
  const dir = await directoryFor(store)
  const entry = exclusion.parse(data)
  const name = `${entry.receipt}.excluded`
  const path = join(dir, name)
  const temporary = join(dir, `${randomUUID()}.tmp`)
  const file = await open(temporary, 'wx', 0o600)
  try {
    try {
      await file.writeFile(encryptCredential(key(store.secret), name, JSON.stringify(entry)))
      await file.sync()
    } finally {
      await file.close()
    }
    try {
      await link(temporary, path)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      if (JSON.stringify(await readEntry(dir, name, store.secret)) !== JSON.stringify(entry))
        throw new Error('Conflicting restore exclusion')
    }
  } finally {
    await unlink(temporary)
  }
  const directory = await open(dir, 'r')
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

export async function readExclusions(store: ExclusionStore) {
  const dir = await directoryFor(store)
  const entries: Exclusion[] = []
  for (const name of await readdir(dir)) {
    if (name.endsWith('.tmp')) continue
    entries.push(await readEntry(dir, name, store.secret))
  }
  // Restore deleted teams before checking ownership in surviving spaces.
  return entries.sort((a, b) => Number(a.scope === 'account') - Number(b.scope === 'account'))
}
