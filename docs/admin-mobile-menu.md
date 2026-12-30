# Admin navigation on narrow screens

Below 960 CSS pixels, the signed-in shell used a horizontally scrolling strip
for its main links and separate controls for Integrations and the account. A
page link could sit offscreen until the user scrolled the strip. At 960 pixels
and wider, the shell used a persistent sidebar.

## Opening and moving through the menu

Below 960 CSS pixels, **Navigation menu** is a native button immediately before
the navigation panel. Its accessible name stays the same when open and closed.
`aria-expanded` announces the state, and `aria-controls` refers to the stable ID
of the panel. The panel starts hidden and its descendants are unavailable to the
keyboard and assistive technology until the button is activated.

Tap, click, Enter or Space opens the panel. Focus moves to the first link in
**Main** navigation. Tab follows the visual order through the links,
Integrations and the account controls. Shift+Tab from the first link returns
to the toggle. Integrations and Account menu retain their own disclosures.

Opening **Integrations** or **Account menu** closes the other panel and
scrolls the newly opened panel into view if needed. This leaves room below
the last integration link or **Sign out** for browser controls and the device
safe area. The scroll is immediate when using the keyboard or when reduced
motion is enabled. Swiping or scrolling keeps the panel open. Closing
**Navigation menu** resets both panels.

The panel is non-modal. It expands in the page above the content, so people can
continue to the page and use its controls while the panel is open. Tab and
Shift+Tab can leave the panel. The rest of the page stays interactive, and the
document scrolls normally, including when the expanded panel is taller than
the viewport.

## Closing and moving between pages

- Activating the toggle again closes the panel and focuses the toggle. Escape
  does the same when focus is on the toggle or inside the panel. If a nested
  disclosure handles Escape, the first press closes it and the next press
  closes the navigation panel.
- Tabbing out of either disclosure closes it and keeps the newly focused
  control in view when the panel collapses.
- Committed navigation closes the panel. A new pathname focuses the main
  content. When following a link within the same pathname from inside the
  panel, focus returns to the toggle. Cancelling the unsaved-changes prompt
  keeps the current page and the panel open.
- At 960 CSS pixels or wider, the compact disclosure closes and the persistent
  sidebar shows the integration links under a heading without a toggle.
  Focus can stay on a link that remains visible. If the
  focused compact toggle disappears, focus moves to the first navigation link.
  Returning below 960 pixels starts with the panel closed. Focus moves to the
  compact toggle if it was inside the desktop sidebar.

## Layout and appearance

The toggle, links and controls in the compact panel have targets of at least
44 × 44 CSS pixels. Links can wrap within the viewport. Logical CSS properties
keep spacing and alignment at the corresponding edges in left-to-right and
right-to-left layouts. The menu uses the shell's light and dark theme tokens,
including its keyboard focus indicator. The panel opens and closes immediately
in both motion settings.
