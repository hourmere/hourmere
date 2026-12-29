// The event type form's state, its checks (the API's documented limits) and the mapping of
// the server's error codes back to fields. Inputs hold text; toInput turns a checked draft
// into the API's body.
import { isPaidEventSupported } from '@hourmere/core/payment'
import type { Schemas } from '../../api/client.ts'
import { RequestError } from '../../api/errors.ts'
import type { EventType } from '../../api/resources.ts'
import { type FieldErrors, parseWhole, wholeNumberProblem } from '../../components/forms.tsx'
import { literal, msg, type UiText } from '../../i18n/translate.ts'
import { EVENT_TYPE, QUESTIONS, RULES } from '../../limits.ts'
import { isMultiLineText, isSingleLineText, singleLineProblem } from '../../text.ts'
import {
  comparableNotifications,
  defaultNotificationsDraft,
  type NotificationsDraft,
  notificationField,
  notificationServerErrors,
  notificationsFromSettings,
  notificationsInput,
  validateNotificationsDraft,
} from './notifications-form.ts'
import {
  type PaymentDraft,
  paymentAmountField,
  paymentAmountLabel,
  paymentFromSettings,
  paymentInput,
  unsupportedPayment,
} from './payment-form.ts'
import {
  comparableRecurrence,
  type RecurrenceDraft,
  recurrenceFromSettings,
  recurrenceLabels,
} from './recurrence-form.ts'

export type QuestionType = Schemas['Question']['type']
export type LocationKind = NonNullable<EventType['location']>['kind']
export type EventTypeBody = Schemas['EventTypeInput']
export type LocationOption = NonNullable<EventType['locations']>[number]
export const SUCCESS_REDIRECT_PARAMETERS = [
  'eventTypeSlug',
  'start',
  'end',
  'timeZone',
  'hostName',
  'inviteeName',
  'inviteeEmail',
] as const
export type SuccessRedirectParameter = (typeof SUCCESS_REDIRECT_PARAMETERS)[number]

export const QUESTION_TYPES: { value: QuestionType; label: string }[] = [
  { value: 'short_text', label: 'Short text' },
  { value: 'long_text', label: 'Long text' },
  { value: 'phone', label: 'Phone number' },
  { value: 'select', label: 'Pick one (dropdown)' },
  { value: 'multi_select', label: 'Pick several' },
  { value: 'checkbox', label: 'Checkbox' },
]

export const LOCATION_KINDS: { value: LocationKind | ''; label: string }[] = [
  { value: '', label: 'Not set' },
  { value: 'google_meet', label: 'Google Meet (provider label only)' },
  { value: 'zoom', label: 'Zoom (provider label only)' },
  { value: 'microsoft_teams', label: 'Microsoft Teams' },
  { value: 'phone', label: 'Phone call' },
  { value: 'in_person', label: 'In person' },
  { value: 'link', label: 'Other video or meeting link' },
]

/** Whether Teams is unavailable only because no suitable Microsoft 365 calendar is set up. */
export const needsMicrosoftCalendar = (issue: string | undefined) =>
  issue ===
    'Connect a Microsoft 365 work or school calendar and select it for booking write-back.' ||
  issue ===
    'The host needs a Microsoft 365 work or school calendar selected for booking write-back.'

export const isChoice = (type: QuestionType) => type === 'select' || type === 'multi_select'

export interface OptionDraft {
  /** Stable while editing, for React and for field ids. */
  key: string
  text: string
}

export interface QuestionDraft {
  key: string
  /** Stable answer identity, allocated when added; existing saved ids are preserved. */
  id: string
  label: string
  type: QuestionType
  required: boolean
  /** Kept while the type is not a choice, so switching back restores them. */
  options: OptionDraft[]
}

export interface EventTypeDraft {
  bookingMode: 'individual' | 'group'
  groupCapacity: string
  schedulingType: EventType['schedulingType']
  hostUserIds: string[]
  title: string
  slug: string
  description: string
  durationMinutes: string
  allowedDurationsMinutes: number[]
  slotStepMinutes: string
  locationOptions: LocationOption[] | null
  primaryLocationId: string
  locationKind: LocationKind | ''
  autoCreateZoom: boolean
  zoomConnectionId: string
  autoCreateMeet: boolean
  conferenceOrganizerUserId: string
  phone: string
  /** Preserve an invitee-phone compatibility value until the host enters a number. */
  phoneAskInvitee: boolean
  address: string
  url: string
  questions: QuestionDraft[]
  /** '' = the default schedule. */
  scheduleId: string
  bufferBeforeMinutes: string
  bufferAfterMinutes: string
  minimumNoticeMinutes: string
  maxBookingsPerDay: string
  maxBookingsPerWeek: string
  maxBookingsPerMonth: string
  bookingWindowDays: string
  /** '' = invitees can reschedule until the meeting starts. */
  rescheduleCutoffMinutes: string
  /** '' = invitees can cancel until the meeting starts. */
  cancelCutoffMinutes: string
  position: string
  isActive: boolean
  isHidden: boolean
  allowGuests: boolean
  smsRemindersEnabled: boolean
  waitlistEnabled: boolean
  payment: PaymentDraft
  recurrence: RecurrenceDraft
  successRedirectUrl: string
  successRedirectParameters: SuccessRedirectParameter[]
  includeInviteePersonalData: boolean
  allowEmbedParent: boolean
  notifications: NotificationsDraft
}

let nextKey = 0
export const newKey = (prefix: string) => `${prefix}${++nextKey}`

export function newQuestion(): QuestionDraft {
  // A label or list counter can reuse a deleted question's id and attach its old answers.
  // getRandomValues also works on plain HTTP self-hosted instances.
  const id = `q_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')}`
  return { key: newKey('q'), id, label: '', type: 'short_text', required: false, options: [] }
}

