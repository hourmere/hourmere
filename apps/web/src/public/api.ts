// The public API calls behind the booking and manage pages (https://hourmere.com/docs/api-conventions, "Public
// endpoints"), through the same typed client as the rest of the app. No credentials: the manage
// token travels in the X-Manage-Token header, never in a URL.
import { api, type Schemas } from '../api/client.ts'
import { errorMessage, RequestError, requestError, UNREACHABLE } from '../api/errors.ts'
import { durationMessage } from '../i18n/duration.ts'
import { msg, type UiText } from '../i18n/translate.ts'

export type PublicHost = Schemas['PublicHost']
export type PublicEventType = Schemas['PublicEventType']
export type Slot = Schemas['Slot']
export type Booking = Schemas['Booking']
export type ManagedBooking = Schemas['ManagedBooking']
export type BookingWithToken = Schemas['BookingWithToken']
export type PublicBookingResult = Schemas['PublicBookingResult']
export type CreateBooking = Schemas['CreateBooking']
export type BookingSeriesPreview = Schemas['BookingSeriesPreview']
export type CreateBookingSeries = Schemas['CreateBookingSeries']
export type BookingSeriesCreation = Schemas['BookingSeriesCreation']
export type ManagedSeries = Schemas['BookingSeriesDetail']
export type SeriesCancellation = Schemas['BookingSeriesCancellation']
export type CancelSeries = Schemas['CancelBookingSeries']
export type SeriesPreviewInput = Pick<CreateBookingSeries, 'firstLocalStart' | 'rule'> & {
  durationMinutes: number
}
export type RoutingContinuation = Schemas['RoutingContinuation']
export type RoutedBookingInput = Schemas['RoutedBookingInput']
export type RoutedBookingResult = Schemas['RoutedBookingResult']
export type OneTimeBookingPage = Schemas['OneTimeBookingPage']
export type JoinWaitlist = Schemas['JoinWaitlist']
export type PublicCheckoutStatus = Schemas['PublicCheckoutStatus']
export type StartPublicCheckout = Schemas['StartPublicCheckout']

/** A request the server refused; `retryAfter` (seconds) comes with 429. */
export class PublicRequestError extends RequestError {
  readonly retryAfter: number | undefined
  readonly privateResponse: boolean

  constructor(base: RequestError, retryAfter: number | undefined, privateResponse = false) {
    super(
      base.status,
      base.code,
      base.message,
      base.displayMessage,
      undefined,
      undefined,
      undefined,
      base.field,
    )
    this.name = 'PublicRequestError'
    this.retryAfter = retryAfter
    this.privateResponse = privateResponse
  }
}

/** The server could not be reached (or answered with something that is not HTTP). */
export class NetworkError extends Error {
  constructor() {
    super(UNREACHABLE)
    this.name = 'NetworkError'
  }
}

function retryAfterOf(response: Response): number | undefined {
  const value = Number(response.headers.get('Retry-After'))
  return Number.isFinite(value) && value > 0 ? Math.ceil(value) : undefined
}

function privateErrorBody(error: unknown) {
  if (!error || typeof error !== 'object' || !('error' in error)) return undefined
  // Capability requests use the structured question reference. Discard arbitrary prose.
  const field =
    error.error === 'invalid_responses' &&
    'field' in error &&
    typeof error.field === 'string' &&
    /^responses\.[A-Za-z0-9_-]{1,64}$/.test(error.field)
      ? error.field
      : undefined
  return { error: error.error, field }
}

/** The data of a call; throws PublicRequestError for an error status, NetworkError offline. */
async function call<T>(
  request: () => Promise<{ data?: T; error?: unknown; response: Response }>,
  signal?: AbortSignal,
  privateResponse = false,
): Promise<{ data: T; status: number }> {
  let result: { data?: T; error?: unknown; response: Response }
  try {
    result = await request()
  } catch (err) {
    if (signal?.aborted) throw err
    throw new NetworkError()
  }
  const { data, error, response } = result
  if (!response.ok) {
    throw new PublicRequestError(
      requestError(response.status, privateResponse ? privateErrorBody(error) : error),
      retryAfterOf(response),
      privateResponse,
    )
  }
  return { data: data as T, status: response.status }
}

