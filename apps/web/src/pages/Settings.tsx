import { explicitLanguage, interfaceLanguage, registeredLocales } from '@hourmere/core/language'
import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useMatch, useNavigate, useOutletContext } from 'react-router'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { getActiveOrganizationMember, type OrganizationMember } from '../api/auth.ts'
import { api, unwrap } from '../api/client.ts'
import { errorMessage, RequestError } from '../api/errors.ts'
import { loadProfile, type Profile, updateDisplayName } from '../api/resources.ts'
import type { AppShellContext } from '../components/AppShell.tsx'
import { BreakableText } from '../components/BreakableText.tsx'
import { ErrorSummary, Field, type FieldErrors } from '../components/forms.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { TimeZonePicker } from '../components/TimeZonePicker.tsx'
import { browserTimeZone, isKnownTimeZone } from '../format.ts'
import { type Loaded, useLoad, useMounted, usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { type MessageKey, msg, type UiText } from '../i18n/translate.ts'
import { ACCOUNT, PROFILE } from '../limits.ts'
import { PATHS } from '../paths.ts'
import { type Me, useMe, useSession } from '../session.tsx'
import { enterpriseAnchors, settingsAnchor } from '../settings-links.ts'
import type { ClockPreference, TimePreferences, WeekStartPreference } from '../time-preferences.ts'
import { useUnsavedChanges } from '../unsaved-changes.tsx'
import { BookingDomainSettings } from './BookingDomainSettings.tsx'
import { BrandSettings } from './BrandSettings.tsx'
import { CustomRoleRenewal, useCustomRolePermissions } from './custom-roles/CustomRoleRenewal.tsx'
import { CustomRolesSettings, useCustomRolesSettings } from './custom-roles/CustomRolesSettings.tsx'
import { EmbedOriginSettings } from './EmbedOriginSettings.tsx'
import { ProvisioningTokens } from './ProvisioningTokens.tsx'
import { ScimDirectoryClaims } from './ScimDirectoryClaims.tsx'
import { ScimTeamMappings } from './ScimTeamMappings.tsx'
import { SlackIntegrations } from './SlackIntegrations.tsx'
import { oidcAttemptId } from './sso/member-protocol.ts'
import {
  hasRecoveryNomination,
  parseRecoveryNomination,
  type RecoveryNomination,
} from './sso/recovery-nomination.ts'
import { SsoMemberSettings } from './sso/SsoMemberSettings.tsx'
import { SsoRecoveryAcceptance } from './sso/SsoRecoveryEnrollment.tsx'
import { ssoStepUpProviders } from './sso/setup.ts'
import { TeamDetailsSettings } from './TeamDetailsSettings.tsx'
import { TeamMembers } from './TeamMembers.tsx'
import { WebhookIntegration } from './webhooks/WebhookIntegration.tsx'

type Destination = 'personal' | 'team' | 'members'

export function SettingsPage() {
  const members = useMatch(PATHS.teamMembers)
  const team = useMatch(PATHS.teamSettings)
  const page = members ? 'members' : team ? 'team' : 'personal'
  return <SettingsDestination key={page} page={page} />
}

const skipProfile = async () => null

function SettingsDestination({ page }: { page: Destination }) {
  const { t, ui } = useI18n()
  const title =
    page === 'members' ? 'Team members' : page === 'team' ? 'Team settings' : 'Personal settings'
  usePageTitle(title)
  const me = useMe()
  const shell = useOutletContext<AppShellContext | null>()
  const { refresh, confirmReload } = useSession()
  const location = useLocation()
  const navigate = useNavigate()
  const heading = useRef<HTMLHeadingElement>(null)
  const organizationId = me.organization.id
  const userId = me.user.id
  const personal = me.organization.personal
  const recoveryEnabled =
    me.principal.kind === 'session' &&
    (shell?.ssoOidcEnabled === true || shell?.ssoSamlEnabled === true || shell?.ssoStored === true)
  // RequireSession resets this state when the account or active space changes.
  const [linkCallback, setLinkCallback] = useState<string | null | undefined>()
  const [nomination, setNomination] = useState<RecoveryNomination | null | undefined>()
  const fragment = new URLSearchParams(location.hash.slice(1))
  const isLinkCallback = fragment.has('sso-link')
  const callbackAttemptId =
    isLinkCallback && fragment.size === 1 ? oidcAttemptId(fragment.get('sso-link')) : null
  const hasNomination = recoveryEnabled && !isLinkCallback && hasRecoveryNomination(location.hash)
  const incomingNomination = hasNomination ? parseRecoveryNomination(location.hash) : null
  // Leave a valid link in place until the recipient enters the nominated space.
  const clearNomination =
    hasNomination && (!incomingNomination || incomingNomination.organizationId === organizationId)
  const activeNomination = hasNomination ? incomingNomination : nomination
  const dismissLinkCallback = useCallback(() => setLinkCallback(undefined), [])
  // Keep the creation response through a failed read in this view. Consume history state
  // afterwards so reloading cannot replay an old membership as current confirmation.
  const [createdMember] = useState(() => {
    const member = (location.state as { createdMember?: OrganizationMember } | null)?.createdMember
    return member &&
      member.organizationId === me.organization.id &&
      member.userId === me.user.id &&
      typeof member.role === 'string' &&
      member.role.trim()
      ? member
      : null
  })
  useEffect(() => {
    const hasCreatedMember =
      location.state &&
      typeof location.state === 'object' &&
      Object.hasOwn(location.state, 'createdMember')
    if (!isLinkCallback && !hasCreatedMember && !clearNomination) return
    // Keep the opaque completion handle in memory, never in history state.
    if (isLinkCallback) setLinkCallback(callbackAttemptId)
    if (clearNomination) setNomination(parseRecoveryNomination(location.hash))
    const state = hasCreatedMember ? { ...location.state } : location.state
    if (hasCreatedMember) delete state.createdMember
    navigate(
      {
        pathname: location.pathname,
        search: location.search,
        hash: isLinkCallback || clearNomination ? '' : location.hash,
      },
      { replace: true, state: hasCreatedMember && !Object.keys(state).length ? null : state },
    )
  }, [callbackAttemptId, clearNomination, isLinkCallback, location, navigate])
  const [profile, reload] = useLoad(page === 'members' ? skipProfile : loadProfile)
  const loadRole = useCallback(
    async (signal: AbortSignal) => {
      if (personal) return null
      const member = await getActiveOrganizationMember(signal).catch((cause) => {
        if (
          cause instanceof RequestError &&
          cause.status === 403 &&
          cause.code === 'SSO_REQUIRED'
        ) {
          return { requiresSso: true as const, message: errorMessage(cause) }
        }
        throw cause
      })
      if ('requiresSso' in member) return member
      if (member.organizationId !== organizationId || member.userId !== userId || !member.role) {
        throw new Error('Membership does not match the displayed account and organization')
      }
      return member.role
    },
    [organizationId, userId, personal],
  )
  const [membership, reloadRole] = useLoad(loadRole)
  const refreshTransferRoles = useCallback(() => {
    reloadRole()
    void refresh({ fresh: true })
  }, [reloadRole, refresh])
  const role: Loaded<string | null> =
    membership.status === 'ready'
      ? typeof membership.data === 'object' && membership.data !== null
        ? { status: 'error', message: membership.data.message }
        : { status: 'ready', data: membership.data }
      : membership
  const roles =
    role.status === 'ready' ? (role.data?.split(',').map((value) => value.trim()) ?? []) : []
  const knownRoles = roles.every((value) => ['owner', 'admin', 'member'].includes(value))
  const currentOwner = knownRoles && roles.includes('owner')
  const teamBrowser = page !== 'personal' && me.principal.kind === 'session'
  const customRolesAvailable = teamBrowser && shell?.customRolesAvailable === true
  const customRoleRenewalAvailable =
    customRolesAvailable || (teamBrowser && shell?.customRoleRenewalAvailable === true)
  const showCustomRoles = page === 'members' && customRolesAvailable && roles.includes('owner')
  const customRoles = useCustomRolesSettings(organizationId, showCustomRoles)
  const customPermissions = useCustomRolePermissions(organizationId, customRoleRenewalAvailable)
  const customRoleProof = {
    organizationId,
    stepUpProviders: ssoStepUpProviders(me.sso, shell),
    reloadContext: confirmReload,
  }
  const assignedRoles =
    showCustomRoles && customRoles.view.status === 'ready' && customRoles.view.data?.mode.enabled
      ? customRoles.view.data.roles
      : null
  const brandingPermissions =
    customRoleRenewalAvailable && customPermissions.status.status === 'ready'
      ? customPermissions.status.data?.decisions
      : undefined
  const canBrand = (operation: string) =>
    brandingPermissions?.some((decision) => decision.operation === operation && decision.allowed) ??
    false
  const canEditTeamDetails = currentOwner || (knownRoles && roles.includes('admin'))
  const domainGrant = me.organization.entitlements?.features?.['domain.custom']
  const canStartRecovery = recoveryEnabled && (currentOwner || Boolean(me.ssoRecoveryTeams?.length))
  const blockedBySso =
    membership.status === 'ready' && typeof membership.data === 'object' && membership.data !== null
  const acceptanceAccess =
    activeNomination && (personal || activeNomination.organizationId !== organizationId)
      ? 'other-team'
      : currentOwner || blockedBySso
        ? 'ready'
        : role.status === 'ready'
          ? 'denied'
          : role.status

  function dismissNomination() {
    setNomination(undefined)
    if (hasNomination)
      navigate(
        { pathname: location.pathname, search: location.search },
        { replace: true, state: location.state },
      )
    heading.current?.focus()
  }

  const [tokens, setTokens] = useState<boolean>()
  const [mappings, setMappings] = useState<boolean>()
  const showMemberSignIn =
    teamBrowser &&
    (shell?.ssoOidcEnabled === true ||
      shell?.ssoSamlEnabled === true ||
      (shell?.ssoStored === true && Boolean(me.sso?.links.length)))
  const canInspectScim = teamBrowser && (roles.includes('owner') || roles.includes('admin'))
  const configured = Boolean(
    me.sso?.requireSso ||
      me.sso?.providers.length ||
      me.sso?.links.length ||
      me.sso?.scimClaimManagement ||
      me.sso?.scimClaimProviderId ||
      (shell?.ssoStored && me.sso) ||
      me.ssoRecoveryTeams?.some((team) => team.id === organizationId) ||
      (canInspectScim && (tokens || (shell?.scimResourcesEnabled && mappings))),
  )
  const known =
    shell?.enterpriseDiscoveryReady &&
    canInspectScim &&
    tokens === false &&
    (!shell?.scimResourcesEnabled || mappings === false) &&
    (me.sso !== undefined || (shell?.ssoOidcEnabled === false && shell?.ssoSamlEnabled === false))
  const showEnterprise =
    showMemberSignIn ||
    canInspectScim ||
    shell?.showSsoSettings ||
    canStartRecovery ||
    (recoveryEnabled && activeNomination !== undefined)
  const linkedEnterprise =
    enterpriseAnchors.has(location.hash) ||
    isLinkCallback ||
    linkCallback !== undefined ||
    activeNomination !== undefined
  const details = useRef<HTMLDetailsElement>(null)
  // Let the user close an automatically opened section and keep unfinished work mounted.
  useLayoutEffect(() => {
    if (showEnterprise && details.current && (configured || linkedEnterprise))
      details.current.open = true
  }, [configured, linkedEnterprise, showEnterprise])

  // Some destinations mount only after a separate permission or capability check.
  // Wait once for the requested section, without interrupting a later user action.
  useEffect(() => {
    const { hash } = location
    if (hash === '#team-members' || !settingsAnchor(hash)) return
    const observer = new MutationObserver(focusSection)
    function focusSection() {
      const target = document.getElementById(hash.slice(1))
      if (!target) return false
      observer.disconnect()
      if (enterpriseAnchors.has(hash) && details.current) details.current.open = true
      const focus = target.querySelector<HTMLElement>('summary, h2') ?? target
      focus.tabIndex = focus.tagName === 'SUMMARY' ? 0 : -1
      focus.focus()
      target.scrollIntoView?.({ block: 'start' })
      return true
    }
    const stop = () => observer.disconnect()
    const timer = setTimeout(() => {
      if (document.activeElement?.closest('.space-switcher') || focusSection()) return
      const main = document.querySelector('main')
      if (main) observer.observe(main, { childList: true, subtree: true })
      document.addEventListener('focusin', stop, { once: true })
      document.addEventListener('pointerdown', stop, { once: true })
    }, 0)
    return () => {
      clearTimeout(timer)
      stop()
      document.removeEventListener('focusin', stop)
      document.removeEventListener('pointerdown', stop)
    }
  }, [location])

  if (page === 'members')
    return (
      <>
        {/* Only a creation confirmed in this visit hands over a member; see CreateTeam.tsx. */}
        {createdMember && (
          <p className="alert alert-info" role="status">
            {t('Team created. Next, invite your members.')}
          </p>
        )}
        <TeamMembers
          roleSummary={
            <dl className="details">
              <TeamRole role={role} reload={reloadRole} createdMember={createdMember} />
            </dl>
          }
          key={`team-members-${organizationId}`}
          organizationId={organizationId}
          role={role.status === 'ready' ? role.data : null}
          currentUserId={userId}
          onLeft={() => void refresh({ fresh: true })}
          onReload={confirmReload}
          canNominateRecoveryOwner={recoveryEnabled && currentOwner && shell?.ssoStored !== true}
          customRoleAssignments={
            assignedRoles && {
              roles: assignedRoles,
              context: customRoleProof,
              reload: customRoles.reload,
            }
          }
          ownershipTransferEnabled={
            me.principal.kind === 'session' && shell?.teamOwnershipTransferEnabled === true
          }
          stepUpProviders={ssoStepUpProviders(me.sso, shell)}
          onTransferRolesChanged={refreshTransferRoles}
        />
        {customRoleRenewalAvailable && (
          <CustomRoleRenewal
            key={`custom-role-renewal-${organizationId}`}
            context={customRoleProof}
            view={customPermissions}
            onRenewed={() => {
              customRoles.reload()
              void refresh({ fresh: true })
            }}
          />
        )}
        {showCustomRoles && (
          <CustomRolesSettings
            key={`custom-roles-${organizationId}`}
            settings={customRoles}
            context={customRoleProof}
          />
        )}
      </>
    )

  const enterprise = (
    <>
      {recoveryEnabled && activeNomination !== undefined && (
        <SsoRecoveryAcceptance
          key={
            activeNomination
              ? `${activeNomination.enrollmentId}:${activeNomination.expectedRevision}:${acceptanceAccess}`
              : 'invalid'
          }
          nomination={activeNomination}
          access={acceptanceAccess}
          onDismiss={dismissNomination}
          onReload={reloadRole}
        />
      )}
      {!personal && me.principal.kind === 'session' && (
        <ProvisioningTokens
          onConfiguration={setTokens}
          organizationId={organizationId}
          timeZone={profile.status === 'ready' ? profile.data?.timeZone : undefined}
          role={role.status === 'ready' ? role.data : null}
        />
      )}
      {!personal && me.principal.kind === 'session' && shell?.scimResourcesEnabled === true && (
        <ScimTeamMappings
          onConfiguration={setMappings}
          key={`${organizationId}:${location.key}`}
          organizationId={organizationId}
          role={role.status === 'ready' ? role.data : null}
          stepUpProviders={ssoStepUpProviders(me.sso, shell)}
        />
      )}
      {teamBrowser && canEditTeamDetails && me.sso?.scimClaimManagement === true && (
        <ScimDirectoryClaims
          key={`${organizationId}:${currentOwner}`}
          organizationId={organizationId}
          canWrite={currentOwner}
          providers={me.sso.providers}
          stepUpProviders={ssoStepUpProviders(me.sso, shell)}
          timeZone={profile.status === 'ready' ? profile.data?.timeZone : undefined}
        />
      )}
      {showMemberSignIn && (
        <SsoMemberSettings
          key={String(shell?.ssoSamlEnabled === true)}
          samlEnabled={shell?.ssoSamlEnabled === true}
          callbackAttemptId={isLinkCallback ? undefined : linkCallback}
          onDismissCallback={dismissLinkCallback}
        />
      )}
      {(shell?.showSsoSettings || canStartRecovery) && (
        <section className="panel" aria-labelledby="sso-settings-heading">
          <h2 id="sso-settings-heading">{t('Single sign-on')}</h2>
          <div className="form-actions">
            {shell?.showSsoSettings && (
              <Link className="button" to={PATHS.sso}>
                {t('Identity providers')}
              </Link>
            )}
            {shell?.showSsoSettings && (
              <Link className="button" to={PATHS.ssoDomainSettings}>
                {t('SSO domains')}
              </Link>
            )}
            {canStartRecovery && (
              <Link className="button" to={PATHS.ssoRecovery}>
                {t('SSO recovery')}
              </Link>
            )}
          </div>
        </section>
      )}
    </>
  )
  return (
    <>
      <PageHeader
        headingRef={heading}
        title={t(title)}
        lede={page === 'personal' ? t('Manage your profile and booking defaults.') : undefined}
      />
      <div className="form-layout">
        {page === 'personal' ? (
          <>
            <section className="panel" aria-labelledby="profile-heading">
              <h2 id="profile-heading">{t('Profile')}</h2>
              {profile.status === 'loading' && <PageSkeleton label="Loading your profile…" />}
              {profile.status === 'error' && (
                <div className="alert alert-error" role="alert">
                  <p>
                    {t('Could not load your profile.')} {ui(profile.message)}
                  </p>
                  <button type="button" className="button button-small" onClick={reload}>
                    {t('Try again')}
                  </button>
                </div>
              )}
              {profile.status === 'ready' && <ProfileForm profile={profile.data} me={me} />}
            </section>

            <section className="panel" aria-labelledby="account-heading">
              <h2 id="account-heading">{t('Account')}</h2>
              <DisplayNameForm name={me.user.name} />
              <dl className="details">
                <dt>{t('Email')}</dt>
                <dd className="user-content" dir="ltr" data-l10n-value="identifier">
                  <BreakableText>{me.user.email}</BreakableText>
                </dd>
                <dt>{t('Organization')}</dt>
                <dd className="user-content">
                  <bdi>
                    <BreakableText>{me.organization.name}</BreakableText>
                  </bdi>
                  {me.organization.personal && <span className="muted">{t(' (personal)')}</span>}
                </dd>
                {!personal && (
                  <TeamRole role={role} reload={reloadRole} createdMember={createdMember} />
                )}
              </dl>
              <p>
                <Link className="button" to={PATHS.newTeam}>
                  {t('Create team')}
                </Link>
              </p>
            </section>
            {shell?.accountDeletionEnabled && me.principal.kind === 'session' && (
              <section className="panel stack" aria-labelledby="deletion-heading">
                <h2 id="deletion-heading">{t('Deletion and recovery')}</h2>
                <div className="form-actions">
                  <Link className="button button-wrap button-quiet-danger" to={PATHS.deleteAccount}>
                    {t('Delete account')}
                  </Link>
                  {!personal && currentOwner && (
                    <Link className="button button-wrap button-quiet-danger" to={PATHS.deleteTeam}>
                      {t('Delete team')}
                    </Link>
                  )}
                </div>
                <div className="form-actions">
                  <Link to={PATHS.accountDeletion}>{t('Account deletion status')}</Link>
                  <Link to={PATHS.teamDeletion}>{t('Team deletion status')}</Link>
                </div>
              </section>
            )}
          </>
        ) : (
          <dl className="details">
            <dt>{t('Organization')}</dt>
            <dd className="user-content">
              <bdi>
                <BreakableText>{me.organization.name}</BreakableText>
              </bdi>
            </dd>
            <TeamRole role={role} reload={reloadRole} createdMember={createdMember} />
          </dl>
        )}
        {(personal || page === 'team') && (
          <>
            {!personal && me.principal.kind === 'session' && canEditTeamDetails && (
              <TeamDetailsSettings
                key={`team-details-${organizationId}`}
                organization={me.organization}
              />
            )}
            <BrandSettings
              key={organizationId}
              organizationId={organizationId}
              {...(brandingPermissions?.some(({ operation }) => operation === 'branding.read') && {
                permissionView: {
                  read: canBrand('branding.read'),
                  update: canBrand('branding.update'),
                  upload: canBrand('branding.upload_logo'),
                },
              })}
              canManage={
                personal
                  ? me.personalOrganizationId === organizationId
                  : role.status === 'ready'
                    ? !!role.data
                        ?.split(',')
                        .some((value) => ['owner', 'admin'].includes(value.trim()))
                    : null
              }
            />
            {me.principal.kind === 'session' &&
              (personal ? me.personalOrganizationId === organizationId : canEditTeamDetails) && (
                <>
                  {shell?.customDomainsEnabled && (
                    <BookingDomainSettings
                      key={`${userId}:${organizationId}:${domainGrant}`}
                      organizationId={organizationId}
                      grant={domainGrant}
                    />
                  )}
                  <EmbedOriginSettings
                    key={`embeds-${organizationId}`}
                    organizationId={organizationId}
                  />
                </>
              )}
            <section className="panel slack-integrations" aria-labelledby="integrations-heading">
              <h2 id="integrations-heading">{t('Integrations')}</h2>
              <div className="stack">
                <SlackIntegrations key={organizationId} organizationId={organizationId} />
                <WebhookIntegration key={`${userId}:${organizationId}:${location.key}`} />
              </div>
            </section>
          </>
        )}
        {personal
          ? enterprise
          : page === 'team' &&
            showEnterprise && (
              <details ref={details} id="enterprise-settings" className="panel enterprise-settings">
                <summary>
                  {t('Enterprise sign-in and provisioning')}
                  <span className="hint">
                    {t(
                      configured ? 'Configured' : known ? 'Not configured' : 'Review configuration',
                    )}
                  </span>
                </summary>
                <div className="stack">{enterprise}</div>
              </details>
            )}
      </div>
    </>
  )
}

function TeamRole({
  role,
  reload,
  createdMember,
}: {
  role: Loaded<string | null>
  reload: () => void
  createdMember: OrganizationMember | null
}) {
  const { t } = useI18n()
  const displayedRole = role.status === 'ready' ? role.data : createdMember?.role
  const labels: Record<string, string> = {
    owner: t('Owner'),
    admin: t('Admin'),
    member: t('Member'),
  }

  return (
    <>
      <dt>{t('Your role')}</dt>
      <dd className="user-content">
        {displayedRole && (
          <BreakableText>
            {displayedRole
              .split(',')
              .map((value) => {
                const name = value.trim()
                return Object.hasOwn(labels, name) ? labels[name] : name
              })
              .join(', ')}
          </BreakableText>
        )}
        {displayedRole && role.status !== 'ready' && (
          <p className="hint">{t('Last confirmed role')}</p>
        )}
        {role.status === 'loading' && <span role="status">{t('Loading your team role…')}</span>}
        {role.status === 'error' && (
          <div>
            <p role="alert">{t('Could not load your team role.')}</p>
            <button type="button" className="button button-small" onClick={reload}>
              {t('Try again')}
            </button>
          </div>
        )}
      </dd>
    </>
  )
}

function DisplayNameForm({ name }: { name: string }) {
  const { t, ui } = useI18n()

  const { refresh } = useSession()
  const [baseline, setBaseline] = useState(name)
  const [draft, setDraft] = useState(name)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [message, setMessage] = useState<UiText | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<UiText>('')
  const statusRef = useRef<HTMLParagraphElement>(null)
  const mounted = useMounted()
  const dirty = draft !== baseline
  useUnsavedChanges(dirty)

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setAttempt((n) => n + 1)
    setMessage(null)
    setStatus('')
    const next = draft.trim()
    const invalid =
      !next ||
      next.length > ACCOUNT.nameMaxLength ||
      !next.isWellFormed() ||
      /[\p{Cc}\p{Zl}\p{Zp}]/u.test(next)
    const nameError = msg('Enter a name on one line, up to {0} characters.', {
      '0': ACCOUNT.nameMaxLength,
    })
    setErrors(invalid ? { displayName: nameError } : {})
    if (invalid) return
    setSaving(true)
    setStatus('Saving…')
    statusRef.current?.focus()
    try {
      await updateDisplayName(next)
      // Refreshes session data without unmounting another unsaved settings form.
      await refresh()
      if (!mounted.current) return
      setBaseline(next)
      setDraft(next)
      setStatus('Display name saved.')
      statusRef.current?.focus()
    } catch (err) {
      if (!mounted.current) return
      setStatus('')
      if (err instanceof RequestError && err.code === 'invalid_display_name') {
        setErrors({ displayName: nameError })
      } else {
        const reason =
          err instanceof RequestError && err.code === 'scim_managed_resource'
            ? msg('Change your display name in your identity provider for this team.')
            : errorMessage(err)
        setMessage(msg('Could not save your display name. {0}', { '0': reason }))
      }
      setAttempt((n) => n + 1)
    }
    setSaving(false)
  }

  return (
    <form className="stack" onSubmit={submit} noValidate aria-label={t('Edit display name')}>
      <ErrorSummary
        errors={errors}
        labels={{ displayName: 'Display name' }}
        message={message}
        attempt={attempt}
      />
      <fieldset className="form-fieldset form-grid" disabled={saving} role="presentation">
        <Field
          id="displayName"
          className="form-span-4"
          label={t('Display name')}
          error={errors.displayName}
          hint={t('Shown on booking pages, in emails and in calendar invitations.')}
        >
          {(props) => (
            <input
              {...props}
              value={draft}
              dir="auto"
              autoComplete="name"
              maxLength={ACCOUNT.nameMaxLength}
              onChange={(e) => {
                setDraft(e.target.value)
                setStatus('')
              }}
            />
          )}
        </Field>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="button button-primary" disabled={saving}>
          {saving ? t('Saving…') : t('Save display name')}
        </button>
        <p className="form-status" role="status" tabIndex={-1} ref={statusRef}>
          {ui(status || (dirty ? 'Unsaved changes' : ''))}
        </p>
      </div>
    </form>
  )
}