export const newOption = (text = ''): OptionDraft => ({ key: newKey('o'), text })

/** A new event type: the API's defaults, 30 minutes long. */
export function emptyDraft(): EventTypeDraft {
  return {
    bookingMode: 'individual',
    groupCapacity: '2',
    schedulingType: 'individual',
    hostUserIds: [],
    title: '',
    slug: '',
    description: '',
    durationMinutes: '30',
    allowedDurationsMinutes: [30],
    slotStepMinutes: '',
    locationOptions: null,
    primaryLocationId: 'primary',
    locationKind: '',
    autoCreateZoom: false,
    zoomConnectionId: '',
    autoCreateMeet: false,
    conferenceOrganizerUserId: '',
    phone: '',
    phoneAskInvitee: false,
    address: '',
    url: '',
    questions: [],
    scheduleId: '',
    bufferBeforeMinutes: '0',
    bufferAfterMinutes: '0',
    minimumNoticeMinutes: '0',
    maxBookingsPerDay: '',
    maxBookingsPerWeek: '',
    maxBookingsPerMonth: '',
    bookingWindowDays: '',
    rescheduleCutoffMinutes: '',
    cancelCutoffMinutes: '',
    position: '0',
    isActive: true,
    isHidden: false,
    allowGuests: false,
    smsRemindersEnabled: false,
    waitlistEnabled: false,
    payment: paymentFromSettings(),
    recurrence: recurrenceFromSettings(),
    successRedirectUrl: '',
    successRedirectParameters: [],
    includeInviteePersonalData: false,
    allowEmbedParent: false,
    notifications: defaultNotificationsDraft(),
  }
}

const text = (n: number | null) => (n === null ? '' : String(n))

export function draftFromEventType(e: EventType): EventTypeDraft {
  const location = e.location
  return {
    bookingMode: e.bookingMode ?? 'individual',
    groupCapacity: String(e.groupCapacity ?? 2),
    schedulingType: e.schedulingType,
    hostUserIds: (e.hosts ?? []).map((h) => h.userId),
    title: e.title,
    slug: e.slug,
    description: e.description ?? '',
    durationMinutes: String(e.durationMinutes),
    allowedDurationsMinutes: [...e.allowedDurationsMinutes],
    slotStepMinutes: text(e.slotStepMinutes),
    locationOptions: e.locations?.map((option) => ({ ...option })) ?? null,
    primaryLocationId:
      (e.locations?.find((option) => option.isDefault) ?? e.locations?.[0])?.id ?? 'primary',
    locationKind: location?.kind ?? '',
    autoCreateZoom: location?.kind === 'zoom' && location.autoCreate === true,
    zoomConnectionId: e.zoomConnectionId ?? '',
    autoCreateMeet: location?.kind === 'google_meet' && location.autoCreate === true,
    conferenceOrganizerUserId: e.conferenceOrganizer?.userId ?? '',
    phone: location?.kind === 'phone' ? (location.number ?? '') : '',
    phoneAskInvitee: location?.kind === 'phone' && location.askInvitee === true,
    address: location?.kind === 'in_person' ? location.address : '',
    url: location?.kind === 'link' ? location.url : '',
    questions: e.questions.map((q) => ({
      key: newKey('q'),
      id: q.id,
      label: q.label,
      type: q.type,
      required: q.required,
      options: (q.options ?? []).map((o) => newOption(o)),
    })),
    scheduleId: e.scheduleId ?? '',
    bufferBeforeMinutes: String(e.bufferBeforeMinutes),
    bufferAfterMinutes: String(e.bufferAfterMinutes),
    minimumNoticeMinutes: String(e.minimumNoticeMinutes),
    maxBookingsPerDay: text(e.maxBookingsPerDay),
    maxBookingsPerWeek: text(e.maxBookingsPerWeek),
    maxBookingsPerMonth: text(e.maxBookingsPerMonth),
    bookingWindowDays: text(e.bookingWindowDays),
    rescheduleCutoffMinutes: text(e.rescheduleCutoffMinutes),
    cancelCutoffMinutes: text(e.cancelCutoffMinutes),
    position: String(e.position),
    isActive: e.isActive,
    isHidden: e.isHidden,
    allowGuests: e.allowGuests,
    smsRemindersEnabled: e.smsRemindersEnabled,
    waitlistEnabled: e.waitlist?.enabled ?? false,
    payment: paymentFromSettings(e.payment),
    recurrence: recurrenceFromSettings(e.recurrence),
    successRedirectUrl: e.successRedirect?.url ?? '',
    successRedirectParameters: [...(e.successRedirect?.parameters ?? [])],
    includeInviteePersonalData: e.successRedirect?.includeInviteePersonalData ?? false,
    allowEmbedParent: e.successRedirect?.allowEmbedParent ?? false,
    notifications: notificationsFromSettings(e.notifications),
  }
}

/** What decides whether there are unsaved changes (not editing aids such as React keys). */
export function comparable(draft: EventTypeDraft): string {
  return JSON.stringify({
    ...draft,
    locationOptions: comparableLocations(draft),
    payment: draft.payment.enabled
      ? {
          currency: draft.payment.currency,
          amounts: draft.allowedDurationsMinutes.map(
            (duration) => draft.payment.amounts[duration] ?? '',
          ),
        }
      : null,
    recurrence: comparableRecurrence(draft.recurrence),
    notifications: comparableNotifications(draft.notifications),
    questions: draft.questions.map(({ key: _key, options, ...q }) => ({
      ...q,
      options: isChoice(q.type) ? options.map((o) => o.text) : [],
    })),
  })
}

/** "Intro call!" → "intro-call": a slug suggestion from a title. */
export function slugify(title: string): string {
  return title
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, EVENT_TYPE.slugMaxLength)
    .replace(/-+$/g, '')
}