/** What to tell people about a failed request on a public page. */
export function failureMessage(err: unknown): UiText {
  if (
    codeOf(err) === 'microsoft_teams_calendar_unavailable' ||
    codeOf(err) === 'microsoft_teams_host_policy'
  )
    return 'This location is unavailable. Contact the host to book.'
  if (err instanceof PublicRequestError && err.status === 429) {
    return err.retryAfter
      ? msg('Too many requests from your network. Try again in {duration}.', {
          duration: durationMessage(err.retryAfter),
        })
      : 'Too many requests from your network. Wait a minute and try again.'
  }
  const message = errorMessage(err)
  // Private responses use localized, predefined messages instead of server prose.
  return err instanceof PublicRequestError &&
    err.privateResponse &&
    typeof message === 'object' &&
    'literal' in message
    ? 'That did not work. Try again.'
    : message
}

export const codeOf = (err: unknown) => (err instanceof RequestError ? err.code : undefined)

type RoutingFormAddress = { slug: string } & ({ handle: string } | { teamSlug: string })
const privateRoutingRequest = {
  credentials: 'omit',
  cache: 'no-store',
  referrerPolicy: 'no-referrer',
} as const

function seriesRequest(token: string) {
  return {
    ...privateRoutingRequest,
    params: { header: { 'x-series-manage-token': token } },
  }
}

export async function getManagedSeries(token: string, signal: AbortSignal): Promise<ManagedSeries> {
  const { data } = await call(
    () => api.GET('/api/v1/booking-series/manage', { ...seriesRequest(token), signal }),
    signal,
    true,
  )
  return data
}

export async function getManagedSeriesMember(token: string, ordinal: number, signal: AbortSignal) {
  const options = seriesRequest(token)
  const { data } = await call(
    () =>
      api.GET('/api/v1/bookings/manage', {
        ...options,
        params: { ...options.params, query: { ordinal } },
        signal,
      }),
    signal,
    true,
  )
  return data
}

export async function cancelManagedSeries(token: string, body: CancelSeries, key: string) {
  const options = seriesRequest(token)
  const { data } = await call(
    () =>
      api.POST('/api/v1/booking-series/manage/cancel', {
        ...options,
        params: { header: { ...options.params.header, 'idempotency-key': key } },
        body,
      }),
    undefined,
    true,
  )
  return data
}

type SeriesMemberChange = {
  ordinal: number
  expectedRevision: string
  rescheduleRequestId?: string
}

export async function cancelManagedSeriesMember(token: string, body: SeriesMemberChange) {
  const { data } = await call(
    () => api.POST('/api/v1/bookings/manage/cancel', { ...seriesRequest(token), body }),
    undefined,
    true,
  )
  return data
}

export async function rescheduleManagedSeriesMember(
  token: string,
  body: SeriesMemberChange & { start: string },
  key: string,
) {
  const options = seriesRequest(token)
  const { data } = await call(
    () =>
      api.POST('/api/v1/bookings/manage/reschedule', {
        ...options,
        params: { header: { ...options.params.header, 'idempotency-key': key } },
        body,
      }),
    undefined,
    true,
  )
  return data
}

export async function getRoutingForm(address: RoutingFormAddress, signal: AbortSignal) {
  const options = { ...privateRoutingRequest, signal }
  const { data } = await call(
    () =>
      'teamSlug' in address
        ? api.GET('/api/v1/public/-/routing/teams/{teamSlug}/{slug}', {
            ...options,
            params: { path: address },
          })
        : api.GET('/api/v1/public/-/routing/{handle}/{slug}', {
            ...options,
            params: { path: address },
          }),
    signal,
    true,
  )
  return data
}

export async function submitRoutingForm(
  address: RoutingFormAddress,
  body: Schemas['RoutingSubmission'],
  signal: AbortSignal,
) {
  const options = { ...privateRoutingRequest, signal, body }
  const { data } = await call(
    () =>
      'teamSlug' in address
        ? api.POST('/api/v1/public/-/routing/teams/{teamSlug}/{slug}/route', {
            ...options,
            params: { path: address },
          })
        : api.POST('/api/v1/public/-/routing/{handle}/{slug}/route', {
            ...options,
            params: { path: address },
          }),
    signal,
    true,
  )
  return data
}

