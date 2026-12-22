import type { Schemas } from '../../api/client.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { useMe } from '../../session.tsx'

type Email = Extract<Schemas['WorkflowAction'], { type: 'email' }>

export function bookerOnly(action: Email) {
  return action.recipients.length === 1 && action.recipients[0] === 'booker'
}

export function useWorkflowTemplatePolicy() {
  const { entitlements } = useMe().organization
  const features = entitlements?.features
  const plan = entitlements?.plan
  if (features?.workflows === false || features?.['mail.templates'] === false) return 'off'
  if (features?.workflows !== true || features?.['mail.templates'] !== true) return 'unknown'
  // Only self-hosted discovery can grant templates without an assigned plan.
  if (plan === null) return 'self-hosted'
  return plan === 'pro' || plan === 'team' ? 'cloud' : 'unknown'
}

export function WorkflowTemplateHint({
  policy,
  incompatibleAudience,
}: {
  policy: ReturnType<typeof useWorkflowTemplatePolicy>
  incompatibleAudience: boolean
}) {
  const { t } = useI18n()
  if (policy === 'self-hosted') return null
  const message = {
    unknown: 'We could not verify whether custom email text is available.',
    off: 'Custom email text is unavailable in this space.',
    cloud: incompatibleAudience
      ? 'Select only the booker to use custom text, or remove all translations.'
      : 'Only the booker can receive custom text after safety checks. Leave out links and subject variables. The body supports only {start} and {end}.',
  } as const
  return (
    <p className="hint" role="status">
      {t(message[policy], { start: '{{booking.start}}', end: '{{booking.end}}' })}
    </p>
  )
}
