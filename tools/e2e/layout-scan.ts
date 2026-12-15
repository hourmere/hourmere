import { AuditPageNavigationError } from './audit-pages.ts'
import { type AuditFinding, safeAuditErrorMessage } from './reports.ts'

function navigationError(error: unknown) {
  if (error instanceof AuditPageNavigationError) return error.diagnostic
  return {
    step: 'open-page',
    message: safeAuditErrorMessage(error instanceof Error ? error.message : ''),
  }
}

export async function scanLayoutPage(
  navigate: () => Promise<void>,
  measureLayout: () => Promise<AuditFinding[]>,
  measureKeyboard: () => Promise<AuditFinding[]>,
): Promise<AuditFinding[]> {
  const findings: AuditFinding[] = []
  try {
    await navigate()
  } catch (error) {
    const firstError = navigationError(error)
    try {
      await navigate()
    } catch (retryError) {
      return [
        {
          code: 'scan-error',
          phase: 'navigate',
          errors: [firstError, navigationError(retryError)],
        },
      ]
    }
    findings.push({ code: 'scan-flaky', phase: 'navigate', errors: [firstError] })
  }

  let phase: 'layout' | 'keyboard' = 'layout'
  try {
    findings.push(...(await measureLayout()))
    phase = 'keyboard'
    findings.push(...(await measureKeyboard()))
  } catch {
    findings.push({ code: 'scan-error', phase })
  }
  return findings
}