export async function resolveRoutingContinuation(
  routeToken: string,
  signal: AbortSignal,
): Promise<RoutingContinuation> {
  const { data } = await call(
    () =>
      api.POST('/api/v1/routing-continuations/resolve', {
        ...privateRoutingRequest,
        body: { routeToken },
        signal,
      }),
    signal,
    true,
  )
  return data
}

export function routingContinuationSlots(
  routeToken: string,
  durationMinutes: number,
  locationOptionId: string | undefined,
): SlotLoader {
  return async (start, end, signal) => {
    const { data } = await call(
      () =>
        api.POST('/api/v1/routing-continuations/slots', {
          ...privateRoutingRequest,
          body: { routeToken, start, end, durationMinutes, locationOptionId },
          signal,
        }),
      signal,
      true,
    )
    return data.slots
  }
}

export async function createRoutedBooking(
  body: RoutedBookingInput,
  idempotencyKey: string,
  signal: AbortSignal,
): Promise<{ result: RoutedBookingResult; replayed: boolean }> {
  const { data, status } = await call(
    () =>
      api.POST('/api/v1/routing-continuations/bookings', {
        ...privateRoutingRequest,
        params: { header: { 'idempotency-key': idempotencyKey } },
        body,
        signal,
      }),
    signal,
    true,
  )
  return { result: data, replayed: status === 200 }
}

export async function getHost(handle: string, signal: AbortSignal): Promise<PublicHost> {
  const { data } = await call(
    () => api.GET('/api/v1/public/{handle}', { params: { path: { handle } }, signal }),
    signal,
  )
  return data
}

export async function getTeamHome(
  handle: string,
  signal: AbortSignal,
): Promise<Schemas['PublicTeam']> {
  const { data } = await call(
    () =>
      api.GET('/api/v1/public/teams/{handle}', {
        params: { path: { handle } },
        credentials: 'omit',
        cache: 'no-store',
        signal,
      }),
    signal,
  )
  if (
    data?.team?.slug !== handle ||
    typeof data.team.name !== 'string' ||
    !Array.isArray(data.eventTypes)
  )
    throw new NetworkError()
  return data
}

export async function getEventType(
  handle: string,
  slug: string,
  signal: AbortSignal,
  team = false,
): Promise<PublicEventType> {
  const { data } = await call(
    () =>
      team
        ? api.GET('/api/v1/public/teams/{handle}/{slug}', {
            params: { path: { handle, slug } },
            signal,
          })
        : api.GET('/api/v1/public/{handle}/{slug}', { params: { path: { handle, slug } }, signal }),
    signal,
  )
  return data
}

/** Bearer capabilities belong only in the path, never query parameters or request bodies. */
export async function getOneTimeBookingPage(
  token: string,
  signal: AbortSignal,
): Promise<OneTimeBookingPage> {
  const { data } = await call(
    () => api.GET('/api/v1/book/{token}', { params: { path: { token } }, signal }),
    signal,
    true,
  )
  return data
}

export function oneTimeLinkSlots(
  token: string,
  durationMinutes?: number,
  locationOptionId?: string,
): SlotLoader {
  return async (start, end, signal) => {
    const { data } = await call(
      () =>
        api.GET('/api/v1/book/{token}/slots', {
          params: { path: { token }, query: { start, end, durationMinutes, locationOptionId } },
          signal,
        }),
      signal,
      true,
    )
    return data.data
  }
}

export async function createOneTimeLinkBooking(
  token: string,
  body: CreateBooking,
  idempotencyKey: string,
): Promise<{ result: PublicBookingResult; replayed: boolean }> {
  const { data, status } = await call(
    () =>
      api.POST('/api/v1/book/{token}/bookings', {
        params: { path: { token }, header: { 'idempotency-key': idempotencyKey } },
        body,
      }),
    undefined,
    true,
  )
  return { result: data, replayed: status === 200 }
}

