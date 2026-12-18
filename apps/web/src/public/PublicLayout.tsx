import { type BrandTheme, brandPalette } from '@hourmere/core/brand-contrast'
import { localeRegistry } from '@hourmere/core/language'
import { publicAvatarImage } from '@hourmere/core/public-avatar'
import {
  type CSSProperties,
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react'
import { api, type Schemas } from '../api/client.ts'
import { LegalLinks } from '../components/LegalLinks.tsx'
import { Logo } from '../components/Logo.tsx'
import { usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { notifyEmbedReady, useBookingFrame, useEmbedded } from './embed-context.ts'
import { EmbedPaletteContext, type EmbedScheme } from './embed-theme.ts'
import { PublicLanguageSwitcher } from './PublicLanguageSwitcher.tsx'
import { VisitorTimePreferencesControl } from './VisitorTimePreferences.tsx'
import './public.css'

const HostedSignupUrl = createContext('https://hourmere.com')

let nameGraphemes: Intl.Segmenter | undefined

/** Prefer whole graphemes, or code points when the browser lacks Intl.Segmenter. */
export function hostInitials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean)
  const first = words[0]
  if (!first) return '?'
  if (!nameGraphemes && typeof Intl.Segmenter === 'function') {
    nameGraphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  }
  const initial = (word: string) =>
    nameGraphemes
      ? (nameGraphemes.segment(word)[Symbol.iterator]().next().value?.segment ?? '')
      : (Array.from(word)[0] ?? '')
  return (initial(first) + (words.length > 1 ? initial(words.at(-1) ?? '') : '')).toUpperCase()
}

/** The adjacent name labels the host; the avatar adds no repeated screen-reader content. */
export function HostAvatar({ name, image }: { name: string; image?: string | null }) {
  // Native subresource requests can carry the main site's ambient cookies.
  const src = useBookingFrame() ? undefined : publicAvatarImage(image)
  const [failedImage, setFailedImage] = useState<string>()
  return (
    <span className="host-avatar" aria-hidden="true">
      {src && failedImage !== src ? (
        <img src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailedImage(src)} />
      ) : (
        hostInitials(name)
      )}
    </span>
  )
}

/** A quiet, ordinary link: no booking details or management capability leave the page. */
export function CreateBookingLink() {
  const { t } = useI18n()
  const href = useContext(HostedSignupUrl)
  return (
    <p className="public-signup">
      <a href={href} target="_blank" rel="noopener noreferrer">
        {t('Create your own booking link')}
      </a>
    </p>
  )
}

/**
 * The frame of the public pages (booking pages and invitee links): no app navigation, the
 * page itself and a small footer. These pages load nothing of the signed-in app.
 */
type PublicBrand = Schemas['PublicEventType']['branding']

/** Only the same-origin organization-scoped logo endpoint is accepted. */
export function BrandLogo({ branding }: { branding: NonNullable<PublicBrand> }) {
  const bookingFrame = useBookingFrame()
  const src = branding.logoUrl
  const match = src?.match(/^\/api\/v1\/public\/branding\/([A-Za-z0-9_-]+)\/logo\/([a-f0-9]{64})$/)
  if (!src || !match?.[1] || !match[2]) return null
  if (bookingFrame)
    return <FrameLogo key={src} organizationId={match[1]} hash={match[2]} name={branding.name} />
  return <BrandLogoImage src={src} name={branding.name} />
}

