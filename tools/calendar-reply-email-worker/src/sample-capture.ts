export interface CaptureBindings {
  CAPTURE_KEY: string
  CAPTURE_BUCKET: { put(id: string, data: Uint8Array<ArrayBuffer>): Promise<unknown> }
}

const encoder = new TextEncoder()
const ivBytes = 12

function captureKey(secret: string) {
  const bytes = Uint8Array.from(atob(secret), (c) => c.charCodeAt(0))
  if (bytes.length !== 32) throw new Error('Invalid capture key')
  return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
}

function algorithm(id: string, iv: Uint8Array<ArrayBuffer>) {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode(`hourmere-capture:v1:${id}`) }
}

// R2 holds only the fresh IV followed by authenticated ciphertext. Encrypt the
// SMTP envelope alongside the unmodified MIME, never as public object metadata.
export async function capture(
  { to, from }: { to: string; from: string },
  raw: Uint8Array,
  env: CaptureBindings,
) {
  const id = crypto.randomUUID()
  const iv = crypto.getRandomValues(new Uint8Array(ivBytes))
  const header = encoder.encode(`${JSON.stringify({ to, from })}\n`)
  const plaintext = new Uint8Array(header.length + raw.length)
  plaintext.set(header)
  plaintext.set(raw, header.length)
  const encrypted = await crypto.subtle.encrypt(
    algorithm(id, iv),
    await captureKey(env.CAPTURE_KEY),
    plaintext,
  )
  const object = new Uint8Array(ivBytes + encrypted.byteLength)
  object.set(iv)
  object.set(new Uint8Array(encrypted), ivBytes)
  await env.CAPTURE_BUCKET.put(id, object)
}

export async function decryptCapture(id: string, object: Uint8Array<ArrayBuffer>, secret: string) {
  const bytes = new Uint8Array(
    await crypto.subtle.decrypt(
      algorithm(id, object.subarray(0, ivBytes)),
      await captureKey(secret),
      object.subarray(ivBytes),
    ),
  )
  const end = bytes.indexOf(10)
  if (end < 0) throw new Error('Invalid capture')
  const envelope = new TextDecoder().decode(bytes.subarray(0, end))
  return { envelope, raw: bytes.subarray(end + 1) }
}