interface ProfileDraft extends TimePreferences {
  handle: string
  timeZone: string
  locale: string
}

/** A handle suggestion from the email address: "Ada.Lovelace@…" → "ada-lovelace". */
export function suggestHandle(email: string): string {
  return (email.split('@')[0] ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, PROFILE.handleMaxLength)
    .replace(/-+$/g, '')
}

function validateProfile(draft: ProfileDraft): FieldErrors {
  const errors: FieldErrors = {}
  const handle = draft.handle.trim()
  if (!handle) errors.handle = 'Enter a handle.'
  else if (handle.length > PROFILE.handleMaxLength) {
    errors.handle = msg('Use at most {0} characters.', { '0': PROFILE.handleMaxLength })
  } else if (!PROFILE.handlePattern.test(handle)) {
    errors.handle =
      'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.'
  }
  if (!draft.timeZone.trim()) errors.timeZone = 'Choose a time zone.'
  else if (!isKnownTimeZone(draft.timeZone.trim())) {
    errors.timeZone = 'Choose a time zone from the list, e.g. Europe/Berlin.'
  }
  if (!explicitLanguage(draft.locale)) {
    errors.locale = 'Choose a supported notification language.'
  }
  return errors
}

/** The server's refusal as field messages (codes documented on PUT /api/v1/profile). */
function profileServerErrors(err: unknown): FieldErrors | null {
  if (!(err instanceof RequestError)) return null
  switch (err.code) {
    case 'invalid_handle':
      return {
        handle:
          'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
      }
    case 'handle_reserved':
      return { handle: 'This handle is reserved. Choose another one.' }
    case 'handle_taken':
      return { handle: 'This handle is already taken. Choose another one.' }
    case 'invalid_time_zone':
      return { timeZone: 'This is not a time zone the server knows. Choose one from the list.' }
    case 'invalid_locale':
      return { locale: 'Choose a supported notification language.' }
    default:
      return null
  }
}

