import { interfaceLanguages } from '@hourmere/core/language'
import { renderMailSource } from '@hourmere/mail'
import { mailCatalogues, mailMessage } from '@hourmere/mail/catalogue'
import { escapeHtml } from '@hourmere/mail/text'
import { describe, expect, it } from 'vitest'
import { decodeMime, headerValues } from '../../notifications/src/testing/raw-mime.ts'
import { validateWorkflowDefinition } from './definition.ts'
import { renderWorkflowEmail, type WorkflowEmailInput } from './email.ts'
import { candidate, personalContext } from './testing.ts'

const origin = 'https://hourmere.example'
const controls = {
  unsubscribe: `${origin}/booking/host-mail/stop#${'A'.repeat(43)}`,
  report: `${origin}/booking/host-mail/report#${'B'.repeat(43)}`,
}

function email(subject = 'Workshop', body = 'Welcome', locale = 'en'): WorkflowEmailInput {
  return {
    action: { type: 'email', recipients: ['booker'], content: { [locale]: { subject, body } } },
    trigger: 'before_start',
    context: { owner: 'personal', eventType: undefined },
    recipient: { name: 'Ada', timeZone: 'UTC', locale },
    eventType: { title: 'Consultation' },
    booking: {
      start: Temporal.Instant.from('2026-11-20T10:00:00Z'),
      end: Temporal.Instant.from('2026-11-20T10:30:00Z'),
    },
    followUpHostNotesEnabled: false,
    cloud: { hostName: 'Lou & Co', controls },
  }
}

function validate(input: WorkflowEmailInput) {
  return validateWorkflowDefinition(candidate({ actions: [input.action] }), {
    ...personalContext,
    cloud: true,
  })
}

