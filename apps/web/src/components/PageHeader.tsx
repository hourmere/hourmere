import type { ReactNode, Ref } from 'react'
import { useI18n } from '../i18n/runtime.tsx'

/**
 * The one header of an admin page: the title with the page's actions at the end of its row, then
 * the space line and the introduction. Give at most one primary action, after any others. The
 * actions move below the title together where they do not fit beside it.
 */
export function PageHeader({
  title,
  headingRef,
  headingId,
  status,
  context,
  lede,
  children,
}: {
  title: ReactNode
  headingRef?: Ref<HTMLHeadingElement>
  headingId?: string
  /** The state of the page's record, beside its title. */
  status?: ReactNode
  /** Lines between the title and the introduction, such as `PageContext`. */
  context?: ReactNode
  lede?: ReactNode
  /** The page's actions. */
  children?: ReactNode
}) {
  return (
    <header className="page-intro">
      <div className="page-header">
        <h1 id={headingId} ref={headingRef} tabIndex={headingRef ? -1 : undefined}>
          {title}
        </h1>
        {status}
        {children && <div className="page-actions">{children}</div>}
      </div>
      {context}
      {lede && <p className="lede">{lede}</p>}
    </header>
  )
}

/**
 * The space and the viewer's role in one line, for phones: from 760px the sidebar's switcher shows
 * both. `keep` leaves the line in place there, for a role that is still loading or failed to.
 */
export function PageContext({
  space,
  role,
  keep = false,
}: {
  space: ReactNode
  role: ReactNode
  keep?: boolean
}) {
  const { t } = useI18n()
  return (
    <dl className={`page-context${keep ? ' page-context-keep' : ''}`}>
      <dt className="visually-hidden">{t('Team')}</dt>
      <dd className="user-content">{space}</dd>
      <dt className="visually-hidden">{t('Your role')}</dt>
      <dd className="user-content">{role}</dd>
    </dl>
  )
}
