import { InterfaceScope, useI18n } from '../i18n/runtime.tsx'
import { useMe } from '../session.tsx'
import { useTeamManagementAccess } from '../team-management.tsx'
import { PageContext } from './PageHeader.tsx'

/**
 * The team and the viewer's role under the title of a page that also serves personal spaces, where
 * it shows nothing. In the admin language, even on a report that is read in another one.
 */
export function TeamPageContext() {
  return useMe().organization.personal ? null : (
    <InterfaceScope surface="admin">
      <TeamAndRole />
    </InterfaceScope>
  )
}

function TeamAndRole() {
  const { t, locale } = useI18n()
  const { organization } = useMe()
  const access = useTeamManagementAccess()
  const labels: Record<string, string> = {
    owner: t('Owner'),
    admin: t('Admin'),
    member: t('Member'),
  }
  return (
    <div lang={locale}>
      <PageContext
        space={<bdi>{organization.name}</bdi>}
        role={
          access.status === 'ready'
            ? (access.roles?.map((role) => labels[role] ?? role).join(', ') ?? t('Not available'))
            : access.status === 'loading'
              ? t('Loading your team role…')
              : t('Could not load your team role.')
        }
      />
    </div>
  )
}
