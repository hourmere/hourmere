import {
  eventTypeNotFound,
  findPublicEventType,
  findPublicTeamEventType,
  selectDurationMinutes,
} from './availability.ts'
import type { PublicContext } from './context.ts'
import { DomainError } from './errors.ts'
import { assertRecurringBookingAdmission } from './recurring-admission.ts'
import { checkRecurringAvailability } from './recurring-availability.ts'
import { publicEventRecurrence } from './recurring-event-settings.ts'
import { expandRecurringRule, normalizeRecurringRule } from './recurring-rules.ts'

interface PreviewInput {
  handle: string
  slug: string
  firstLocalStart: string
  rule: unknown
  durationMinutes?: number | undefined
}

export function previewPublicBookingSeries(ctx: PublicContext, input: PreviewInput) {
  return previewSeries(ctx, input, findPublicEventType)
}

export function previewPublicTeamBookingSeries(ctx: PublicContext, input: PreviewInput) {
  return previewSeries(ctx, input, findPublicTeamEventType)
}

async function previewSeries(
  ctx: PublicContext,
  input: PreviewInput,
  resolve: typeof findPublicEventType,
) {
  assertRecurringBookingAdmission(ctx)
  const rule = normalizeRecurringRule(input.rule)
  const event = await resolve(ctx.db, input.handle, input.slug, {
    scimResourcesEnabled: ctx.scimResourcesEnabled,
  })
  if (!event) throw eventTypeNotFound()

  const recurrence = publicEventRecurrence(event.recurrence, ctx)
  if (
    !recurrence?.allowedPatterns.includes(rule.pattern) ||
    event.bookingMode === 'group' ||
    event.payment
  )
    throw new DomainError(
      'invalid',
      'recurrence_not_supported',
      'This event does not support a series with this rule.',
    )
  if (rule.count > recurrence.maxOccurrences)
    throw new DomainError(
      'invalid',
      'invalid_recurrence',
      'The count exceeds this event’s occurrence limit.',
    )

  const { timeZone } = recurrence
  const eventRevision = event.recurrenceRevision
  const durationMinutes = selectDurationMinutes(event, input.durationMinutes)
  const now = ctx.now()
  const occurrences = expandRecurringRule({
    firstLocalStart: input.firstLocalStart,
    rule,
    timeZone,
    durationMinutes,
    now,
  })
  const result = await checkRecurringAvailability(
    ctx.db,
    {
      eventTypeId: event.id,
      organizationId: event.organizationId,
      eventRevision,
      occurrences,
      now,
      durationMinutes,
    },
    ctx.scimResourcesEnabled,
  )
  return {
    canBook: result.canBook,
    timeZone,
    eventRevision,
    checkedAt: now.toString(),
    rule,
    durationMinutes,
    occurrences: occurrences.map(({ ordinal, localStart, start, end, offset }, index) => {
      const availability = result.occurrences[index]
      if (availability?.ordinal !== ordinal)
        throw new Error('Series availability lost an occurrence')
      const { available, reason } = availability
      return {
        ordinal,
        localStart,
        start: start?.toString() ?? null,
        end: end?.toString() ?? null,
        offset,
        available,
        ...(reason !== undefined && { reason }),
      }
    }),
    ...(result.seriesReason !== undefined && { seriesReason: result.seriesReason }),
  }
}
