import './SpaceSwitcher.css'
import { type KeyboardEvent, useEffect, useId, useRef, useState } from 'react'
import { listOrganizations, setActiveOrganization } from '../api/auth.ts'
import { api, unwrap } from '../api/client.ts'
import { useLoad } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { literal, msg, type UiText } from '../i18n/translate.ts'
import { useMe, useSession } from '../session.tsx'
import { useTeamManagementAccess } from '../team-management.tsx'
import { useConfirmLeave } from '../unsaved-changes.tsx'
import { ShellIcon } from './ShellIcon.tsx'

let handoffFocus: { userId: string; organizationId: string } | null = null

export function SpaceSwitcher({ onError }: { onError: (error: UiText | null) => void }) {
  const { t } = useI18n()
  const me = useMe()
  const { accept, beginContextSwitch, refresh } = useSession()
  const confirmLeave = useConfirmLeave()
  const [organizations, reloadOrganizations] = useLoad(listOrganizations)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const container = useRef<HTMLDivElement>(null)
  const items = useRef<(HTMLButtonElement | null)[]>([])
  const firstFocus = useRef<'current' | 'first' | 'last'>('current')
  const switching = useRef<{ controller: AbortController; release: () => void } | null>(null)
  const menuId = useId()
  const contextId = useId()
  const triggerLabelId = useId()
  const userId = me.user.id
  const organizationId = me.organization.id
  const personalId = me.personalOrganizationId

  const role = useTeamManagementAccess()
  const roleLabels: Record<string, string> = {
    owner: t('Owner'),
    admin: t('Admin'),
    member: t('Member'),
  }
  const currentName = me.organization.personal ? t('Personal') : me.organization.name
  // A personal space stands for its owner; its translated name would give every one the same mark.
  const avatarName = me.organization.personal ? me.user.name.trim() || me.user.email : currentName
  const options = [
    { id: null, name: t('Personal'), current: me.organization.personal },
    ...(organizations.status === 'ready'
      ? organizations.data
          .filter((organization) => organization.id !== personalId)
          .map((organization) => ({
            id: organization.id,
            name: organization.name,
            current: organization.id === organizationId,
          }))
      : []),
  ]
  const selected = Math.max(
    0,
    options.findIndex((option) => option.current),
  )

  useEffect(() => {
    if (handoffFocus?.userId === userId && handoffFocus.organizationId === organizationId) {
      handoffFocus = null
      trigger.current?.focus()
    }
    return () => {
      switching.current?.controller.abort()
      switching.current?.release()
    }
  }, [userId, organizationId])

  // Focus moves into the menu only when opening it; a delayed list response must not
  // interrupt someone already navigating its items.
  // biome-ignore lint/correctness/useExhaustiveDependencies: options are read at the moment the menu opens
  useEffect(() => {
    if (!open) return
    const index =
      firstFocus.current === 'first'
        ? 0
        : firstFocus.current === 'last'
          ? options.length - 1
          : selected
    items.current[index]?.focus()
  }, [open])

  useEffect(() => {
    if (!open) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) {
        setOpen(false)
      }
    }
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    document.addEventListener('keydown', dismissOnEscape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      document.removeEventListener('keydown', dismissOnEscape)
    }
  }, [open])

  function closeMenu(returnFocus = true) {
    setOpen(false)
    if (returnFocus) trigger.current?.focus()
  }

  function openMenu(position: 'current' | 'first' | 'last' = 'current') {
    if (busy || switching.current) return
    firstFocus.current = position
    if (organizations.status !== 'loading') reloadOrganizations()
    if (role.status !== 'loading') role.reload()
    setOpen(true)
  }

  function menuKey(event: KeyboardEvent<HTMLDivElement>) {
    const index = items.current.indexOf(document.activeElement as HTMLButtonElement | null)
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeMenu()
      return
    }
    let next: number | undefined
    if (event.key === 'ArrowDown') next = (index + 1) % options.length
    if (event.key === 'ArrowUp') next = (index - 1 + options.length) % options.length
    if (event.key === 'Home') next = 0
    if (event.key === 'End') next = options.length - 1
    if (next !== undefined) {
      event.preventDefault()
      items.current[next]?.focus()
    }
  }

  async function choose(option: (typeof options)[number]) {
    if (busy || switching.current) return
    if (option.current) {
      closeMenu()
      return
    }
    // Ask before the write: cancelling must not change the server's active context.
    if (!confirmLeave()) {
      closeMenu()
      return
    }
    closeMenu()
    onError(null)
    setBusy(true)
    const controller = new AbortController()
    const release = beginContextSwitch()
    switching.current = { controller, release }
    let committed = false
    let reconcile = false
    try {
      await setActiveOrganization({ organizationId: option.id }, controller.signal)
      committed = true
      const confirmed = await unwrap(api.GET('/api/v1/me', { signal: controller.signal }))
      if (controller.signal.aborted) return
      if (
        confirmed.user.id !== userId ||
        (option.id === null
          ? !confirmed.organization.personal
          : confirmed.organization.id !== option.id)
      ) {
        throw new Error('The selected context could not be confirmed')
      }
      handoffFocus = { userId, organizationId: confirmed.organization.id }
      accept(confirmed)
    } catch {
      if (!controller.signal.aborted) {
        reconcile = committed
        onError(
          committed
            ? msg('Could not confirm the switch. Checking your current space…')
            : msg('Could not switch spaces. You are still in {space}. Please try again.', {
                space: me.organization.personal ? msg('Personal') : literal(me.organization.name),
              }),
        )
      }
    } finally {
      release()
      if (!controller.signal.aborted) setBusy(false)
      if (switching.current?.controller === controller) switching.current = null
      if (reconcile && !controller.signal.aborted) void refresh({ fresh: true })
    }
  }

  return (
    <div className="space-switcher" ref={container}>
      <button
        type="button"
        className="space-trigger"
        ref={trigger}
        aria-labelledby={`${triggerLabelId} ${contextId}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-disabled={busy}
        onClick={() => (open ? closeMenu() : openMenu())}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            openMenu(event.key === 'ArrowUp' ? 'last' : 'first')
          }
        }}
      >
        {/* Decoration drawn by CSS, so it is not part of the text that names the button. */}
        <span
          className="space-avatar"
          aria-hidden="true"
          data-initial={Array.from(avatarName.trim())[0]?.toUpperCase()}
        />
        <span className="visually-hidden" id={triggerLabelId}>
          {t('Switch space')}
        </span>
        <span className="space-context" id={contextId}>
          <span
            className="space-name"
            title={currentName}
            dir={me.organization.personal ? undefined : 'auto'}
            data-l10n-value={me.organization.personal ? undefined : 'name'}
          >
            {currentName}
          </span>{' '}
          <span className="space-role">
            {busy
              ? t('Switching space…')
              : role.status === 'ready' && role.roles
                ? role.roles.map((value) => roleLabels[value]).join(', ')
                : role.status === 'loading'
                  ? t('Checking role…')
                  : t('Role unavailable')}
          </span>
        </span>
        <ShellIcon name="chevron" />
      </button>
      {open && (
        <div className="space-popup">
          <div
            className="space-menu"
            id={menuId}
            role="menu"
            aria-label={t('Spaces')}
            onKeyDown={menuKey}
          >
            {options.map((option, index) => (
              <button
                key={option.id ?? 'personal'}
                type="button"
                role="menuitemradio"
                aria-checked={option.current}
                tabIndex={-1}
                ref={(element) => {
                  items.current[index] = element
                }}
                onClick={() => void choose(option)}
              >
                <span
                  className="space-name"
                  title={option.name}
                  dir={option.id === null ? undefined : 'auto'}
                  data-l10n-value={option.id === null ? undefined : 'name'}
                >
                  {option.name}
                </span>
                {option.current && (
                  <>
                    {' '}
                    <span className="space-current">{t('Current space')}</span>
                  </>
                )}
              </button>
            ))}
          </div>
          {organizations.status === 'loading' && <p role="status">{t('Loading spaces…')}</p>}
          {organizations.status === 'error' && (
            <div className="space-load-error">
              <p role="alert">{t('Could not load teams. Please try again.')}</p>
              <button type="button" className="button button-small" onClick={reloadOrganizations}>
                {t('Try again')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