/** Loads the slots that lie fully inside [start, end] (ISO instants). */
export type SlotLoader = (start: string, end: string, signal: AbortSignal) => Promise<Slot[]>

export function eventSlots(
  handle: string,
  slug: string,
  team = false,
  durationMinutes?: number,
  locationOptionId?: string,
): SlotLoader {
  return async (start, end, signal) => {
    const { data } = await call(
      () =>
        team
          ? api.GET('/api/v1/public/teams/{handle}/{slug}/slots', {
              params: {
                path: { handle, slug },
                query: { start, end, durationMinutes, locationOptionId },
              },
              signal,
            })
          : api.GET('/api/v1/public/{handle}/{slug}/slots', {
              params: {
                path: { handle, slug },
                query: { start, end, durationMinutes, locationOptionId },
              },
              signal,
            }),
      signal,
    )
    return data.data
  }
}

export function rescheduleSlots(token: string, seriesOrdinal?: number): SlotLoader {
  return async (start, end, signal) => {
    const options = seriesOrdinal === undefined ? undefined : seriesRequest(token)
    const { data } = await call(
      () =>
        api.GET('/api/v1/bookings/manage/slots', {
          ...options,
          params: options
            ? { ...options.params, query: { start, end, ordinal: seriesOrdinal } }
            : { header: { 'x-manage-token': token }, query: { start, end } },
          signal,
        }),
      signal,
      options !== undefined,
    )
    return data.data
  }
}

/**
 * The slots in [start, end] (milliseconds). When the server finds the range too long for the
 * event type's step (`range_too_long`: very short steps), the range is split in halves that
 * overlap by `overlapMs` (the meeting's length), so no slot across the middle is lost.
 */
export async function loadSlotsInRange(
  load: SlotLoader,
  start: number,
  end: number,
  overlapMs: number,
  signal: AbortSignal,
  depth = 0,
): Promise<Slot[]> {
  try {
    return await load(new Date(start).toISOString(), new Date(end).toISOString(), signal)
  } catch (err) {
    if (codeOf(err) !== 'range_too_long' || depth >= 4 || end - start <= 2 * overlapMs) throw err
    const middle = start + Math.floor((end - start) / 2 / 60_000) * 60_000
    const [first, second] = [
      await loadSlotsInRange(load, start, middle, overlapMs, signal, depth + 1),
      await loadSlotsInRange(load, middle - overlapMs, end, overlapMs, signal, depth + 1),
    ]
    const byStart = new Map<string, Slot>()
    for (const slot of [...first, ...second]) byStart.set(slot.start, slot)
    return [...byStart.values()].sort((a, b) => Date.parse(a.start) - Date.parse(b.start))
  }
}

export async function createBooking(
  handle: string,
  slug: string,
  body: CreateBooking,
  idempotencyKey: string,
  team = false,
): Promise<{ result: PublicBookingResult; replayed: boolean }> {
  const { data, status } = await call(() =>
    team
      ? api.POST('/api/v1/public/teams/{handle}/{slug}/bookings', {
          params: { path: { handle, slug }, header: { 'idempotency-key': idempotencyKey } },
          body,
        })
      : api.POST('/api/v1/public/{handle}/{slug}/bookings', {
          params: { path: { handle, slug }, header: { 'idempotency-key': idempotencyKey } },
          body,
        }),
  )
  return { result: data, replayed: status === 200 }
}

export async function previewBookingSeries(
  handle: string,
  slug: string,
  team: boolean,
  body: SeriesPreviewInput,
  signal: AbortSignal,
): Promise<BookingSeriesPreview> {
  const options = { ...privateRoutingRequest, params: { path: { handle, slug } }, body, signal }
  const { data } = await call(
    () =>
      team
        ? api.POST('/api/v1/public/teams/{handle}/{slug}/series-preview', options)
        : api.POST('/api/v1/public/{handle}/{slug}/series-preview', options),
    signal,
    true,
  )
  if (!data) throw new NetworkError()
  return data
}

