import { once } from 'node:events'
import { isIP } from 'node:net'
import { connect } from 'node:tls'

/** Only the operator's ingress IP can be dialled. The canonical claim name
 * supplies SNI and the certificate identity, never the network destination. */
export async function probeBookingDomainTls(address: string, name: string): Promise<Date> {
  const failure = new Error('Booking domain TLS probe failed')
  if (!isIP(address) || address.includes('%')) throw failure

  try {
    const socket = connect({ host: address, port: 443, servername: name, rejectUnauthorized: true })
    try {
      // Bound the whole handshake, even if a peer keeps trickling bytes.
      await once(socket, 'secureConnect', { signal: AbortSignal.timeout(15_000) })
      const cert = socket.getPeerX509Certificate()
      // In addition to Node's chain and hostname checks, require an explicit
      // DNS SAN for this name (no common-name fallback or shared wildcard).
      if (
        !socket.authorized ||
        !cert?.checkHost(name, { subject: 'never', wildcards: false }) ||
        !(cert.validToDate.getTime() > Date.now())
      )
        throw failure
      return cert.validToDate
    } finally {
      socket.destroy()
    }
  } catch {
    // TLS errors can include SNI, peer certificate details and socket addresses.
    throw failure
  }
}