/** Keep titles in any language usable without asking the host to invent a Latin link. */
export function suggestedBookingSlug(title: string, durationMinutes: string): string {
  if (!title.trim()) return ''
  const slug = slugify(title)
  const duration = parseWhole(durationMinutes)
  return /[a-z]/.test(slug) ? slug : `${duration !== null && duration > 0 ? duration : 30}-min`
}

/** The same distinct-count and length bounds as the scheduling service. */
export function durationToAddProblem(value: string, durations: number[]): UiText | null {
  const problem = wholeNumberProblem(value, RULES.durationMinutes, true)
  if (problem) return problem
  if (durations.includes(parseWhole(value) as number))
    return 'This duration is already in the list.'
  if (durations.length >= EVENT_TYPE.maxAllowedDurations) return 'Offer from 1 to 12 durations.'
  return null
}

export function allowedDurationsProblem(
  durations: number[],
  defaultDuration: string,
): UiText | null {
  if (durations.length < 1 || durations.length > EVENT_TYPE.maxAllowedDurations)
    return 'Offer from 1 to 12 durations.'
  if (
    durations.some(
      (value) =>
        !Number.isInteger(value) ||
        value < RULES.durationMinutes.min ||
        value > RULES.durationMinutes.max,
    )
  )
    return msg('Enter a number from {0} to {1}.', { '0': '1', '1': '1,440' })
  if (new Set(durations).size !== durations.length) return 'Offer each duration only once.'
  if (
    !wholeNumberProblem(defaultDuration, RULES.durationMinutes, true) &&
    !durations.includes(parseWhole(defaultDuration) as number)
  )
    return 'Include the default duration in the allowed durations.'
  return null
}

// Field ids, which are also the keys of FieldErrors.
export const questionField = (q: QuestionDraft, part: 'label' | 'type' | 'options') =>
  `question-${q.key}-${part}`
export const optionField = (q: QuestionDraft, o: OptionDraft) => `question-${q.key}-option-${o.key}`

const NUMBER_FIELDS = [
  ['durationMinutes', true],
  ['slotStepMinutes', false],
  ['bufferBeforeMinutes', true],
  ['bufferAfterMinutes', true],
  ['minimumNoticeMinutes', true],
  ['maxBookingsPerDay', false],
  ['maxBookingsPerWeek', false],
  ['maxBookingsPerMonth', false],
  ['bookingWindowDays', false],
  ['rescheduleCutoffMinutes', false],
  ['cancelCutoffMinutes', false],
] as const satisfies readonly (readonly [keyof typeof RULES, boolean])[]

const BOOKING_LIMIT_FIELDS = [
  'maxBookingsPerDay',
  'maxBookingsPerWeek',
  'maxBookingsPerMonth',
] as const
const BOOKING_LIMIT_PAIRS = [
  ['maxBookingsPerDay', 'maxBookingsPerWeek', 'Weekly limit must be at least the daily limit.'],
  ['maxBookingsPerWeek', 'maxBookingsPerMonth', 'Monthly limit must be at least the weekly limit.'],
  ['maxBookingsPerDay', 'maxBookingsPerMonth', 'Monthly limit must be at least the daily limit.'],
] as const

