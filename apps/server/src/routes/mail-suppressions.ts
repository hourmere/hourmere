import { createHash, timingSafeEqual } from 'node:crypto'
import { createRoute, OpenAPIHono, z } from '@hono/zod-openapi'
import { type Db, listMailSuppressions, removeMailSuppression } from '@hourmere/db'
import { createMiddleware } from 'hono/factory'
import { ErrorBody, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, rateLimit } from '../rate-limit.ts'

export const MAIL_SUPPRESSIONS_PATH = '/api/operator/mail-suppressions'

const suppression = z.object({
  id: z.uuid(),
  recipient: z.email(),
  reason: z.enum(['mail_hard_bounce', 'mail_soft_bounce', 'mail_complaint']),
  suppressedAt: z.iso.datetime(),
})

const errorResponse = (description: string) => ({ description, content: json(ErrorBody) })
const errors = {
  400: errorResponse('Invalid cursor, page size or suppression ID'),
  401: errorResponse('An instance-operator bearer token is required'),
  404: errorResponse('Suppression administration is disabled or the entry does not exist'),
  429: errorResponse('Too many requests from this address. See Retry-After.'),
  500: errorResponse('Suppression administration failed'),
}
const security = [{ mailSuppressionOperator: [] }]
const digest = (value: string) => createHash('sha256').update(value).digest()

export interface MailSuppressionAdminCredentials {
  token: string
  recipientHashSecret: string
}

/** Operational REST uses a distinct operator credential outside the product account API. */
export function mailSuppressionAdminRoutes({
  db,
  credentials,
}: {
  db: Db
  credentials?: MailSuppressionAdminCredentials | undefined
}): RouteModule {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) return c.json({ error: 'invalid_request' }, 400)
    },
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'mailSuppressionOperator', {
    type: 'http',
    scheme: 'bearer',
    description: 'The instance operator’s dedicated MAIL_SUPPRESSION_ADMIN_TOKEN',
  })
  const expected = credentials ? digest(credentials.token) : undefined
  const enabled = createMiddleware(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    if (!expected) return c.json({ error: 'not_found' }, 404)
    await next()
  })
  const caller = createMiddleware(async (c, next) => {
    const supplied = /^Bearer[ \t]+([A-Za-z0-9_-]{32,128})$/i.exec(
      c.req.header('authorization') ?? '',
    )?.[1]
    if (!supplied || !expected || !timingSafeEqual(digest(supplied), expected)) {
      c.header('WWW-Authenticate', 'Bearer')
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })
  const middleware = [
    enabled,
    rateLimit(createRateLimiter({ limit: 60, windowSeconds: 60 })),
    caller,
  ] as const

  app.openapi(
    createRoute({
      method: 'get',
      path: MAIL_SUPPRESSIONS_PATH,
      operationId: 'listMailSuppressions',
      summary: 'List suppressed email recipients as an instance operator',
      security,
      middleware: [...middleware],
      request: {
        query: z.strictObject({
          limit: z.coerce.number().int().min(1).max(100).default(25),
          cursor: z.uuid().optional(),
        }),
      },
      responses: {
        ...errors,
        200: {
          description: 'Page of currently suppressed recipients, ordered by ID',
          content: json(
            z.object({ suppressions: z.array(suppression), nextCursor: z.uuid().nullable() }),
          ),
        },
      },
    }),
    async (c) => {
      const { limit, cursor } = c.req.valid('query')
      try {
        const entries = await listMailSuppressions(db, { limit: limit + 1, after: cursor })
        const suppressions = entries.slice(0, limit).map((entry) => ({
          id: entry.id,
          recipient: entry.recipient,
          reason: entry.reason,
          suppressedAt: entry.suppressedAt.toISOString(),
        }))
        const nextCursor = entries.length > limit ? (suppressions.at(-1)?.id ?? null) : null
        return c.json({ suppressions, nextCursor }, 200)
      } catch {
        console.error('Mail suppression list failed')
        return c.json({ error: 'internal_error' }, 500)
      }
    },
  )
  app.openapi(
    createRoute({
      method: 'delete',
      path: `${MAIL_SUPPRESSIONS_PATH}/{id}`,
      operationId: 'removeMailSuppression',
      summary: 'Remove an email suppression as an instance operator',
      security,
      middleware: [...middleware],
      request: { params: z.object({ id: z.uuid() }) },
      responses: { ...errors, 204: { description: 'Suppression removed' } },
    }),
    async (c) => {
      try {
        if (
          !credentials ||
          !(await removeMailSuppression(
            db,
            c.req.valid('param').id,
            credentials.recipientHashSecret,
          ))
        )
          return c.json({ error: 'not_found' }, 404)
        return c.body(null, 204)
      } catch {
        console.error('Mail suppression removal failed')
        return c.json({ error: 'internal_error' }, 500)
      }
    },
  )
  return ({ app: parent }) => {
    parent.route('/', app)
  }
}
