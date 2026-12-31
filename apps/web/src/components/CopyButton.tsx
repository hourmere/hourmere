import { useEffect, useState } from 'react'
import { useI18n } from '../i18n/runtime.tsx'

type CopyState = 'idle' | 'copied' | 'failed'

/**
 * Copies `text` to the clipboard and says so. Clipboard access needs a secure context
 * (https or localhost); where it is refused, people can still select the text themselves.
 */
export function CopyButton({
  text,
  resolveText,
  label = 'Copy',
  accessibleLabel,
  icon = false,
}: {
  text: string
  /** Resolve time-sensitive links within this copy action. */
  resolveText?: () => Promise<string>
  label?: string
  /** A fuller name for screen readers, e.g. when a list has several copy buttons. */
  accessibleLabel?: string
  /** Draw a copy icon; the label stays available as a tooltip and to assistive technology. */
  icon?: boolean
}) {
  const { t, ui } = useI18n()

  const [state, setState] = useState<CopyState>('idle')

  useEffect(() => {
    if (state === 'idle') return
    const timer = setTimeout(() => setState('idle'), 2500)
    return () => clearTimeout(timer)
  }, [state])

  async function copy() {
    try {
      if (resolveText && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        // Keep user activation while the server checks the current booking domain.
        const plain = resolveText().then((value) => new Blob([value], { type: 'text/plain' }))
        void plain.catch(() => {})
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': plain })])
      } else {
        // Refresh the selectable fallback even when this browser has no Clipboard API.
        const value = resolveText ? await resolveText() : text
        await navigator.clipboard.writeText(value)
      }
      setState('copied')
    } catch {
      setState('failed')
    }
  }

  return (
    <span className="copy">
      <button
        type="button"
        className={icon ? 'button row-icon' : 'button button-small'}
        title={icon ? ui(label) : undefined}
        onClick={copy}
        {...(accessibleLabel && { 'aria-label': ui(accessibleLabel) })}
      >
        {icon && (
          <svg
            viewBox="0 0 20 20"
            width="19"
            height="19"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="7" y="7" width="9" height="9" rx="2" />
            <path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" />
          </svg>
        )}
        {icon ? <span className="visually-hidden">{ui(label)}</span> : ui(label)}
      </button>
      <span className="copy-status" role="status">
        {state === 'copied' && t('Copied')}
        {state === 'failed' && t('Could not copy; select the text and copy it yourself')}
      </span>
    </span>
  )
}
