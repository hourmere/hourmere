import type { Database, ScimUserClaims } from '@hourmere/db'
import { type Insertable, sql, type Transaction } from 'kysely'

/** Seed a row that an upgrade would retain. The fixture uses its own throwaway database. */
export async function insertHistoricalScimClaim(
  trx: Transaction<Database>,
  claim: Omit<Insertable<ScimUserClaims>, 'purpose'>,
) {
  await sql`ALTER TABLE scim_user_claims DISABLE TRIGGER scim_claims_require_purpose`.execute(trx)
  const inserted = await trx
    .insertInto('scim_user_claims')
    .values({ ...claim, purpose: null })
    .returningAll()
    .executeTakeFirstOrThrow()
  await sql`ALTER TABLE scim_user_claims ENABLE TRIGGER scim_claims_require_purpose`.execute(trx)
  return inserted
}
