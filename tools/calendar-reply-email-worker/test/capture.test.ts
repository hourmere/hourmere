import { expect, it, vi } from 'vitest'
import { capture, decryptCapture } from '../src/sample-capture.ts'

const envelope = { to: 'rsvp+sample@example.test', from: 'guest@example.test' }
const raw = new Uint8Array([
  ...new TextEncoder().encode('Subject: private\r\n\r\nsample body'),
  0,
  255,
])
const secret = btoa('a'.repeat(32))

function bucket() {
  return { put: vi.fn(async (_id: string, _data: Uint8Array<ArrayBuffer>) => {}) }
}

it('captures the envelope and exact MIME privately under fresh object IDs and IVs', async () => {
  const store = bucket()
  const bindings = { CAPTURE_BUCKET: store, CAPTURE_KEY: secret }
  await capture(envelope, raw, bindings)
  await capture(envelope, raw, bindings)
  expect(store.put).toHaveBeenCalledTimes(2)
  const [first, second] = store.put.mock.calls
  if (!first || !second) throw new Error('Missing captures')
  const [id, object] = first
  expect(first).toHaveLength(2)
  expect(id).toMatch(/^[a-f0-9-]{36}$/)
  expect(id).not.toBe(second[0])
  expect(object.subarray(0, 12)).not.toEqual(second[1].subarray(0, 12))
  const stored = new TextDecoder().decode(object)
  for (const value of [envelope.to, envelope.from, 'Subject: private', 'sample body']) {
    expect(stored).not.toContain(value)
  }
  const decoded = await decryptCapture(id, object, secret)
  expect(JSON.parse(decoded.envelope)).toEqual(envelope)
  expect(decoded.raw).toEqual(raw)
  await expect(decryptCapture(second[0], object, secret)).rejects.toThrow()
  await expect(decryptCapture(id, object, btoa('b'.repeat(32)))).rejects.toThrow()
  object[12] = (object[12] ?? 0) ^ 1
  await expect(decryptCapture(id, object, secret)).rejects.toThrow()
})

it('does not write samples with an invalid AES-256 key', async () => {
  const store = bucket()
  await expect(
    capture(envelope, raw, { CAPTURE_BUCKET: store, CAPTURE_KEY: btoa('a'.repeat(16)) }),
  ).rejects.toThrow()
  expect(store.put).not.toHaveBeenCalled()
})