describe('protected Cloud workflow email', () => {
  it('applies NFC and CRLF normalization and quotes inert copy in both MIME alternatives', async () => {
    const input = email(
      '  Cafe\u0301  ',
      '  مرحبا <strong>&</strong>\r\nStart {{booking.start}}\nEnd {{booking.end}}  ',
    )
    expect(validate(input).actions).toMatchObject([
      {
        content: {
          en: {
            subject: 'Café',
            body: 'مرحبا <strong>&</strong>\nStart {{booking.start}}\nEnd {{booking.end}}',
          },
        },
      },
    ])
    const message = renderWorkflowEmail(input)
    expect(message.subject).toBe('[Booking host] Café')
    expect(message.text).toContain('Message from your booking host, Lou & Co, sent via Hourmere')
    expect(message.html).toContain(
      'Message from your booking host, <bdi>Lou &amp; Co</bdi>, sent via Hourmere',
    )
    expect(message.text).toContain(
      '> مرحبا <strong>&</strong>\n> Start Nov 20, 2026, 10:00 AM\n> End Nov 20, 2026, 10:30 AM',
    )
    expect(message.html).toContain(
      '<blockquote><bdi dir="auto">مرحبا &lt;strong&gt;&amp;&lt;/strong&gt;</bdi><br>',
    )
    expect(message.html).not.toMatch(/<strong>|<img|style=|<script|cid:/)
    expect(message.html.match(/<a /g)).toHaveLength(2)
    const source = await renderMailSource(
      { ...message, to: 'booker@example.test', sensitive: true },
      'Hourmere <mail@pilot.example.test>',
      new Date('2026-11-20T09:00:00Z'),
    )
    const raw = decodeMime(source)
    expect(headerValues(raw, 'from')).toEqual(['Hourmere <mail@pilot.example.test>'])
    expect(headerValues(raw, 'to')).toEqual(['booker@example.test'])
    for (const header of ['reply-to', 'cc', 'bcc']) expect(headerValues(raw, header)).toEqual([])
    expect(raw.decoded).toContain(message.html)
    expect(raw.decoded).toContain(message.text.replaceAll('\n', '\r\n'))
    expect(raw.text).not.toMatch(/content-disposition: attachment|text\/calendar|cid:|<img/)
  })

  it.each(interfaceLanguages('public'))(
    'localizes safeguards, quotes time and keeps exact links for %s',
    (locale) => {
      const message = renderWorkflowEmail(
        email('Workshop', '{{booking.start}} – {{booking.end}}', locale),
      )
      expect(message).toMatchObject({
        contentSource: 'custom',
        locale,
        templateLocale: locale,
        subject: `${mailMessage(locale, 'hostMail.prefix')} Workshop`,
      })
      for (const key of [
        'hostMail.notice',
        'hostMail.warning',
        'hostMail.unsubscribe',
        'hostMail.report',
      ] as const) {
        expect(message.text).toContain(mailMessage(locale, key))
        expect(message.html).toContain(escapeHtml(mailMessage(locale, key)))
      }
      for (const url of Object.values(controls)) {
        expect(message.text).toContain(url)
        expect(message.html).toContain(`href="${url}"`)
      }
      expect(message.text).toContain('(UTC)')
      expect(message.text).not.toContain('{{')
    },
  )

  it('falls back as a pair on missing translations and replaces dangerous untrusted labels', () => {
    const input = email()
    input.cloud = { hostName: 'a [dot] bad', controls }
    expect(renderWorkflowEmail(input).text).toContain(
      'Message from your booking host, sent via Hourmere',
    )
    input.recipient.locale = 'zh-CN'
    input.recipient.name = 'evil。example'
    input.eventType.title = 'Secret\u200bTitle'
    const localized = renderWorkflowEmail(input)
    expect(localized).toMatchObject({
      contentSource: 'built_in',
      templateLocale: 'zh-CN',
      fallback: 'missing_translation',
    })
    for (const part of [localized.subject, localized.text, localized.html]) {
      expect(part).toContain('会议')
      expect(part).not.toMatch(/evil|Secret|Workshop|Welcome|host-mail/)
    }
    expect(localized.text).toContain('预约人')
    input.recipient.locale = 'xx'
    expect(renderWorkflowEmail(input)).toMatchObject({
      contentSource: 'built_in',
      templateLocale: 'en',
      subject: 'Upcoming booking: Meeting',
    })
    const french = mailCatalogues.fr
    const report = french?.['hostMail.report']
    if (!french || !report) throw new Error('Missing test translation')
    delete french['hostMail.report']
    try {
      expect(renderWorkflowEmail(email('Atelier', 'Bonjour', 'fr'))).toMatchObject({
        templateLocale: 'en',
        subject: '[Booking host] Atelier',
        text: expect.stringContaining('Report abuse'),
      })
    } finally {
      french['hostMail.report'] = report
    }
  })

  it('requires an exclusively booker audience and two purpose-specific HTTPS actions', () => {
    const input = email()
    const closed = () =>
      expect(renderWorkflowEmail(input)).toMatchObject({
        contentSource: 'built_in',
        subject: 'Upcoming booking: Consultation',
      })
    for (const recipients of [
      ['hosts'],
      ['guests'],
      ['booker', 'hosts'],
      ['booker', 'guests'],
    ] as const) {
      input.action.recipients = [...recipients]
      closed()
    }
    input.action.recipients = ['booker']
    input.cloud = {}
    closed()
    for (const report of [
      controls.unsubscribe,
      controls.report.replace('https:', 'http:'),
      controls.report.replace(origin, 'https://other.example'),
      `${controls.report}?redirect=1`,
    ]) {
      input.cloud = { controls: { ...controls, report } }
      closed()
    }
  })

  it('enforces bytes and lines before trimming, and reserves space for attribution after expansion', () => {
    const subject = '界'.repeat(40)
    const body = 'ä'.repeat(1000)
    const message = renderWorkflowEmail(email(subject, body))
    expect(message.subject).toBe(`[Booking host] ${subject}`)
    expect(message.text).toContain(body)
    expect(message.text.endsWith('Hourmere never asks for a password or payment here.')).toBe(true)
    expect(message.html.endsWith('Hourmere never asks for a password or payment here.</p>')).toBe(
      true,
    )
    for (const input of [
      email(`${subject} `),
      email('Test', `${body} `),
      email('Test', `${'\n'.repeat(20)}Text`),
    ]) {
      expect(() => validate(input)).toThrow(expect.objectContaining({ code: 'invalid_workflow' }))
      expect(renderWorkflowEmail(input).contentSource).toBe('built_in')
    }
    for (const body of ['{{booking.start}}'.repeat(117), '{{booking.end}}.example']) {
      const input = email('Workshop', body)
      validate(input)
      expect(renderWorkflowEmail(input).contentSource).toBe('built_in')
    }
  })

  it('checks raw source and split links on save and again when rendering saved copy', () => {
    for (const body of [
      '\ud800',
      '\u0000foo',
      'private\u007f',
      '\tHello',
      '\u0085Hi',
      '\u202eHi',
      '\u2067test',
      '\ufeffhello',
      '\rhi',
      '\u2028hi',
      'x\u2029y',
      '{{recipient.name}}',
      '{{event_type.title}}',
      '{{event_type.public_path}}',
      '{{answer.company}}',
      'custom:scheme',
      'sms : +1234567890',
      'facetime : alice',
      'name . 123abc',
      'mailTO:booker',
      '/ /private',
      'email@example.test',
      '例子。测试',
      'ＥＶＩＬ．ｅｘａｍｐｌｅ',
      'www . example . org',
      'foo ( DOT ) example',
      'foo[.]example',
      'foo dot example',
      '127 . 0 . 0 . 1',
      '[2001:db8::1]',
      'evil%2Eexample',
      'evil%252eexample',
      'evil%GGexample',
      'evil&#46;example',
      'evil&period;example',
      'evil\\u002eexample',
      'evil=2Eexample',
      'evil.{{booking.start}}example',
      'ex [d{{booking.end}}ot] org',
      'ht{{booking.end}}tps : / / evil',
      'evi\u200bl.org',
      'evil\n.\norg',
      'evil．ｅｘａｍｐｌｅ',
      'evil․org',
    ]) {
      const input = email('Workshop', body)
      expect(() => validate(input), body).toThrow(
        expect.objectContaining({ code: 'invalid_workflow' }),
      )
      expect(renderWorkflowEmail(input).contentSource, body).toBe('built_in')
    }
    for (const subject of ['\nHello', 'Hi\r\nBcc: fake', '{{booking.start}}', '例子。测试']) {
      expect(() => validate(email(subject))).toThrow(
        expect.objectContaining({ code: 'invalid_workflow' }),
      )
      expect(renderWorkflowEmail(email(subject)).contentSource).toBe('built_in')
    }
  })
})