/** The problems with a draft, by field id; empty when it can be sent. */
export function validateDraft(draft: EventTypeDraft, baseline?: EventTypeDraft): FieldErrors {
  const errors: FieldErrors = {}
  if (draft.bookingMode === 'group') {
    const capacityProblem = wholeNumberProblem(draft.groupCapacity, { min: 2, max: 100 }, true)
    if (capacityProblem) errors.groupCapacity = capacityProblem
    if (draft.schedulingType !== 'individual' || draft.hostUserIds.length > 1)
      errors.bookingMode =
        'Group events require a single host, not collective or round-robin scheduling.'
    if (draft.allowGuests)
      errors.bookingMode = 'Turn off additional guests before enabling group events.'
    const locations = orderedLocations(draft)
    const defaultLocation = locations.find((location) => location.isDefault) ?? locations[0]
    if (defaultLocation?.kind === 'phone' && defaultLocation.askInvitee)
      errors.bookingMode = 'Group events cannot ask invitees for a meeting phone number.'
    // Every seat uses the occurrence's shared default, so the booking service refuses any
    // other option. Stop new configurations from offering choices nobody can book; an
    // untouched saved list is preserved on unrelated edits.
    if (
      locations.length > 1 &&
      (baseline?.bookingMode !== 'group' ||
        comparableLocations(baseline) !== comparableLocations(draft))
    )
      errors['location-kind'] =
        'Group events use one shared location for every seat. Remove the other location options.'
  }
  if (
    draft.waitlistEnabled &&
    draft.waitlistEnabled !== baseline?.waitlistEnabled &&
    (draft.schedulingType !== 'individual' || draft.hostUserIds.length > 1)
  )
    errors.waitlist =
      'Waitlists are available only for one-on-one event types with a single host (not round-robin or collective).'
  // Untouched stored notes may predate tighter write rules; omission preserves them.
  if (
    comparableNotifications(draft.notifications) !==
    comparableNotifications(baseline?.notifications ?? defaultNotificationsDraft())
  )
    Object.assign(errors, validateNotificationsDraft(draft.notifications))
  if (hasAutomaticLocation(draft, 'zoom')) {
    if (draft.schedulingType !== 'individual' || draft.hostUserIds.length > 1)
      errors['location-kind'] = msg(
        'Automatic Zoom supports individual meetings with exactly one host.',
      )
    if (!draft.zoomConnectionId)
      errors.zoomConnectionId = msg('Choose your own authorized Zoom meetings account.')
  }
  if (
    hasAutomaticLocation(draft, 'google_meet') &&
    draft.schedulingType === 'collective' &&
    !draft.hostUserIds.includes(draft.conferenceOrganizerUserId)
  )
    errors.conferenceOrganizer = msg('Choose the meeting organizer from the required hosts.')
  if (
    draft.schedulingType === 'collective' &&
    (draft.hostUserIds.length < 2 || draft.hostUserIds.length > 8)
  )
    errors.hosts = 'Choose two to eight required hosts.'
  if (
    draft.schedulingType === 'round_robin' &&
    (draft.hostUserIds.length < 1 || draft.hostUserIds.length > 8)
  )
    errors.hosts = 'Choose one to eight pool members.'
  if (new Set(draft.hostUserIds).size !== draft.hostUserIds.length)
    errors.hosts = 'Choose each host once.'
  const add = (field: string, problem: UiText | null) => {
    if (problem) errors[field] = problem
  }

  add('title', singleLineProblem(draft.title, 'a title', EVENT_TYPE.titleMaxLength))
  const slug = draft.slug.trim()
  if (slug === '') add('slug', 'Enter the last part of the booking link.')
  else if (slug.length > EVENT_TYPE.slugMaxLength) {
    add('slug', msg('Use at most {0} characters.', { '0': EVENT_TYPE.slugMaxLength }))
  } else if (!EVENT_TYPE.slugPattern.test(slug)) {
    add(
      'slug',
      'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
    )
  }
  const description = draft.description.trim()
  if (description.length > EVENT_TYPE.descriptionMaxLength) {
    add(
      'description',
      msg('Use at most {0} characters (now {1}).', {
        '0': EVENT_TYPE.descriptionMaxLength,
        '1': description.length,
      }),
    )
  } else if (!isMultiLineText(description)) {
    add('description', 'Remove special control characters (tabs and line breaks are fine).')
  }

  for (const [name, required] of NUMBER_FIELDS) {
    add(name, wholeNumberProblem(draft[name], RULES[name], required))
  }
  for (const [shorter, longer, message] of BOOKING_LIMIT_PAIRS) {
    const shorterValue = parseWhole(draft[shorter])
    const longerValue = parseWhole(draft[longer])
    if (
      !errors[shorter] &&
      !errors[longer] &&
      shorterValue !== null &&
      longerValue !== null &&
      longerValue < shorterValue
    )
      add(longer, message)
  }
  add(
    'allowedDurationsMinutes',
    allowedDurationsProblem(draft.allowedDurationsMinutes, draft.durationMinutes),
  )
  add(
    'position',
    wholeNumberProblem(
      draft.position,
      { min: EVENT_TYPE.positionMin, max: EVENT_TYPE.positionMax },
      true,
    ),
  )

  switch (draft.locationKind) {
    case 'phone':
      if (
        !(draft.phoneAskInvitee && draft.phone.trim() === '') &&
        !EVENT_TYPE.phonePattern.test(draft.phone.trim())
      ) {
        add('location-phone', 'Enter the number in international format, e.g. +14155550123.')
      }
      break
    case 'in_person':
      add(
        'location-address',
        singleLineProblem(draft.address, 'an address', EVENT_TYPE.addressMaxLength),
      )
      break
    case 'link':
      add('location-url', urlProblem(draft.url))
      break
  }

  const locations = orderedLocations(draft)
  const kinds = new Set<string>()
  for (const option of locations) {
    const field = `location-option-${option.id}`
    if (kinds.has(option.kind)) add('location-kind', 'Choose each location type only once.')
    kinds.add(option.kind)
    if (option.label !== undefined)
      add(`${field}-label`, singleLineProblem(option.label, 'a title', 100))
    if (option.id === draft.primaryLocationId) continue
    if (
      option.kind === 'phone' &&
      !option.askInvitee &&
      !EVENT_TYPE.phonePattern.test(option.number ?? '')
    )
      add(`${field}-value`, 'Enter the number in international format, e.g. +14155550123.')
    if (option.kind === 'in_person')
      add(
        `${field}-value`,
        singleLineProblem(option.address, 'an address', EVENT_TYPE.addressMaxLength),
      )
    if (option.kind === 'link') add(`${field}-value`, urlProblem(option.url))
  }

  if (draft.questions.length > QUESTIONS.maxQuestions) {
    add('questions', msg('Ask at most {0} questions.', { '0': QUESTIONS.maxQuestions }))
  }
  for (const q of draft.questions) {
    add(
      questionField(q, 'label'),
      singleLineProblem(q.label, 'a question', QUESTIONS.labelMaxLength),
    )
    if (!isChoice(q.type)) continue
    if (q.options.length === 0) add(questionField(q, 'options'), 'Add at least one option.')
    if (q.options.length > QUESTIONS.maxOptions) {
      add(
        questionField(q, 'options'),
        msg('Offer at most {0} options.', { '0': QUESTIONS.maxOptions }),
      )
    }
    const seen = new Set<string>()
    for (const o of q.options) {
      const option = o.text.trim()
      if (seen.has(option) && option !== '') {
        add(optionField(q, o), 'This option is already in the list.')
      } else {
        add(optionField(q, o), singleLineProblem(o.text, 'an option', QUESTIONS.optionMaxLength))
      }
      seen.add(option)
    }
  }
  return errors
}

function urlProblem(value: string): UiText | null {
  const given = value.trim()
  const max = EVENT_TYPE.urlMaxLength
  if (given === '') return 'Enter the link.'
  if (!isSingleLineText(given)) return 'Use a link without spaces or control characters.'
  let url: URL
  try {
    url = new URL(given)
  } catch {
    return 'Enter a full link starting with https:// or http://.'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    return 'Enter a link starting with https:// or http://.'
  }
  if (url.href.length > max) return msg('Use a link of at most {0} characters.', { '0': max })
  return null
}

const whole = (value: string) => parseWhole(value)

