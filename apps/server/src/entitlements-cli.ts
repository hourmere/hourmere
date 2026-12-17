// Private instance maintenance. Never log raw arguments, driver errors or configuration.
import { parseArgs } from 'node:util'
import { createDb, createPool } from '@hourmere/db'
import { textSchema } from '@hourmere/scheduling/text'
import { z } from 'zod'
import { loadConfig } from './config.ts'
import {
  EntitlementError,
  type EntitlementOperation,
  operateEntitlements,
} from './organization-entitlements.ts'
import { parseRoutingFormsEnabled } from './routing-form-setting.ts'

const usage = `Usage: node apps/server/src/entitlements-cli.ts
  show <organization-uuid>
  [diff] set <organization-uuid> --plan free|pro|team --overrides JSON
  [diff] restrict <organization-uuid> --overrides JSON
  [diff] clear <organization-uuid>
Writes require --expected-revision N --actor ID --reason TEXT. Omit these for diff.`

const restrictions = z.string().transform((value): unknown => JSON.parse(value))
const changeSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('set'),
    plan: z.enum(['free', 'pro', 'team']),
    overrides: restrictions,
  }),
  z.strictObject({ action: z.literal('restrict'), overrides: restrictions }),
  z.strictObject({ action: z.literal('clear') }),
])
const revision = z
  .string()
  .regex(/^(0|[1-9]\d{0,9})$/)
  .transform(Number)
  .pipe(z.int32())

export function parseEntitlementCommand(args: string[]) {
  const { values, positionals, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      plan: { type: 'string' },
      overrides: { type: 'string' },
      'expected-revision': { type: 'string' },
      actor: { type: 'string' },
      reason: { type: 'string' },
    },
  })
  const preview = positionals[0] === 'diff'
  const [action, id, ...extra] = preview ? positionals.slice(1) : positionals
  const organizationId = z.uuid().parse(id)
  if (
    extra.length ||
    tokens.filter((t) => t.kind === 'option').length !== Object.keys(values).length
  ) {
    throw new Error(usage)
  }
  const { 'expected-revision': expected, actor, reason, ...fields } = values
  if (
    (preview || action === 'show') &&
    (expected !== undefined || actor !== undefined || reason !== undefined)
  ) {
    throw new Error(usage)
  }
  let operation: EntitlementOperation
  if (action === 'show' && !preview && !Object.keys(fields).length) {
    operation = { action: 'show' }
  } else {
    const change = changeSchema.parse({ action, ...fields })
    operation = preview
      ? { action: 'diff', change }
      : {
          action: 'write',
          change,
          expectedRevision: revision.parse(expected),
          actor: textSchema({ max: 128 }).parse(actor),
          reason: textSchema({ max: 512 }).parse(reason),
        }
  }
  return { organizationId, operation }
}

export async function runEntitlementsCli(args: string[], env: NodeJS.ProcessEnv) {
  let command: ReturnType<typeof parseEntitlementCommand>
  try {
    command = parseEntitlementCommand(args)
  } catch {
    console.error(usage)
    return 1
  }
  try {
    const config = loadConfig(env)
    const routing = parseRoutingFormsEnabled(env.ROUTING_FORMS_ENABLED)
    const db = createDb(
      createPool(config.DATABASE_URL, {
        connectionTimeoutMillis: config.databaseConnectionTimeout,
      }),
    )
    try {
      const result = await operateEntitlements(
        db,
        config,
        routing,
        command.organizationId,
        command.operation,
      )
      console.log(JSON.stringify(result))
      return 0
    } finally {
      await db.destroy()
    }
  } catch (error) {
    console.error(
      error instanceof EntitlementError
        ? error.message
        : 'Entitlements unknown. Check the server configuration and database, then show the policy before retrying.',
    )
    return 1
  }
}

if (import.meta.main)
  process.exitCode = await runEntitlementsCli(process.argv.slice(2), process.env)
