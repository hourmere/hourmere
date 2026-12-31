import { type ComponentPropsWithRef, useRef, useState } from 'react'
import { useI18n } from '../i18n/runtime.tsx'

/**
 * A date or time field that may stay empty, with a button that empties it. iOS Safari writes
 * today's date into an empty field as soon as its picker opens, and a touch keyboard has no key
 * to take it out again. Controlled and uncontrolled fields both work: clearing is an ordinary
 * change event.
 */
export function OptionalDateInput({
  label,
  onChange,
  ...input
}: ComponentPropsWithRef<'input'> & {
  type: 'date' | 'datetime-local' | 'time'
  /** The field's label, which completes the button's name. */
  label: string
}) {
  const { t } = useI18n()
  const wrapper = useRef<HTMLDivElement>(null)
  // The button keeps the focus it has until the person moves on; the field would open the picker
  // on iOS, which fills it again.
  const [focused, setFocused] = useState(false)
  const [typed, setTyped] = useState(Boolean(input.defaultValue))
  const filled = input.value === undefined ? typed : input.value !== ''

  function clear() {
    const field = wrapper.current?.querySelector('input')
    if (!field) return
    // Through the element's own setter, so that React sees a change made by the user.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, '')
    field.dispatchEvent(new Event('input', { bubbles: true }))
  }

  return (
    <div ref={wrapper} className="date-clear">
      <input
        {...input}
        onChange={(event) => {
          setTyped(event.target.value !== '')
          onChange?.(event)
        }}
      />
      {(filled || focused) && !input.disabled && !input.readOnly && (
        <button
          type="button"
          className="button row-icon"
          aria-label={t('Clear {field}', { field: label })}
          onClick={clear}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <path d="m6 6 12 12 M18 6 6 18" />
          </svg>
        </button>
      )}
    </div>
  )
}