// Use the form's anonymous client so a rejected binding stops the whole frame.
// A blocked or missing image alone must not interrupt the booking.
function FrameLogo({
  organizationId,
  hash,
  name,
}: {
  organizationId: string
  hash: string
  name: string
}) {
  const [image, setImage] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    api
      .GET('/api/v1/public/branding/{organizationId}/logo/{hash}', {
        params: { path: { organizationId, hash } },
        parseAs: 'arrayBuffer',
        signal: controller.signal,
      })
      .then(({ data, response }) => {
        if (
          controller.signal.aborted ||
          !data?.byteLength ||
          response.headers.get('content-type') !== 'image/png'
        )
          return
        const bytes = Array.from(new Uint8Array(data), (byte) => String.fromCharCode(byte)).join('')
        setImage(`data:image/png;base64,${btoa(bytes)}`)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [organizationId, hash])
  return image ? <BrandLogoImage src={image} name={name} /> : null
}

function BrandLogoImage({ src, name }: { src: string; name: string }) {
  const [failedImage, setFailedImage] = useState<string>()
  if (useBookingFrame() && failedImage === src) return null
  return (
    <div className="public-brand-logo">
      <img
        src={src}
        alt={name}
        width={192}
        height={64}
        referrerPolicy="no-referrer"
        style={failedImage === src ? { visibility: 'hidden' } : undefined}
        onError={() => setFailedImage(src)}
      />
    </div>
  )
}

function brandStyle(palette: Partial<Record<EmbedScheme, BrandTheme>>): CSSProperties {
  const style: Record<string, string> = {}
  for (const mode of ['light', 'dark'] as const) {
    const roles = palette[mode]
    if (!roles) continue
    for (const [role, value] of Object.entries(roles)) {
      const token = role.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      style[`--brand-${mode}-${token}`] = value
    }
  }
  return style as CSSProperties
}

function PublicFrame({
  children,
  wide = false,
  branding,
  embedded = false,
  preview = false,
  languageDisabled = false,
  timeDisplay = false,
  logo,
  footer,
}: {
  children: ReactNode
  wide?: boolean
  branding?: PublicBrand
  embedded?: boolean
  preview?: boolean
  languageDisabled?: boolean
  timeDisplay?: boolean
  logo?: ReactNode
  footer?: ReactNode
}) {
  const { locale } = useI18n()
  const brand = brandPalette(branding?.primaryColor)
  const theme = useContext(EmbedPaletteContext)
  // An explicit scheme uses its palette regardless of the frame's media preference.
  const palette = {
    light: theme?.accent[theme.scheme ?? 'light'] ?? brand?.[theme?.scheme ?? 'light'],
    dark: theme?.accent[theme.scheme ?? 'dark'] ?? brand?.[theme?.scheme ?? 'dark'],
  }
  const Content = preview ? 'div' : 'main'
  const language = !embedded && (
    <PublicLanguageSwitcher scoped={preview} disabled={languageDisabled} />
  )
  return (
    <div
      className={`public${embedded ? ' public-embedded' : ''}${palette.light || palette.dark ? ' public-branded' : ''}${preview ? ' public-preview' : ''}`}
      style={brandStyle(palette)}
      lang={preview ? locale : undefined}
      dir={preview ? localeRegistry[locale].direction : undefined}
    >
      {!embedded &&
        (preview ? (
          <div className="public-language">{language}</div>
        ) : (
          <header className={`public-language${timeDisplay ? ' public-display-options' : ''}`}>
            {timeDisplay && <VisitorTimePreferencesControl />}
            {language}
          </header>
        ))}
      <Content
        id={preview ? undefined : 'main'}
        className={`public-main user-content${wide ? ' public-main-wide' : ''}`}
      >
        {logo}
        {children}
      </Content>
      {footer}
    </div>
  )
}

/** Preview receives loaded images; it never mounts URL-backed public assets or discovery. */
export function PublicPreviewLayout({
  children,
  branding,
  logoSrc,
}: {
  children: ReactNode
  branding?: PublicBrand
  logoSrc?: string | undefined
}) {
  const safeSource = logoSrc && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(logoSrc)
  return (
    <PublicFrame
      preview
      wide
      branding={branding}
      logo={
        branding && logoSrc && safeSource && <BrandLogoImage src={logoSrc} name={branding.name} />
      }
    >
      {children}
    </PublicFrame>
  )
}

export function PublicLayout({
  children,
  wide = false,
  branding,
  hideAttribution,
  embedBookingPath,
  languageDisabled = false,
  timeDisplay = false,
}: {
  children: ReactNode
  wide?: boolean
  branding?: PublicBrand
  hideAttribution?: boolean
  embedBookingPath?: string | undefined
  languageDisabled?: boolean
  timeDisplay?: boolean
}) {
  const { t, locale } = useI18n()
  // Interpolate first so Han/Latin boundary spacing also applies around the logo.
  const [beforeBrand, afterBrand] = t('Powered by {0}', { '0': 'Hourmere' }).split('Hourmere')
  const [hostedSignupUrl, setHostedSignupUrl] = useState('https://hourmere.com')
  const [customDomainsEnabled, setCustomDomainsEnabled] = useState(false)
  const [policyUrls, setPolicyUrls] = useState<{
    privacyPolicyUrl?: string
    termsUrl?: string
  }>({})
  useEffect(() => {
    const controller = new AbortController()
    api.GET('/api/v1/instance', { signal: controller.signal }).then(
      ({ data }) => {
        if (!controller.signal.aborted && data) {
          if (data.hostedSignupUrl) setHostedSignupUrl(data.hostedSignupUrl)
          setCustomDomainsEnabled(data.customDomainsEnabled === true)
          setPolicyUrls({ privacyPolicyUrl: data.privacyPolicyUrl, termsUrl: data.termsUrl })
        }
      },
      () => {}, // Attribution remains usable when instance discovery is unavailable.
    )
    return () => controller.abort()
  }, [])

  const embedded = useEmbedded()
  useEffect(() => {
    if (embedded) document.documentElement.lang = locale
  }, [embedded, locale])
  return (
    <HostedSignupUrl value={hostedSignupUrl}>
      <PublicFrame
        wide={wide}
        branding={branding}
        embedded={embedded}
        languageDisabled={languageDisabled}
        timeDisplay={timeDisplay}
        logo={branding && <BrandLogo branding={branding} />}
        footer={
          <footer className="public-footer">
            {/* Resolve at click time. Never carry parent parameters or a cached alias. */}
            {embedded && customDomainsEnabled && embedBookingPath && (
              <a
                href={`/booking/open${embedBookingPath}?language=${locale}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t('Open full booking page')}
              </a>
            )}
            {hideAttribution !== true && (
              <a href={hostedSignupUrl} target="_blank" rel="noopener noreferrer">
                {beforeBrand}
                <Logo size={18} />
                {afterBrand}
              </a>
            )}
            <LegalLinks {...policyUrls} />
          </footer>
        }
      >
        {children}
      </PublicFrame>
    </HostedSignupUrl>
  )
}

/** A heading that takes focus when it appears, e.g. after a step of a flow changes. */
export function FocusHeading({
  children,
  level = 1,
  id,
  className,
  describedBy,
  dir,
  preserveFocus = false,
  scrollToStart = false,
}: {
  children: ReactNode
  level?: 1 | 2 | 3
  id?: string
  className?: string
  describedBy?: string
  dir?: 'auto' | undefined
  preserveFocus?: boolean
  scrollToStart?: boolean
}) {
  const ref = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (preserveFocus && document.activeElement !== document.body) return
    const heading = ref.current
    if (!heading) return
    if (scrollToStart) {
      heading.focus({ preventScroll: true })
      heading.scrollIntoView?.({ block: 'start' })
    } else heading.focus()
  }, [preserveFocus, scrollToStart])
  const Tag = level === 1 ? 'h1' : level === 2 ? 'h2' : 'h3'
  return (
    <Tag
      ref={ref}
      id={id}
      tabIndex={-1}
      className={className}
      aria-describedby={describedBy}
      dir={dir}
    >
      {children}
    </Tag>
  )
}

export function PublicStatus({ children }: { children: ReactNode }) {
  return (
    <div className="page-status" role="status">
      {children}
    </div>
  )
}

/** Unknown host or event type: say so plainly, without links into the signed-in app. */
export function PublicNotFound({ what = 'page' }: { what?: 'page' | 'event' }) {
  const { t } = useI18n()
  const embedded = useEmbedded()
  useEffect(() => {
    if (embedded) notifyEmbedReady(false)
  }, [embedded])

  usePageTitle('Page not found')
  return (
    <PublicLayout>
      <div className="card public-card">
        <h1>{what === 'event' ? t('This booking page doesn’t exist') : t('Page not found')}</h1>
        <p>
          {what === 'event'
            ? t('The link may be mistyped, or the host may have removed or renamed this event.')
            : t('There is nothing at this address. Check the link you were given.')}
        </p>
      </div>
    </PublicLayout>
  )
}
