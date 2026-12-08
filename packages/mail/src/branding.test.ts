import { brandColorContrast, brandPalette } from '@hourmere/core/brand-contrast'
import { describe, expect, it } from 'vitest'
import { brandEmail } from './branding.ts'
import { emailButton, emailLayout, emailLinkStyle } from './layout.ts'

const logo =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aO1sAAAAASUVORK5CYII='
const message = {
  to: 'invitee@example.com',
  subject: 'Meeting',
  text: 'Hourmere\nMeeting\n',
  html: emailLayout(
    'en',
    'Meeting',
    `${emailButton('Manage', 'https://example.com/booking')}${emailButton('Cancel', 'https://example.com/booking', true)}<a style="${emailLinkStyle}" href="https://example.com">Meeting</a>`,
  ),
  attachments: [
    {
      filename: 'invite.ics',
      contentType: 'text/calendar; method=REQUEST; charset=UTF-8',
      content: 'unchanged calendar',
    },
  ],
}

describe('transactional email branding', () => {
  it('keeps the light palette and Outlook button styles inline in default mail', () => {
    expect(message.html).toContain('<meta name="color-scheme" content="light">')
    expect(message.html).toContain('<meta name="supported-color-schemes" content="light">')
    expect(message.html).toContain(
      '<body bgcolor="#ffffff" style="margin: 0; padding: 0; background-color: #ffffff; color: #111;',
    )
    expect(message.html).toContain(
      'bgcolor="#1f4fd8" style="padding: 0; mso-padding-alt: 12px 18px; background-color: #1f4fd8; border: 1px solid #1f4fd8; border-radius: 6px;',
    )
    expect(message.html).toContain(
      'bgcolor="#ffffff" style="padding: 0; mso-padding-alt: 12px 18px; background-color: #ffffff; border: 1px solid #1f4fd8; border-radius: 6px;',
    )
    expect(message.html).not.toMatch(/var\(--|prefers-color-scheme/)
  })

  it.each(['#FFFFFF', '#000000', '#008855'])(
    'uses readable button and link colors for %s',
    (primaryColor) => {
      const brand = {
        name: 'Example & partners',
        primaryColor,
        logoDataUrl: `data:image/png;base64,${logo}`,
      }
      const result = brandEmail(message, brand)
      const palette = brandPalette(primaryColor)?.light
      expect(palette).toBeTruthy()
      expect(result.html).toContain(
        `bgcolor="${palette?.accent}" style="padding: 0; mso-padding-alt: 12px 18px; background-color: ${palette?.accent}; border: 1px solid ${palette?.focus}; border-radius: 6px;`,
      )
      expect(result.html).toContain(
        `bgcolor="#ffffff" style="padding: 0; mso-padding-alt: 12px 18px; background-color: #ffffff; border: 1px solid ${palette?.focus}; border-radius: 6px;`,
      )
      expect(result.html).toContain(
        `color: ${palette?.accentText}; text-decoration: none; overflow-wrap: anywhere; word-break: break-word;">Manage</a>`,
      )
      expect(result.html).toContain(
        `color: ${palette?.link}; text-decoration: none; overflow-wrap: anywhere; word-break: break-word;">Cancel</a>`,
      )
      expect(result.html).toContain(
        `<a style="color: ${palette?.link}; overflow-wrap: anywhere; word-break: break-word;" href="https://example.com">Meeting</a>`,
      )
      expect(
        brandColorContrast(palette?.accent as string, palette?.accentText as string),
      ).toBeGreaterThanOrEqual(4.5)
      expect(brandColorContrast(palette?.link as string, '#FFFFFF')).toBeGreaterThanOrEqual(4.5)
      expect(result.html).toContain(
        'src="cid:organization-logo@hourmere" alt="Example &amp; partners" width="1" height="1"',
      )
      expect(result.html).not.toMatch(/<img[^>]+https?:/)
      expect(result.html).toContain('Hourmere</p>')
      expect(result.text).toBe(message.text)
      expect(result.attachments?.[0]).toEqual(message.attachments[0])
      expect(result.attachments?.[1]).toMatchObject({
        content: logo,
        encoding: 'base64',
        cid: 'organization-logo@hourmere',
      })
    },
  )

  it('preserves default output for absent or invalid branding and rejects remote logo sources', () => {
    expect(brandEmail(message)).toBe(message)
    expect(
      brandEmail(message, {
        name: 'Example',
        primaryColor: 'red; content: url(https://invalid.test)',
        logoDataUrl: 'https://invalid.test/logo.png',
      }),
    ).toEqual(message)
  })

  it('refuses oversized CID attachments at the mail boundary', () => {
    const oversized = Buffer.concat([Buffer.from(logo, 'base64'), Buffer.alloc(64 * 1024)])
    const result = brandEmail(message, {
      name: 'Example',
      primaryColor: null,
      logoDataUrl: `data:image/png;base64,${oversized.toString('base64')}`,
    })
    expect(result.attachments).toEqual(message.attachments)
    expect(result.html).not.toContain('cid:')
  })

  it('does not interpret invitee text as template styles', () => {
    const malicious = {
      ...message,
      html: emailLayout(
        'en',
        'Meeting',
        '&lt;img src=&quot;https://invalid.test&quot;&gt; color: #1f4fd8;',
      ),
    }
    const result = brandEmail(malicious, {
      name: '<script>bad</script>',
      primaryColor: '#008855',
      logoDataUrl: `data:image/png;base64,${logo}`,
    })
    expect(result.html).toContain(
      '&lt;img src=&quot;https://invalid.test&quot;&gt; color: #1f4fd8;',
    )
    expect(result.html).toContain('alt="&lt;script&gt;bad&lt;/script&gt;"')
  })
})
