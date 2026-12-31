import type { ReactNode } from 'react'

const paths = {
  menu: <path d="M4 6h16 M4 12h16 M4 18h16" />,
  close: <path d="m6 6 12 12 M18 6 6 18" />,
  chevron: <path d="m7 10 5 5 5-5" />,
} satisfies Record<string, ReactNode>

export function ShellIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="shell-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {paths[name]}
    </svg>
  )
}
