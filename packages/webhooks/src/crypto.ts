import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

const MAX_SIGNATURE_ENTRIES = 8

export const newWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`

/** A separate, stable environment key; never derived from calendar or sign-in secrets. */
function key(value: string): Buffer {
  const decoded = Buffer.from(value, 'base64')
  if (decoded.length !== 32 || decoded.toString('base64') !== value)
    throw new Error('Webhook encryption key must be 32 random bytes encoded as base64')
  return decoded
}

export function encryptWebhookSecret(
  secret: string,
  encryptionKey: string,
  id: string,
  org: string,
) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(encryptionKey), iv)
  cipher.setAAD(Buffer.from(`hourmere:webhook:v1:${org}:${id}`))
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()])
  return Buffer.concat([Buffer.from([1]), iv, cipher.getAuthTag(), encrypted])
}

export function decryptWebhookSecret(data: Buffer, encryptionKey: string, id: string, org: string) {
  if (data[0] !== 1 || data.length < 30) throw new Error('Webhook secret is unavailable')
  const cipher = createDecipheriv('aes-256-gcm', key(encryptionKey), data.subarray(1, 13))
  cipher.setAAD(Buffer.from(`hourmere:webhook:v1:${org}:${id}`))
  cipher.setAuthTag(data.subarray(13, 29))
  return Buffer.concat([cipher.update(data.subarray(29)), cipher.final()]).toString('utf8')
}

function webhookDigest(secret: string, timestamp: string, body: string | Buffer) {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(body)
}

export function webhookSignature(secret: string, timestamp: string, body: string): string {
  return `v1=${webhookDigest(secret, timestamp, body).digest('hex')}`
}

/** Verify the raw body after checking the timestamp against the receiver's tolerance. */
export function verifyWebhookSignature(
  secret: string,
  timestamp: string,
  body: string | Buffer,
  header: string,
): boolean {
  const entries = header.split(',', MAX_SIGNATURE_ENTRIES + 1)
  if (entries.length > MAX_SIGNATURE_ENTRIES) return false
  const candidates = entries
    .map((entry) => entry.trim())
    .filter((entry) => /^v1=[0-9a-f]{64}$/.test(entry))
  if (new Set(candidates).size !== candidates.length) return false
  const expected = webhookDigest(secret, timestamp, body).digest()
  return candidates.some((entry) => timingSafeEqual(expected, Buffer.from(entry.slice(3), 'hex')))
}