function primaryLocation(draft: EventTypeDraft): EventTypeBody['location'] {
  switch (draft.locationKind) {
    case '':
      return null
    case 'phone':
      return draft.phoneAskInvitee && draft.phone.trim() === ''
        ? { kind: 'phone', askInvitee: true }
        : { kind: 'phone', number: draft.phone.trim() }
    case 'in_person':
      return { kind: 'in_person', address: draft.address.trim() }
    case 'link':
      return { kind: 'link', url: draft.url.trim() }
    case 'zoom':
      return draft.autoCreateZoom ? { kind: 'zoom', autoCreate: true } : { kind: 'zoom' }
    case 'google_meet':
      return draft.autoCreateMeet
        ? { kind: 'google_meet', autoCreate: true }
        : { kind: 'google_meet' }
    default:
      return { kind: draft.locationKind }
  }
}

/** Replacing a choice must never reuse the identity of its previous kind. */
export function changeLocationKind(draft: EventTypeDraft, kind: LocationKind | ''): EventTypeDraft {
  if (kind === draft.locationKind) return draft
  const id = `location_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
  const options =
    draft.locationOptions === null
      ? null
      : orderedLocations(draft).flatMap((option) => {
          if (draft.primaryLocationId !== option.id) return [option]
          return kind ? [{ ...option, id }] : []
        })
  return { ...draft, locationKind: kind, primaryLocationId: id, locationOptions: options }
}

/** Keep the visible choice attached to its stable option id when options are reordered. */
export function orderedLocations(draft: EventTypeDraft): LocationOption[] {
  const primary = primaryLocation(draft)
  const options = draft.locationOptions ?? []
  const found = options.some((option) => option.id === draft.primaryLocationId)
  const result = options.flatMap((option) => {
    if (option.id !== draft.primaryLocationId) return [option]
    return primary
      ? [
          {
            id: option.id,
            ...(option.label && { label: option.label }),
            ...(option.isDefault && { isDefault: true as const }),
            ...primary,
          },
        ]
      : []
  })
  if (!found && primary) result.unshift({ id: draft.primaryLocationId, ...primary })
  return result
}

/** The first option is the default whether its marker is explicit or implicit. */
function comparableLocations(draft: EventTypeDraft): string {
  return JSON.stringify(
    orderedLocations(draft).map(({ isDefault, ...option }, index) => ({
      ...option,
      ...(index > 0 && isDefault && { isDefault }),
    })),
  )
}

/** Conference controls apply to every offered provider, including a non-default choice. */
export function hasAutomaticLocation(draft: EventTypeDraft, kind: 'google_meet' | 'zoom'): boolean {
  return orderedLocations(draft).some(
    (option) => option.kind === kind && option.autoCreate === true,
  )
}

export function paidDraftSupported(draft: EventTypeDraft, personal: boolean): boolean {
  return isPaidEventSupported({
    personal,
    schedulingType: draft.schedulingType,
    bookingMode: draft.bookingMode,
    hostCount: draft.hostUserIds.length || (personal ? 1 : 0),
    allowGuests: draft.allowGuests,
    waitlistEnabled: draft.waitlistEnabled,
    recurringEnabled: draft.recurrence.enabled,
    locationKinds: orderedLocations(draft).map((option) => option.kind),
  })
}

export function draftQuestions(questions: readonly QuestionDraft[]): Schemas['Question'][] {
  return questions.map((q) => ({
    id: q.id,
    label: q.label.trim(),
    type: q.type,
    required: q.required,
    ...(isChoice(q.type) && { options: q.options.map((o) => o.text.trim()) }),
  }))
}

/** The API body for a draft that passed validateDraft. */
export function toInput(draft: EventTypeDraft): EventTypeBody {
  const location = primaryLocation(draft)
  return {
    ...(draft.hostUserIds.length > 0 && {
      schedulingType: draft.schedulingType,
      conferenceOrganizer:
        draft.schedulingType === 'collective' && draft.conferenceOrganizerUserId
          ? { userId: draft.conferenceOrganizerUserId }
          : null,
      hosts: draft.hostUserIds.map((userId) => ({ userId })),
    }),
    ...(hasAutomaticLocation(draft, 'zoom') && {
      zoomConnectionId: draft.zoomConnectionId || null,
    }),
    ...(draft.bookingMode === 'group' && {
      bookingMode: draft.bookingMode,
      groupCapacity: whole(draft.groupCapacity),
    }),
    title: draft.title.trim(),
    slug: draft.slug.trim(),
    description: draft.description.trim() || null,
    durationMinutes: whole(draft.durationMinutes) as number,
    ...(draft.allowedDurationsMinutes.length > 1 && {
      allowedDurationsMinutes: [...draft.allowedDurationsMinutes],
    }),
    slotStepMinutes: whole(draft.slotStepMinutes),
    bufferBeforeMinutes: whole(draft.bufferBeforeMinutes) as number,
    bufferAfterMinutes: whole(draft.bufferAfterMinutes) as number,
    minimumNoticeMinutes: whole(draft.minimumNoticeMinutes) as number,
    maxBookingsPerDay: whole(draft.maxBookingsPerDay),
    maxBookingsPerWeek: whole(draft.maxBookingsPerWeek),
    maxBookingsPerMonth: whole(draft.maxBookingsPerMonth),
    bookingWindowDays: whole(draft.bookingWindowDays),
    rescheduleCutoffMinutes: whole(draft.rescheduleCutoffMinutes),
    cancelCutoffMinutes: whole(draft.cancelCutoffMinutes),
    ...(draft.locationOptions === null && !(location?.kind === 'phone' && location.askInvitee)
      ? { location }
      : { locations: orderedLocations(draft).length ? orderedLocations(draft) : null }),
    questions: draftQuestions(draft.questions),
    scheduleId: draft.schedulingType !== 'individual' ? null : draft.scheduleId || null,
    position: whole(draft.position) as number,
    isActive: draft.isActive,
    isHidden: draft.isHidden,
    allowGuests: draft.allowGuests,
    smsRemindersEnabled: draft.smsRemindersEnabled,
    ...(draft.waitlistEnabled && { waitlist: { enabled: true } }),
    ...(draft.payment.enabled && {
      payment: paymentInput(draft.payment, draft.allowedDurationsMinutes),
    }),
    ...(draft.successRedirectUrl !== '' && { successRedirect: redirectInput(draft) }),
    ...(comparableNotifications(draft.notifications) !==
      comparableNotifications(defaultNotificationsDraft()) && {
      notifications: notificationsInput(draft.notifications),
    }),
  }
}

/** Preserve saved authorization and dormant pools during ordinary metadata edits. */
export function toPatchInput(
  draft: EventTypeDraft,
  baseline: EventTypeDraft,
  changedFieldsOnly = false,
): EventTypeBody {
  const body = toInput(draft)
  if (draft.bookingMode === baseline.bookingMode) delete body.bookingMode
  else {
    body.bookingMode = draft.bookingMode
    body.groupCapacity = draft.bookingMode === 'group' ? whole(draft.groupCapacity) : null
  }
  if (
    draft.bookingMode === baseline.bookingMode &&
    whole(draft.groupCapacity) === whole(baseline.groupCapacity)
  )
    delete body.groupCapacity
  // Omit untouched timing settings, limits and deadlines so metadata saves preserve
  // concurrent configuration edits. Display-unit changes never modify these values.
  for (const name of [
    ...BOOKING_LIMIT_FIELDS,
    'durationMinutes',
    'minimumNoticeMinutes',
    'bookingWindowDays',
    'bufferBeforeMinutes',
    'bufferAfterMinutes',
    'rescheduleCutoffMinutes',
    'cancelCutoffMinutes',
  ] as const) {
    if (whole(draft[name]) === whole(baseline[name])) delete body[name]
  }
  // The compatibility field cannot represent a complete option list. Leave it out when
  // untouched, so metadata saves also preserve options configured by a newer client.
  if (JSON.stringify(body.location) === JSON.stringify(toInput(baseline).location))
    delete body.location
  if (comparableLocations(draft) === comparableLocations(baseline)) delete body.locations
  // A metadata save must preserve waitlist changes made outside this editor session.
  if (draft.waitlistEnabled === baseline.waitlistEnabled) delete body.waitlist
  else body.waitlist = { enabled: draft.waitlistEnabled }
  const payment = paymentInput(draft.payment, draft.allowedDurationsMinutes)
  if (
    JSON.stringify(payment) ===
    JSON.stringify(paymentInput(baseline.payment, baseline.allowedDurationsMinutes))
  )
    delete body.payment
  else body.payment = payment
  // Saved targets can stop meeting instance policy. Do not re-submit an untouched target,
  // or overwrite another client's redirect edit with this editor session's older copy.
  if (JSON.stringify(redirectInput(draft)) === JSON.stringify(redirectInput(baseline)))
    delete body.successRedirect
  else body.successRedirect = redirectInput(draft)
  // Only this session's changes replace the complete notification policy.
  if (
    comparableNotifications(draft.notifications) === comparableNotifications(baseline.notifications)
  )
    delete body.notifications
  else body.notifications = notificationsInput(draft.notifications)
  // Preserve a concurrent API edit when this session did not change the offered lengths.
  if (draft.allowedDurationsMinutes.join() === baseline.allowedDurationsMinutes.join())
    delete body.allowedDurationsMinutes
  else body.allowedDurationsMinutes = draft.allowedDurationsMinutes.slice()
  const sameHosts =
    draft.schedulingType === baseline.schedulingType &&
    [...draft.hostUserIds].sort().join() === [...baseline.hostUserIds].sort().join()
  if (sameHosts) {
    delete body.schedulingType
    delete body.hosts
    if (draft.conferenceOrganizerUserId === baseline.conferenceOrganizerUserId)
      delete body.conferenceOrganizer
  }
  if (draft.zoomConnectionId === baseline.zoomConnectionId) delete body.zoomConnectionId
  if (
    draft.locationKind === 'zoom' &&
    baseline.locationKind === 'zoom' &&
    draft.autoCreateZoom === baseline.autoCreateZoom
  )
    delete body.location
  if (
    (hasAutomaticLocation(baseline, 'google_meet') && hasAutomaticLocation(draft, 'google_meet')) ||
    (hasAutomaticLocation(baseline, 'zoom') && hasAutomaticLocation(draft, 'zoom'))
  ) {
    if (draft.locationKind === 'google_meet') delete body.location
    if (draft.scheduleId === baseline.scheduleId) delete body.scheduleId
  }
  if (draft.schedulingType !== 'individual' && sameHosts) delete body.scheduleId
  if (changedFieldsOnly) {
    const previous = toInput(baseline)
    // A grant for one setting need not carry authority to rewrite unrelated fields.
    for (const field of [
      'title',
      'slug',
      'description',
      'slotStepMinutes',
      'questions',
      'position',
      'isActive',
      'isHidden',
      'allowGuests',
      'smsRemindersEnabled',
    ] as const) {
      if (JSON.stringify(body[field]) === JSON.stringify(previous[field])) delete body[field]
    }
    if (sameHosts && draft.scheduleId === baseline.scheduleId) delete body.scheduleId
  }
  return body
}

/** Field labels for the error summary, by field id. */
export function fieldLabels(draft: EventTypeDraft): Record<string, UiText> {
  const labels: Record<string, UiText> = {
    bookingMode: 'Booking mode',
    groupCapacity: 'Seats per session',
    hosts: 'Hosts',
    zoomConnectionId: 'Zoom meetings account',
    conferenceOrganizer: 'Meeting organizer',
    title: 'Title',
    slug: 'Booking link',
    description: 'Description',
    durationMinutes: 'Duration (minutes)',
    allowedDurationsMinutes: 'Allowed durations',
    slotStepMinutes: 'Start times every',
    'location-kind': 'Location',
    'location-phone': 'Phone number',
    'location-address': 'Address',
    'location-url': 'Meeting link',
    questions: 'Questions',
    scheduleId: 'Schedule',
    bufferBeforeMinutes: 'Buffer before',
    bufferAfterMinutes: 'Buffer after',
    minimumNoticeMinutes: 'Minimum notice',
    maxBookingsPerDay: 'Daily limit',
    maxBookingsPerWeek: 'Weekly limit',
    maxBookingsPerMonth: 'Monthly limit',
    bookingWindowDays: 'Booking window',
    rescheduleCutoffMinutes: 'Invitee reschedule deadline',
    cancelCutoffMinutes: 'Invitee cancellation deadline',
    position: 'Position',
    waitlist: 'Booking waitlist',
    payment: 'Payments',
    ...recurrenceLabels,
    successRedirect: 'After booking',
    'successRedirect.url': 'Continue to URL',
    'successRedirect.parameters': 'URL parameters',
    'successRedirect.includeInviteePersonalData': 'Allow sharing invitee name and email',
    'successRedirect.allowEmbedParent': 'Allow embedded bookings to open the parent page',
    notifications: 'Reminders and follow-ups',
    'notifications.reminders': 'Pre-meeting reminders',
    'notifications.followUps': 'Post-meeting follow-ups',
  }
  for (const duration of draft.allowedDurationsMinutes)
    labels[paymentAmountField(duration)] = paymentAmountLabel(duration)
  for (const option of orderedLocations(draft)) {
    labels[`location-option-${option.id}-label`] = 'Location label'
    labels[`location-option-${option.id}-value`] = 'Location'
  }
  for (const category of ['reminders', 'followUps'] as const) {
    draft.notifications[category].forEach((rule, index) => {
      const name = msg(category === 'reminders' ? 'Reminder {number}' : 'Follow-up {number}', {
        number: index + 1,
      })
      for (const part of ['id', 'offsetMinutes', 'recipients', 'hostNote'] as const)
        labels[notificationField(category, rule, part)] = name
    })
  }
  draft.questions.forEach((q, i) => {
    const name = msg('Question {0}', { '0': i + 1 })
    labels[questionField(q, 'label')] = name
    labels[questionField(q, 'type')] = msg('Question {0} type', { '0': i + 1 })
    labels[questionField(q, 'options')] = msg('Question {0} options', { '0': i + 1 })
    q.options.forEach((o, j) => {
      labels[optionField(q, o)] = msg('Question {0}, option {1}', { '0': i + 1, '1': j + 1 })
    })
  })
  return labels
}

const RULE_MESSAGES: Record<string, UiText> = Object.fromEntries(
  Object.entries(RULES).map(([name, { min, max }]) => [
    name,
    msg('Enter a number from {0} to {1}.', {
      '0': min.toLocaleString('en'),
      '1': max.toLocaleString('en'),
    }),
  ]),
)

/**
 * The server's refusal of a draft, as field messages where it names a field (its codes are
 * documented on the event type routes), and otherwise as a message for the whole form.
 */
export function serverErrors(
  err: unknown,
  draft: EventTypeDraft,
): { fields: FieldErrors; message: UiText | null } {
  if (!(err instanceof RequestError)) return { fields: {}, message: null }
  const notificationErrors = notificationServerErrors(err, draft.notifications)
  if (notificationErrors) return { fields: notificationErrors, message: null }
  const field = (id: string, message: UiText) => ({ fields: { [id]: message }, message: null })
  const detail = err.message
  if (
    (err.code === 'invalid_success_redirect' || err.code === 'invalid_request') &&
    err.field?.startsWith('successRedirect')
  ) {
    const messages: Record<string, UiText> = {
      successRedirect: 'Check the after-booking settings and try again.',
      'successRedirect.url':
        'Use an absolute HTTPS URL of at most 2000 characters, without spaces or user information. Local hosts need permission from your instance operator.',
      'successRedirect.parameters': 'Choose only the listed URL parameters, without duplicates.',
      'successRedirect.includeInviteePersonalData':
        'Allow sharing invitee name and email before selecting those parameters.',
      'successRedirect.allowEmbedParent':
        'Choose whether embedded bookings may open the parent page.',
    }
    const message = messages[err.field]
    if (message) return field(err.field, message)
  }
  switch (err.code) {
    case 'invalid_recurrence':
      return field('recurrence', 'Check the recurring booking settings and try again.')
    case 'recurrence_not_supported':
      return field('recurrence', 'Recurring booking settings are unavailable for this event.')
    case 'payment_settings_unavailable':
      return field('payment', 'Paid booking settings are unavailable on this instance.')
    case 'payment_flow_unsupported':
      return field('payment', unsupportedPayment)
    case 'invalid_payment_price':
      return field('payment', 'Check the price for every duration and try again.')
    case 'invalid_group_configuration':
      return field(
        'bookingMode',
        'Check the group settings: use one host, 2–100 seats, no additional guests and no invitee phone location.',
      )
    case 'group_mode_has_bookings':
      return field(
        'bookingMode',
        'Booking mode cannot change while upcoming confirmed bookings exist.',
      )
    case 'location_options_conflict':
      return {
        fields: {},
        message: msg(
          'The saved location options cannot be changed here. Keep the location unchanged and try again.',
        ),
      }
    case 'waitlist_unsupported':
      return field(
        'waitlist',
        'Waitlists are available only for one-on-one event types with a single host (not round-robin or collective).',
      )
    case 'automatic_zoom_disabled':
      return field('location-kind', 'Automatic Zoom meetings are disabled on this instance.')
    case 'automatic_zoom_unavailable':
    case 'invalid_zoom_connection':
      return field(
        'zoomConnectionId',
        'Choose your own active Zoom account with meeting permissions. Reconnect it in Conference accounts if needed.',
      )
    case 'automatic_zoom_host_policy':
      return field(
        'location-kind',
        'Automatic Zoom supports individual meetings with exactly one host.',
      )
    case 'zoom_host_session_required':
      return field(
        'zoomConnectionId',
        'The assigned host must configure Zoom in their own signed-in session.',
      )
    case 'microsoft_teams_host_policy':
      return field('location-kind', 'Microsoft Teams requires individual scheduling with one host.')
    case 'microsoft_teams_host_session_required':
      return field(
        'location-kind',
        'The assigned host must configure Microsoft Teams in their own signed-in session.',
      )
    case 'microsoft_teams_calendar_unavailable':
      return field(
        'location-kind',
        'The host needs a Microsoft 365 work or school calendar selected for booking write-back.',
      )
    case 'invalid_conference_organizer':
      return field('conferenceOrganizer', 'Choose the meeting organizer from the required hosts.')
    case 'automatic_meet_disabled':
      return field(
        'location-kind',
        'Automatic creation is unavailable on this instance or meeting mode. You can keep the provider label or use your own meeting link.',
      )
    case 'automatic_meet_mode_unsupported':
      return field(
        'location-kind',
        'Automatic Google Meet supports individual meetings with one host only.',
      )
    case 'automatic_meet_unavailable':
      return field(
        'location-kind',
        'The organizer needs an owned, Meet-capable Google calendar. Other hosts can receive invitations without connecting a calendar. Configured Google calendars get ordinary copies after the link is ready.',
      )
    case 'invalid_slug':
      return field(
        'slug',
        'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
      )
    case 'slug_taken':
      return field('slug', 'Another of your event types already uses this link. Choose another.')
    case 'invalid_hosts':
      return field(
        'hosts',
        'Choose one host for an individual event, two to eight for a collective event, or one to eight for round robin.',
      )
    case 'invalid_schedule_id':
      return field('scheduleId', 'This schedule no longer exists. Choose another one.')
    case 'invalid_event_type': {
      // The message names the field first: "durationMinutes must be …".
      const name = /^([A-Za-z]+)\b/.exec(detail)?.[1] ?? ''
      if (name === 'allowedDurationsMinutes') {
        const problem = detail.includes('distinct')
          ? 'Offer each duration only once.'
          : detail.includes('include durationMinutes')
            ? 'Include the default duration in the allowed durations.'
            : 'Offer from 1 to 12 durations.'
        return field('allowedDurationsMinutes', problem)
      }
      for (const [shorter, longer, message] of BOOKING_LIMIT_PAIRS) {
        if (detail === `${longer} must be at least ${shorter}`) {
          const shorterValue = parseWhole(draft[shorter])
          const longerValue = parseWhole(draft[longer])
          if (shorterValue === null || longerValue === null || shorterValue <= longerValue)
            return field(
              longer,
              'Booking limits changed elsewhere. Reload to see the current limits before saving again. Your changes have not been saved.',
            )
          return field(longer, message)
        }
      }
      if (Object.hasOwn(RULE_MESSAGES, name)) return field(name, RULE_MESSAGES[name] as UiText)
      if (name === 'title') {
        return field('title', 'Use one line of up to 200 characters without control characters.')
      }
      if (name === 'description') {
        return field(
          'description',
          'Use at most 5000 characters, without control characters other than tabs and line breaks.',
        )
      }
      if (name === 'position') return field('position', 'Enter a whole number.')
      return { fields: {}, message: literal(detail) }
    }
    case 'invalid_locations':
      return field('location-kind', literal(detail))
    case 'invalid_location': {
      if (/location\.number/.test(detail)) {
        return field(
          'location-phone',
          'Enter the number in international format, e.g. +14155550123.',
        )
      }
      if (/location\.address/.test(detail)) {
        return field('location-address', 'Enter an address of up to 500 characters on one line.')
      }
      if (/location\.url/.test(detail)) {
        return field('location-url', 'Enter an http or https link of up to 2000 characters.')
      }
      return field('location-kind', literal(detail))
    }
    case 'invalid_questions': {
      // "questions.2.options.1: …", "questions.0.label: …" or a message about the list.
      const match = /^questions\.(\d+)(?:\.(\w+))?(?:\.(\d+))?: (.*)$/s.exec(detail)
      const q = match ? draft.questions[Number(match[1])] : undefined
      if (!match || !q) return field('questions', literal(detail))
      const [, , part, optionIndex, problem = detail] = match
      if (part === 'options') {
        const o = optionIndex === undefined ? undefined : q.options[Number(optionIndex)]
        return o
          ? field(optionField(q, o), literal(problem))
          : field(questionField(q, 'options'), literal(problem))
      }
      if (part === 'type') return field(questionField(q, 'type'), literal(problem))
      return field(questionField(q, 'label'), literal(problem))
    }
    default:
      return { fields: {}, message: literal(detail) }
  }
}

function redirectInput(draft: EventTypeDraft): EventTypeBody['successRedirect'] {
  if (draft.successRedirectUrl === '') return null
  return {
    // Preserve the exact input for service validation, including rejected whitespace.
    url: draft.successRedirectUrl,
    parameters: SUCCESS_REDIRECT_PARAMETERS.filter((parameter) =>
      draft.successRedirectParameters.includes(parameter),
    ),
    includeInviteePersonalData: draft.includeInviteePersonalData,
    allowEmbedParent: draft.allowEmbedParent,
  }
}