const LABELS = { handle: 'Handle', timeZone: 'Time zone', locale: 'Notification language' }

const CLOCK_LABELS: Record<ClockPreference, MessageKey> = {
  auto: 'Automatic (by language)',
  '12h': '12-hour clock',
  '24h': '24-hour clock',
}

const WEEK_START_LABELS: Record<WeekStartPreference, MessageKey> = {
  auto: 'Automatic (by language)',
  monday: 'Monday',
  sunday: 'Sunday',
  saturday: 'Saturday',
}

function ProfileForm({ profile, me }: { profile: Profile | null; me: Me }) {
  const { t, ui, locale, requested } = useI18n()
  const { update: updateTimePreferences } = useAdminTimePreferences()

  const [saved, setSaved] = useState(profile)
  const [baseline, setBaseline] = useState<ProfileDraft>(() => ({
    handle: profile?.handle ?? suggestHandle(me.user.email),
    timeZone: profile?.timeZone ?? browserTimeZone(),
    locale: profile ? (interfaceLanguage(profile.locale) ?? 'en') : requested,
    clock: profile?.clock ?? 'auto',
    weekStart: profile?.weekStart ?? 'auto',
  }))
  const [draft, setDraft] = useState(baseline)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<UiText | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<UiText>('')
  const statusRef = useRef<HTMLParagraphElement>(null)
  const mounted = useMounted()

  // Before the first save the baseline is the suggestion: changing it is unsaved work too.
  const dirty =
    draft.handle !== baseline.handle ||
    draft.timeZone !== baseline.timeZone ||
    draft.locale !== baseline.locale ||
    draft.clock !== baseline.clock ||
    draft.weekStart !== baseline.weekStart
  useUnsavedChanges(dirty)

  const set = <Field extends keyof ProfileDraft>(name: Field, value: ProfileDraft[Field]) => {
    setDraft((d) => ({ ...d, [name]: value }))
    setStatus('')
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setAttempt((n) => n + 1)
    setFormError(null)
    setStatus('')
    const problems = validateProfile(draft)
    setErrors(problems)
    if (Object.keys(problems).length > 0) return
    // Locked until the answer comes, so it cannot overwrite later edits (see EventTypeForm).
    setStatus('Saving…')
    statusRef.current?.focus()
    setSaving(true)
    try {
      const result = await unwrap(
        api.PUT('/api/v1/profile', {
          body: {
            handle: draft.handle.trim(),
            timeZone: draft.timeZone.trim(),
            locale: draft.locale,
            ...(draft.clock !== baseline.clock && { clock: draft.clock }),
            ...(draft.weekStart !== baseline.weekStart && { weekStart: draft.weekStart }),
          },
        }),
      )
      if (!mounted.current) return
      const next = {
        handle: result.handle,
        timeZone: result.timeZone,
        locale: interfaceLanguage(result.locale) ?? 'en',
        clock: result.clock ?? 'auto',
        weekStart: result.weekStart ?? 'auto',
      }
      setStatus(saved ? 'Saved.' : 'Profile created. Your booking links are ready.')
      setSaved(result)
      setBaseline(next)
      setDraft(next)
      updateTimePreferences({ clock: next.clock, weekStart: next.weekStart })
      statusRef.current?.focus()
    } catch (err) {
      if (!mounted.current) return
      setStatus('')
      const fields = profileServerErrors(err)
      setErrors(fields ?? {})
      setFormError(
        fields ? null : msg('Could not save your profile. {0}', { '0': errorMessage(err) }),
      )
      setAttempt((n) => n + 1)
    }
    setSaving(false)
  }

  const handle = draft.handle.trim()
  const changingHandle = saved !== null && handle !== saved.handle
  const handleHint = t('Your booking links start with {path}.').split('{path}')

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {!saved && (
        <p className="alert alert-info">
          {t('Choose a handle to get booking links. Check the suggestions below and save.')}
        </p>
      )}
      <ErrorSummary errors={errors} labels={LABELS} message={formError} attempt={attempt} />
      <fieldset className="form-fieldset form-grid" disabled={saving} role="presentation">
        <Field
          id="handle"
          className="form-span-4"
          label={t('Handle')}
          error={errors.handle}
          hint={
            <>
              {handleHint[0]}
              {locale === 'zh-CN' ? ' ' : ''}
              <span className="mono preview" data-l10n-value={handle ? 'identifier' : undefined}>
                <BreakableText>{`/${handle || t('your-handle')}/`}</BreakableText>
              </span>
              {locale === 'zh-CN' ? ' ' : ''}
              {handleHint[1]}
              {changingHandle && (
                <strong className="warning">
                  {' '}
                  {t('Links you have already shared will stop working.')}
                </strong>
              )}
            </>
          }
        >
          {(props) => (
            <input
              {...props}
              className="mono"
              value={draft.handle}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => set('handle', e.target.value)}
            />
          )}
        </Field>
        <Field
          id="timeZone"
          className="form-span-3"
          label={t('Time zone')}
          error={errors.timeZone}
          hint={t('Bookings are shown in this zone. Type to search, e.g. “Berlin”.')}
        >
          {(props) => (
            <TimeZonePicker
              value={draft.timeZone}
              onChange={(v) => set('timeZone', v)}
              control={props}
            />
          )}
        </Field>
        <Field
          id="locale"
          className="form-span-3"
          label={t('Notification language')}
          error={errors.locale}
          hint={t(
            'The language of emails you receive and team invitations you send. Pages and emails for visitors use each visitor’s own language. Set the interface language separately in the account menu at the bottom left.',
          )}
        >
          {(props) => (
            <select {...props} value={draft.locale} onChange={(e) => set('locale', e.target.value)}>
              {registeredLocales.map(({ code, nativeName }) => (
                <option key={code} value={code} lang={code}>
                  {nativeName}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="clock" label={t('Time format')} className="form-span-3">
          {(props) => (
            <select
              {...props}
              value={draft.clock}
              onChange={(e) => set('clock', e.target.value as ClockPreference)}
            >
              {Object.entries(CLOCK_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="weekStart" label={t('First day of the week')} className="form-span-3">
          {(props) => (
            <select
              {...props}
              value={draft.weekStart}
              onChange={(e) => set('weekStart', e.target.value as WeekStartPreference)}
            >
              {Object.entries(WEEK_START_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {t(label)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </fieldset>
      <div className="form-actions">
        <button type="submit" className="button button-primary" disabled={saving}>
          {saving ? t('Saving…') : saved ? t('Save profile') : t('Create profile')}
        </button>
        <p className="form-status" role="status" tabIndex={-1} ref={statusRef}>
          {ui(status || (dirty ? 'Unsaved changes' : ''))}
        </p>
      </div>
    </form>
  )
}
