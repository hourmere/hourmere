import { useCallback, useState } from 'react'
import { Link, useMatch, useNavigate, useOutletContext } from 'react-router'
import { listOrganizations, setActiveOrganization } from '../../api/auth.ts'
import { api, unwrap } from '../../api/client.ts'
import type { AppShellContext } from '../../components/AppShell.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { PATHS } from '../../paths.ts'
import { useMe, useSession } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { BookingExport } from '../bookings/BookingExport.tsx'
import { AppNotFoundPage } from '../NotFound.tsx'
import { useReceipt } from './receipt.ts'
import {
  AccountProof,
  type Complete,
  Deadlines,
  RecoveryEffects,
  TeamProof,
  useAction,
} from './Shared.tsx'

export function DeletionPreviewPage() {
  const team = !!useMatch(PATHS.deleteTeam)
  const { accountDeletionEnabled } = useOutletContext<AppShellContext>()
  const me = useMe()
  const access = useTeamManagementAccess()
  const [version, setVersion] = useState(0)
  if (accountDeletionEnabled === undefined || (team && access.status === 'loading'))
    return <PageSkeleton />
  if (
    !accountDeletionEnabled ||
    me.principal.kind !== 'session' ||
    (team && (me.organization.personal || access.status !== 'ready' || access.role !== 'owner'))
  )
    return <AppNotFoundPage />
  return <Preview key={version} team={team} refresh={() => setVersion((v) => v + 1)} />
}

function Preview({ team, refresh }: { team: boolean; refresh: () => void }) {
  const me = useMe()
  const { reload, beginContextSwitch } = useSession()
  const navigate = useNavigate()
  const handoff = useReceipt()
  const action = useAction()
  const { t, ui } = useI18n()
  const title = team ? 'Delete team' : 'Delete account'
  usePageTitle(title)
  const organizationId = me.organization.id
  const load = useCallback(
    async (signal: AbortSignal) => {
      if (team)
        return unwrap(
          api.GET('/api/v1/team/deletion', {
            params: { query: { organizationId } },
            signal,
            cache: 'no-store',
          }),
        )
      return unwrap(api.GET('/api/v1/account/deletion', { signal, cache: 'no-store' }))
    },
    [team, organizationId],
  )
  const [result] = useLoad(load)
  const switchSpace = (id: string | null) =>
    action.run(async () => {
      const release = beginContextSwitch()
      try {
        await setActiveOrganization({ organizationId: id }, undefined, organizationId)
        // The session gate remounts this preview and verifies the new membership.
        if (action.mounted.current) reload()
      } finally {
        release()
      }
    })
  const finish: Complete = (value) => {
    handoff.current = { userId: team ? me.user.id : null, value }
    // Both writes invalidate the displayed context. Do not leave stale settings behind.
    void navigate(team ? PATHS.teamDeletion : PATHS.accountDeletion, { replace: true })
    // Revoking the account here would let RequireSession redirect before navigation commits.
    if (team) reload()
  }
  if (result.status === 'loading') return <PageSkeleton />
  if (result.status === 'error')
    return (
      <>
        <p className="alert alert-error" role="alert">
          {ui(result.message)}
        </p>
        <button type="button" className="button" disabled={action.busy} onClick={refresh}>
          {t('Try again')}
        </button>
      </>
    )
  const preview = result.data
  return (
    <div className="deletion stack">
      <PageHeader
        title={t(title)}
        lede={<bdi data-private>{team ? me.organization.name : me.user.email}</bdi>}
      />
      <section className="panel stack">
        <strong>
          {t(
            'Access stops immediately. After the cancellation deadline, deletion is irreversible.',
          )}
        </strong>
        <p>
          {t(
            team
              ? 'Members will lose access to this team. Public pages will close. Team invitations, keys and authorizations will be revoked. Future team meetings will be cancelled. Personal spaces and other teams are unaffected.'
              : 'Your personal space will be deleted. You will lose team access. Sessions, keys, invitations and authorizations will be revoked. Future meetings that still require you will be cancelled.',
          )}
        </p>
        {'slug' in preview && (
          <dl className="details">
            <dt>{t('Affected members')}</dt>
            <dd>{preview.members}</dd>
            <dt>{t('Affected bookings')}</dt>
            <dd>{preview.bookings}</dd>
            <dt>{t('Affected integrations')}</dt>
            <dd>{preview.integrations}</dd>
          </dl>
        )}
        <p>
          {t(
            'Only local copies of imported meetings are removed. Manage them at the source. Delivered messages and external copies may remain.',
          )}
        </p>
        <RecoveryEffects />
        <p className="hint">{t('Estimated deadlines. Your receipt will show the exact times.')}</p>
        <Deadlines team={team} dates={preview.estimated} />
      </section>
      {team || me.organization.personal ? (
        <BookingExport expectedOrganizationId={organizationId} filters={{}} timeZone="UTC" />
      ) : (
        <div>
          <button
            type="button"
            className="button"
            disabled={action.busy}
            onClick={() => void switchSpace(null)}
          >
            {t('Switch to your personal space to export your own bookings.')}
          </button>
        </div>
      )}
      <section className="panel stack">
        {action.feedback}
        {'slug' in preview ? (
          <>
            <p>
              {t('Team public address')} <code dir="ltr">{preview.slug}</code>
            </p>
            <TeamProof action={action} target={preview} onComplete={finish} />
          </>
        ) : preview.blockedTeams.length > 0 ? (
          <Blockers
            busy={action.busy}
            switchSpace={switchSpace}
            ids={preview.blockedTeams}
            transfer={preview.transferEnabled}
          />
        ) : (
          <AccountProof action={action} revision={preview.revision} onComplete={finish} />
        )}
      </section>
      <div className="form-actions">
        <Link to={PATHS.settings}>{t('Settings')}</Link>
        <button type="button" className="button" disabled={action.busy} onClick={refresh}>
          {t('Review again')}
        </button>
      </div>
    </div>
  )
}

function Blockers({
  ids,
  transfer,
  busy,
  switchSpace,
}: {
  ids: string[]
  transfer: boolean
  busy: boolean
  switchSpace: (id: string) => Promise<void>
}) {
  const { t } = useI18n()
  const me = useMe()
  const access = useTeamManagementAccess()
  const [teams] = useLoad(listOrganizations)
  return (
    <>
      <h2>{t('Resolve team ownership first')}</h2>
      <p>
        {t(
          'Each team needs another active owner and, if SSO is enforced, an accepted recovery owner. Switch to each team to resolve this or request team deletion first.',
        )}
      </p>
      {transfer && <p>{t('A transfer only counts once the recipient accepts.')}</p>}
      <ul>
        {ids.map((id) => {
          const current = id === me.organization.id
          const team = current
            ? me.organization
            : teams.status === 'ready'
              ? teams.data.find((team) => team.id === id)
              : null
          return (
            <li key={id}>
              <bdi>{team ? `${team.name} (/${team.slug})` : id}</bdi>
              {!current && team && (
                <div>
                  <button
                    type="button"
                    className="button button-small"
                    disabled={busy}
                    onClick={() => void switchSpace(id)}
                  >
                    {t('Open team')} <bdi>{team.name}</bdi>
                  </button>
                </div>
              )}
              {current && access.status === 'ready' && access.role === 'owner' && (
                <div className="form-actions">
                  {transfer && (
                    <Link to={`${PATHS.teamMembers}#team-members`}>{t('Transfer ownership')}</Link>
                  )}
                  <Link to={PATHS.deleteTeam}>{t('Delete team')}</Link>
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </>
  )
}
