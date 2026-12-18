import { createSmtpMailer } from '@hourmere/mail'
import { z } from 'zod'

interface PilotConfig {
  WORKFLOWS_ENABLED: boolean
  PUBLIC_URL?: string | undefined
  MAIL_FROM?: string | undefined
  SMTP_URL?: string | undefined
  MAIL_WEBHOOK_SECRET?: string | undefined
  MAIL_MAX_PER_HOUR: number
  WORKFLOW_MAIL_MAX_PER_HOUR: number
  WORKFLOW_OWNER_MAIL_MAX_PER_HOUR: number
}

/** Validate all roles identically. Never allow a URL parser or transport
 * exception to print the operator's SMTP credentials. No provider I/O. */
export function hostMailConfiguration(env: NodeJS.ProcessEnv, config: PilotConfig) {
  const url = env.CLOUD_HOST_MAIL_SMTP_URL
  const from = env.CLOUD_HOST_MAIL_FROM
  const agentId = env.CLOUD_HOST_MAIL_AGENT_ID
  const error = new Error(
    'Invalid CLOUD_WORKFLOW_TEMPLATES_ENABLED prerequisites: see the Cloud host mail deployment guide',
  )
  if (
    !config.WORKFLOWS_ENABLED ||
    !config.MAIL_WEBHOOK_SECRET ||
    config.MAIL_MAX_PER_HOUR < 5 ||
    !config.WORKFLOW_MAIL_MAX_PER_HOUR ||
    !config.WORKFLOW_OWNER_MAIL_MAX_PER_HOUR ||
    !config.PUBLIC_URL ||
    !config.PUBLIC_URL.startsWith('https://') ||
    !config.SMTP_URL ||
    !config.MAIL_FROM ||
    env.CLOUD_HOST_MAIL_POLICY_VERSION !== '1' ||
    !url ||
    !from ||
    !z.email().safeParse(from).success ||
    !agentId ||
    !/^[!-~]{1,256}$/.test(agentId)
  )
    throw error
  try {
    const origin = new URL(config.PUBLIC_URL)
    const custom = new URL(url)
    const core = new URL(config.SMTP_URL)
    const coreSender = createSmtpMailer({
      url: config.SMTP_URL,
      from: config.MAIL_FROM,
    }).senderEmail
    const domain = from.split('@')[1]?.toLowerCase()
    if (
      (origin.origin !== config.PUBLIC_URL && `${origin.origin}/` !== config.PUBLIC_URL) ||
      !['smtp:', 'smtps:'].includes(custom.protocol) ||
      !custom.username ||
      !custom.password ||
      !custom.hostname ||
      custom.search ||
      custom.hash ||
      (custom.pathname && custom.pathname !== '/') ||
      decodeURIComponent(custom.username) === decodeURIComponent(core.username) ||
      decodeURIComponent(custom.password) === decodeURIComponent(core.password) ||
      !coreSender ||
      !domain ||
      domain.split('.').length < 3 ||
      domain === coreSender.split('@')[1]?.toLowerCase()
    )
      throw error
    return { url, from: `Hourmere <${from}>`, agentId }
  } catch {
    throw error
  }
}