export async function createBookingSeries(
  handle: string,
  slug: string,
  team: boolean,
  body: CreateBookingSeries,
  key: string,
): Promise<BookingSeriesCreation> {
  const options = {
    ...privateRoutingRequest,
    params: { path: { handle, slug }, header: { 'idempotency-key': key } },
    body,
  }
  const { data } = await call(
    () =>
      team
        ? api.POST('/api/v1/public/teams/{handle}/{slug}/booking-series', options)
        : api.POST('/api/v1/public/{handle}/{slug}/booking-series', options),
    undefined,
    true,
  )
  if (!data) throw new NetworkError()
  return data
}

export async function startPublicCheckout(
  handle: string,
  slug: string,
  body: StartPublicCheckout,
  idempotencyKey: string,
) {
  const { data } = await call(
    () =>
      api.POST('/api/v1/public/{handle}/{slug}/checkout', {
        ...privateRoutingRequest,
        params: { path: { handle, slug }, header: { 'idempotency-key': idempotencyKey } },
        body,
      }),
    undefined,
    true,
  )
  return data
}

export async function getPublicCheckoutStatus(token: string, signal: AbortSignal) {
  const { data } = await call(
    () =>
      api.POST('/api/v1/public/checkout/status', {
        ...privateRoutingRequest,
        body: { token },
        signal,
      }),
    signal,
    true,
  )
  return data
}

export async function cancelPublicCheckout(token: string, signal: AbortSignal) {
  const { data } = await call(
    () =>
      api.POST('/api/v1/public/checkout/cancel', {
        ...privateRoutingRequest,
        body: { token },
        signal,
      }),
    signal,
    true,
  )
  return data
}

export async function joinWaitlist(
  handle: string,
  slug: string,
  body: JoinWaitlist,
  team = false,
): Promise<void> {
  await call(
    () =>
      team
        ? api.POST('/api/v1/public/teams/{handle}/{slug}/waitlist', {
            params: { path: { handle, slug } },
            body,
          })
        : api.POST('/api/v1/public/{handle}/{slug}/waitlist', {
            params: { path: { handle, slug } },
            body,
          }),
    undefined,
    true,
  )
}

export async function resendWaitlistVerification(
  handle: string,
  slug: string,
  email: string,
  team = false,
): Promise<void> {
  await call(
    () =>
      team
        ? api.POST('/api/v1/public/teams/{handle}/{slug}/waitlist/resend', {
            params: { path: { handle, slug } },
            body: { email },
          })
        : api.POST('/api/v1/public/{handle}/{slug}/waitlist/resend', {
            params: { path: { handle, slug } },
            body: { email },
          }),
    undefined,
    true,
  )
}

export async function getManagedBooking(
  token: string,
  signal?: AbortSignal,
): Promise<ManagedBooking> {
  const { data } = await call(
    () =>
      api.GET('/api/v1/bookings/manage', {
        params: { header: { 'x-manage-token': token } },
        ...(signal && { signal }),
      }),
    signal,
  )
  return data
}

export async function cancelManagedBooking(
  token: string,
  reason: string,
  rescheduleRequestId?: string,
): Promise<Booking> {
  const { data } = await call(() =>
    api.POST('/api/v1/bookings/manage/cancel', {
      params: { header: { 'x-manage-token': token } },
      body: {
        ...(reason ? { reason } : {}),
        ...(rescheduleRequestId ? { rescheduleRequestId } : {}),
      },
    }),
  )
  return data
}

export async function rescheduleManagedBooking(
  token: string,
  start: string,
  rescheduleRequestId?: string,
  idempotencyKey = randomKey(),
): Promise<BookingWithToken> {
  const { data } = await call(() =>
    api.POST('/api/v1/bookings/manage/reschedule', {
      params: { header: { 'x-manage-token': token, 'idempotency-key': idempotencyKey } },
      body: { start, ...(rescheduleRequestId ? { rescheduleRequestId } : {}) },
    }),
  )
  return data
}

/**
 * A random Idempotency-Key (a UUIDv4). crypto.getRandomValues works on plain http too, where
 * crypto.randomUUID is missing (a self-hosted instance on a local network).
 */
export function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
