import type { InterfaceLanguage } from '@hourmere/core/language'
import { mailTokens as tokens } from './design-tokens.ts'
import { emailText, escapeHtml } from './text.ts'

export const emailWrapStyle = 'overflow-wrap: anywhere; word-break: break-word;'
export const emailLinkColorStyle = `color: ${tokens.link};`
export const emailLinkStyle = `${emailLinkColorStyle} ${emailWrapStyle}`

// Fixed mail typography and subdued colours preserve the established client rendering.
export const emailMutedColorStyle = 'color: #555;'
export const emailSmallTextStyle = 'font-size: 13px;'
export const emailSmallPrintStyle = `${emailMutedColorStyle} ${emailSmallTextStyle} ${emailWrapStyle}`
export const emailFooterStyle = `margin-top: ${tokens.space5}; border-top: 1px solid #ddd; padding-top: ${tokens.space4}; ${emailMutedColorStyle} ${emailSmallTextStyle}`

const { surface, space4, space5, radiusSmall } = tokens
export const emailButtonBackground = tokens.accent
export const emailButtonBorderStyle = `border: 1px solid ${emailButtonBackground};`
export const emailButtonTextStyle = `color: ${tokens.accentText};`
const buttonPadding = `${tokens.space3} 18px`
export const emailButtonLinkPrefix = `display: block; padding: ${buttonPadding};`

const fontFamily =
  '-apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",Roboto,Helvetica,Arial,sans-serif'
const fontStyle = `font-family: ${escapeHtml(fontFamily)};`

/** The content is prepared HTML; titles and button values are escaped by their helpers. */
export function emailLayout(language: InterfaceLanguage, title: string, content: string): string {
  return `<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(title)}</title>
<style>body, table, td { font-family: ${fontFamily}; } :root { color-scheme: light; supported-color-schemes: light; }</style>
</head>
<body bgcolor="${surface}" style="margin: 0; padding: 0; background-color: ${surface}; color: #111; ${fontStyle} font-size: 16px; line-height: 1.5;">
<!--[if mso]><table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0" border="0" style="width: 600px; ${fontStyle}"><tr><td style="${fontStyle}"><![endif]-->
<table role="presentation" width="600" align="center" cellspacing="0" cellpadding="0" border="0" bgcolor="${surface}" style="width: 100%; max-width: 600px; margin: 0 auto; background-color: ${surface}; ${fontStyle}">
<tr><td style="padding: ${space5}; ${fontStyle} ${emailWrapStyle}">
<p style="margin: 0 0 ${space5}; ${emailLinkColorStyle} font-size: 20px; font-weight: 700;">Hourmere</p>
${content}
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</body>
</html>
`
}

/** Cell padding keeps button spacing and tap areas intact in Outlook. */
export function emailButton(
  label: string,
  url: string,
  secondary = false,
  language: InterfaceLanguage = 'en',
): string {
  const background = secondary ? surface : emailButtonBackground
  const colorStyle = secondary ? emailLinkColorStyle : emailButtonTextStyle
  return `<table role="presentation" cellspacing="0" cellpadding="0" border="0" style="max-width: 100%; ${fontStyle}"><tr><td style="padding: ${space4} 0; ${fontStyle}"><table role="presentation" cellspacing="0" cellpadding="0" border="0" style="max-width: 100%; ${fontStyle}"><tr><td bgcolor="${background}" style="padding: 0; mso-padding-alt: ${buttonPadding}; background-color: ${background}; ${emailButtonBorderStyle} border-radius: ${radiusSmall}; text-align: center; ${fontStyle}"><a href="${escapeHtml(url)}" style="${emailButtonLinkPrefix} line-height: 20px; min-height: 20px; ${colorStyle} text-decoration: none; ${emailWrapStyle}">${emailText(label, language)}</a></td></tr></table></td></tr></table>`
}
