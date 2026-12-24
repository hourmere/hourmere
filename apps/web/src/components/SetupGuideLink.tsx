import { useI18n } from '../i18n/runtime.tsx'

/**
 * How to enable a provider, for whoever runs this server. The client does not know who that
 * is, so the link stays small and says whom it is for.
 */
export function SetupGuideLink({
  page,
}: {
  page:
    | 'google-calendar#configure-the-provider'
    | 'microsoft-calendar#register-the-application'
    | 'zoom-connections#configure-an-optional-confidential-client'
    | 'mcp#oauth-21-connectors'
}) {
  const { t, locale } = useI18n()
  return (
    <>
      {locale === 'zh-CN' ? '' : ' '}
      <a href={`https://hourmere.com/docs/${page}`} target="_blank" rel="noopener noreferrer">
        {t('Running your own server? See how to turn this on.')}
        <span className="visually-hidden"> {t('(opens in a new tab)')}</span>
      </a>
    </>
  )
}
