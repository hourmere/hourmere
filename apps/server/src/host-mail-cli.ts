// Local database authority only. Never surface arguments, configuration or driver errors.
import { parseArgs } from 'node:util'
import { createDb, createPool, type HostMailCommand, operateHostMail } from '@hourmere/db'
import { z } from 'zod'
import { loadConfig } from './config.ts'

const usage =
  'Usage: node apps/server/src/host-mail-cli.ts show|suspend|resume instance|<organization-uuid> [--expected-revision N --operator ID --ticket ID] [--review DIGEST]'
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)
export function parseHostMailCommand(args: string[]) {
  const { positionals, values, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      'expected-revision': { type: 'string' },
      operator: { type: 'string' },
      ticket: { type: 'string' },
      review: { type: 'string' },
    },
  })
  const [action, scope] = positionals
  if (
    positionals.length !== 2 ||
    tokens.filter((t) => t.kind === 'option').length !== Object.keys(values).length
  )
    throw new Error(usage)
  const organizationId = scope === 'instance' ? null : z.uuid().parse(scope)
  const command: HostMailCommand =
    action === 'show' && !Object.keys(values).length
      ? { action }
      : {
          action: z.enum(['suspend', 'resume']).parse(action),
          expectedRevision: z
            .string()
            .regex(/^[1-9]\d{0,9}$/)
            .transform(Number)
            .pipe(z.int32())
            .parse(values['expected-revision']),
          operator: label.parse(values.operator),
          ticket: label.parse(values.ticket),
          review:
            action === 'resume' && !organizationId
              ? z
                  .string()
                  .regex(/^[a-f0-9]{64}$/)
                  .optional()
                  .parse(values.review)
              : z.undefined().parse(values.review),
        }
  return { organizationId, command }
}

export async function runHostMailCli(args: string[], env: NodeJS.ProcessEnv) {
  let input: ReturnType<typeof parseHostMailCommand>
  try {
    input = parseHostMailCommand(args)
  } catch {
    console.error(usage)
    return 1
  }
  try {
    const config = loadConfig(env)
    if (config.HOURMERE_DEPLOYMENT !== 'cloud') throw new Error()
    const key = config.BETTER_AUTH_SECRET
    const db = createDb(
      createPool(config.DATABASE_URL, {
        connectionTimeoutMillis: config.databaseConnectionTimeout,
      }),
    )
    try {
      const result = await operateHostMail(
        db,
        input.organizationId,
        input.command,
        key,
        config.hostMail && config.hostFeedback?.agentTag,
      )
      console.log(JSON.stringify(result))
      return 0
    } finally {
      await db.destroy()
    }
  } catch {
    console.error(
      'Host mail operation refused. Check Cloud configuration, revision, sender health and active incidents with show.',
    )
    return 1
  }
}
if (import.meta.main) process.exitCode = await runHostMailCli(process.argv.slice(2), process.env)
