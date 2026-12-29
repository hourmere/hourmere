import { createRoute, z } from '@hono/zod-openapi'
import { DomainError } from '@hourmere/scheduling'
import type { MiddlewareHandler } from 'hono'
import {
  type AccountDeletionDeps,
  cancelDeletion,
  challengeDeletion,
  challengeRecovery,
  confirmDeletion,
  deletionPreview,
  deletionStatus,
} from '../account-deletion.ts'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, rateLimit } from '../rate-limit.ts'

const base = '/api/v1/account/deletion'
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const code = z.string().regex(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.[a-f0-9]{64}$/)
const dates = z.object({ cancelBefore: z.iso.datetime(), purgeBefore: z.iso.datetime() })
const receipt = dates.extend({
  receipt: z.uuid(),
  state: z.string(),
  requestedAt: z.iso.datetime(),
})
const preview = z.object({
  revision,
  blockedTeams: z.array(z.uuid()),
  transferEnabled: z.boolean(),
  exportPath: z.string(),
  estimated: dates,
  warning: z.object({ en: z.string(), 'zh-CN': z.string() }),
})
const errors = {
  400: { description: 'Invalid request', content: json(ErrorBody) },
  403: { description: 'Browser origin, authority or proof refused', content: json(ErrorBody) },
  404: { description: 'Account deletion disabled', content: json(ErrorBody) },
  409: {
    description:
      'Refresh the preview, arrange another eligible owner or request team deletion first',
    content: json(ErrorBody),
  },
  429: { description: 'Request budget exhausted', content: json(ErrorBody) },
}
const accepted = {
  ...errors,
  202: {
    description: 'If eligible and within the send budget, a ten-minute code will be sent',
    content: json(z.object({ accepted: z.literal(true) })),
  },
}
const confirmed = {
  ...errors,
  200: { description: 'Receipt with exact UTC deadlines', content: json(receipt) },
}
const body = <T extends z.ZodType>(schema: T) => ({
  body: { required: true, content: json(schema) },
})

export function accountDeletionRoutes(deps?: AccountDeletionDeps): RouteModule {
  const enabled = () => {
    if (!deps) throw new DomainError('not_found', 'account_deletion_disabled')
    return deps
  }
  const guard: MiddlewareHandler<CallerEnv> = async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const { publicUrl } = enabled()
    if (
      c.req.raw.headers.has('authorization') ||
      (c.req.method === 'POST' && c.req.header('origin') !== new URL(publicUrl).origin)
    )
      throw new DomainError('forbidden', 'account_deletion_denied')
    await next()
  }
  const common = { tags: ['Account deletion'], middleware: guard, security: [{ session: [] }] }
  const recovery = {
    ...common,
    security: [],
    middleware: [guard, rateLimit(createRateLimiter({ limit: 20, windowSeconds: 60 }))],
  }
  return ({ app }) => {
    app.openapi(
      createRoute({
        ...common,
        method: 'get',
        path: base,
        operationId: 'previewAccountDeletion',
        summary:
          'Review irreversible effects and estimated UTC deadlines before confirming in this browser',
        responses: {
          ...errors,
          200: {
            description: 'Export option, ownership blockers and revision',
            content: json(preview),
          },
        },
      }),
      async (c) => c.json(await deletionPreview(enabled(), c.req.raw.headers), 200),
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: `${base}/challenge`,
        operationId: 'challengeAccountDeletion',
        summary: 'Send confirmation to the verified mailbox for this browser session and preview',
        request: body(z.strictObject({ revision })),
        responses: accepted,
      }),
      async (c) => {
        await challengeDeletion(enabled(), c.req.raw.headers, c.req.valid('json').revision)
        return c.json({ accepted: true as const }, 202)
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: base,
        operationId: 'requestAccountDeletion',
        summary: 'Stop access immediately and schedule irreversible deletion of your own account',
        request: body(z.strictObject({ revision, code, confirm: z.literal(true) })),
        responses: confirmed,
      }),
      async (c) => {
        const { revision, code } = c.req.valid('json')
        return c.json(await confirmDeletion(enabled(), c.req.raw.headers, revision, code), 200)
      },
    )
    app.openapi(
      createRoute({
        ...recovery,
        method: 'post',
        path: `${base}/recovery`,
        operationId: 'challengeAccountRecovery',
        summary:
          'Request a single-use cancellation code from the same origin after session revocation',
        request: body(z.strictObject({ email: z.email().max(320) })),
        responses: accepted,
      }),
      async (c) => {
        const deps = enabled()
        try {
          await challengeRecovery(deps, c.req.valid('json').email)
        } catch {
          // A failed enqueue must not reveal whether this mailbox can recover.
          console.warn('Account recovery challenge unavailable')
        }
        return c.json({ accepted: true as const }, 202)
      },
    )
    app.openapi(
      createRoute({
        ...recovery,
        method: 'post',
        path: `${base}/cancel`,
        operationId: 'cancelAccountDeletion',
        summary:
          'Cancel this generation before the UTC cutoff with the new mailbox code. Sign in again afterwards.',
        request: body(z.strictObject({ code, confirm: z.literal(true) })),
        responses: confirmed,
      }),
      async (c) => c.json(await cancelDeletion(enabled(), c.req.valid('json').code), 200),
    )
    app.openapi(
      createRoute({
        ...recovery,
        method: 'post',
        path: `${base}/status`,
        operationId: 'getAccountDeletionStatus',
        summary: 'Check deadlines with a private receipt after session revocation',
        request: body(z.strictObject({ receipt: z.uuid() })),
        responses: {
          ...errors,
          200: {
            description: 'UTC deadlines and aggregate cleanup and delivery results',
            content: json(
              receipt.extend({
                pendingExternalCopies: z.int().nonnegative(),
                unresolvedExternalCopies: z.int().nonnegative(),
                failedCancellationNotices: z.int().nonnegative(),
              }),
            ),
          },
        },
      }),
      async (c) => c.json(await deletionStatus(enabled().db, c.req.valid('json').receipt), 200),
    )
  }
}
