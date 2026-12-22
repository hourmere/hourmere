import { createHmac } from 'node:crypto'
import type { Db } from '@hourmere/db'
import { sql } from 'kysely'

/** An opaque UUIDv8 bound to this random enrollment, its approval and the original
 * audience. Older claims (including editor-only captures) cannot gain permission.
 * Keep recipient_hash unchanged for cross-workflow intent deduplication. */
export function hostClaimId(
  secret: string,
  enrollment: string,
  activation: string,
  recipient: string,
  mailbox: Buffer,
  hosts: readonly string[],
) {
  const hash = createHmac('sha256', secret)
    .update('hourmere/host-mail-claim/v1\0')
    .update([enrollment, activation, recipient, ...hosts.toSorted()].join('\0'))
    .update(mailbox)
    .digest()
  hash[6] = 0x80 | (hash.readUInt8(6) & 15)
  hash[8] = 0x80 | (hash.readUInt8(8) & 63)
  const hex = hash.toString('hex')
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-')
}

export async function captureHostClaim(
  trx: Db,
  input: {
    secret: string
    enrollment: string
    booking: string
    organization: string
    workflow: string
    revision: number
    carriedFrom?: string | undefined
    recipient: string
    mailbox: Buffer
    hosts: string[]
  },
) {
  const {
    secret,
    enrollment,
    booking,
    organization,
    workflow,
    revision,
    carriedFrom,
    recipient,
    mailbox,
    hosts,
  } = input
  // Match monitor/operator lock order even if the planner joins the
  // organization before the instance in the approval query below.
  await trx
    .selectFrom('host_mail_scopes')
    .select('id')
    .where('organization_id', 'is', null)
    .forShare()
    .executeTakeFirstOrThrow()
  const approval = (
    await sql<{ activation_id: string }>`
    select p.activation_id from host_mail_provenance p
    join host_mail_scopes org on org.organization_id = p.organization_id
      and org.generation = p.organization_generation and org.pilot_approved and not org.suspended
    join host_mail_scopes instance on instance.organization_id is null
      and instance.generation = p.instance_generation and not instance.suspended
    where p.organization_id = ${organization} and p.workflow_id = ${workflow}
      and p.revision = ${revision} and p.activation_id is not null
    for share of p, org, instance
  `.execute(trx)
  ).rows[0]
  if (!approval) return
  const activation = approval.activation_id
  // A successor attendee has its own ID. Require a genuine previous claim for
  // the same mailbox and assigned hosts, never today's approval alone.
  if (carriedFrom) {
    const previous = await trx
      .selectFrom('host_mail_captures as c')
      .innerJoin('workflow_runs as r', 'r.enrollment_id', 'c.enrollment_id')
      .innerJoin('workflow_recipient_claims as a', 'a.run_id', 'r.id')
      .select(['c.enrollment_id', 'a.recipient', 'a.id'])
      .where('c.booking_id', '=', carriedFrom)
      .where('c.organization_id', '=', organization)
      .where('c.workflow_id', '=', workflow)
      .where('c.activation_id', '=', activation)
      .where('a.recipient_hash', '=', mailbox)
      .executeTakeFirst()
    if (
      !previous ||
      previous.id !==
        hostClaimId(secret, previous.enrollment_id, activation, previous.recipient, mailbox, hosts)
    )
      return
  }
  await sql`
    insert into host_mail_captures
      (enrollment_id, organization_id, booking_id, workflow_id, revision, activation_id,
       instance_generation, organization_generation)
    select ${enrollment}, organization_id, ${booking}, workflow_id, revision,
           activation_id, instance_generation, organization_generation
    from host_mail_provenance where activation_id=${activation}
  `.execute(trx)
  return hostClaimId(secret, enrollment, activation, recipient, mailbox, hosts)
}
