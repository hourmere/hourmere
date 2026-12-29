import { createRoute, z } from '@hono/zod-openapi'
import { DomainError } from '@hourmere/scheduling'
import type { MiddlewareHandler } from 'hono'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, rateLimit } from '../rate-limit.ts'
import {
  cancelTeamDeletion,
  previewTeamDeletion,
  requestTeamDeletion,
  type TeamDeletionDeps,
  teamConfirmation,
  teamDeletionStatus,
  teamRecovery,
} from '../team-deletion.ts'

const base = '/api/v1/team/deletion'
const dates = z.object({ cancelBefore: z.iso.datetime(), purgeBefore: z.iso.datetime() })
const receipt = dates.extend({
  receipt: z.uuid(),
  requestedAt: z.iso.datetime(),
  state: z.string(),
})
const challenge = ErrorBody.extend({
  attemptId: z.uuid().optional(),
  proofMethods: z.array(z.string()).optional(),
  providerIds: z.array(z.uuid()).optional(),
  expiresAt: z.iso.datetime().optional(),
})
const errors = {
  400: { description: 'Invalid request', content: json(ErrorBody) },
  403: {
    description: 'Access denied or fresh proof required in this browser',
    content: json(challenge),
  },
  404: { description: 'Deletion or required protocol disabled', content: json(ErrorBody) },
  409: {
    description:
      'Review changed team, ownership or impact. Detach active directory mappings before deletion.',
    content: json(ErrorBody),
  },
  429: { description: 'Too many requests', content: json(ErrorBody) },
}
const responses = {
  ...errors,
  200: { description: 'Receipt with exact UTC deadlines', content: json(receipt) },
}
const body = <T extends z.ZodType>(schema: T) => ({
  body: { required: true, content: json(schema) },
})

export function teamDeletionRoutes(deps?: TeamDeletionDeps): RouteModule {
  const enabled = () => {
    if (!deps) throw new DomainError('not_found', 'team_deletion_disabled')
    return deps
  }
  const guard: MiddlewareHandler<CallerEnv> = async (c, next) => {
    c.header('Cache-Control', 'no-store')
    const { publicUrl } = enabled()
    if (
      c.req.raw.headers.has('authorization') ||
      (c.req.method === 'POST' && c.req.header('origin') !== new URL(publicUrl).origin)
    )
      throw new DomainError('forbidden', 'team_deletion_denied')
    await next()
  }
  const common = {
    tags: ['Team deletion'],
    security: [{ session: [] }],
    middleware: [guard, rateLimit(createRateLimiter({ limit: 40, windowSeconds: 60 }))],
  }
  return ({ app }) => {
    app.openapi(
      createRoute({
        ...common,
        method: 'get',
        path: base,
        operationId: 'previewTeamDeletion',
        summary:
          'Review team impact, export option and estimated UTC deadlines as the active team owner',
        request: { query: z.object({ organizationId: z.uuid() }) },
        responses: {
          ...errors,
          200: {
            description: 'Confirm this exact slug and revision',
            content: json(
              teamConfirmation.extend({
                members: z.int(),
                bookings: z.int(),
                integrations: z.int(),
                estimated: dates,
                exportPath: z.string(),
                warning: z.object({ en: z.string(), 'zh-CN': z.string() }),
              }),
            ),
          },
        },
      }),
      async (c) =>
        c.json(
          await previewTeamDeletion(
            enabled(),
            c.req.raw.headers,
            c.req.valid('query').organizationId,
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: `${base}/challenge`,
        operationId: 'challengeTeamDeletion',
        summary: 'Confirm the exact slug and impact to obtain a browser-bound proof challenge',
        request: body(teamConfirmation),
        responses: errors,
      }),
      async (c) => {
        const result = await requestTeamDeletion(enabled(), c.req.raw.headers, c.req.valid('json'))
        if (result.setCookie) c.header('Set-Cookie', result.setCookie, { append: true })
        if (result.status === 'proof_required') return c.json(result.body, 403)
        throw new Error('Team challenge cannot authorize deletion')
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: base,
        operationId: 'requestTeamDeletion',
        summary:
          'Approve destructive team deletion after separate slug confirmation and fresh proof',
        request: body(
          teamConfirmation.extend({ proofAttemptId: z.uuid(), confirm: z.literal(true) }),
        ),
        responses,
      }),
      async (c) => {
        const { organizationId, slug, revision, proofAttemptId } = c.req.valid('json')
        const result = await requestTeamDeletion(enabled(), c.req.raw.headers, {
          organizationId,
          slug,
          revision,
          proofAttemptId,
        })
        if (result.setCookie) c.header('Set-Cookie', result.setCookie, { append: true })
        if (result.status === 'proof_required') return c.json(result.body, 403)
        return c.json(result.value, 200)
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: `${base}/cancel`,
        operationId: 'cancelTeamDeletion',
        summary:
          'Recover an unpublished team by receipt as an eligible original owner with fresh proof',
        request: body(
          teamRecovery.extend({ confirm: z.literal(true), proofAttemptId: z.uuid().optional() }),
        ),
        responses,
      }),
      async (c) => {
        const { receipt, proofAttemptId } = c.req.valid('json')
        const result = await cancelTeamDeletion(enabled(), c.req.raw.headers, {
          receipt,
          ...(proofAttemptId && { proofAttemptId }),
        })
        if (result.setCookie) c.header('Set-Cookie', result.setCookie, { append: true })
        if (result.status === 'proof_required') return c.json(result.body, 403)
        return c.json(result.value, 200)
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: `${base}/status`,
        operationId: 'getTeamDeletionStatus',
        summary: 'Check completion and UTC deadlines with a private team receipt from any space',
        request: body(teamRecovery),
        responses: {
          ...errors,
          200: {
            description: 'Status and aggregate cleanup results',
            content: json(
              receipt.extend({
                pendingExternalCopies: z.int(),
                unresolvedExternalCopies: z.int(),
                failedCancellationNotices: z.int(),
              }),
            ),
          },
        },
      }),
      async (c) =>
        c.json(
          await teamDeletionStatus(enabled(), c.req.raw.headers, c.req.valid('json').receipt),
          200,
        ),
    )
  }
}
