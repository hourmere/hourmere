# Admin navigation on narrow screens

From 760 CSS pixels, the signed-in shell has a persistent sidebar and no top bar.
Below that width it has one top bar with the **Navigation menu** button, the page's
title and the space switcher. The button opens the same navigation as a drawer.

## Opening and moving through the menu

**Navigation menu** is a native button before the drawer. Its accessible name stays
the same when open and closed. `aria-expanded` announces the state, and
`aria-controls` refers to the stable ID of the drawer. The drawer starts hidden and
its descendants are unavailable to the keyboard and assistive technology until the
button is activated.

Tap, click, Enter or Space opens the drawer. Focus moves to the first link in
**Main** navigation. Tab follows the visual order through the links,
Integrations and the account controls. Shift+Tab from the first link returns
to the toggle. Integrations and Account menu retain their own disclosures.

Opening **Integrations** or **Account menu** closes the other panel. The links
scroll inside the drawer above the account button, and newly opened integration
links scroll into view if needed. The scroll is immediate when using the keyboard
or when reduced motion is enabled. Swiping or scrolling keeps a panel open.
Closing **Navigation menu** resets both panels.

The drawer is modal. The rest of the page is inert and does not scroll while it is
open, and Tab and Shift+Tab wrap between the toggle and the drawer's last control.

## Closing and moving between pages

- Activating the toggle again closes the panel and focuses the toggle. Escape
  does the same when focus is on the toggle or inside the panel. If a nested
  disclosure handles Escape, the first press closes it and the next press
  closes the navigation panel.
- A tap outside the drawer closes it and focuses the toggle.
- Tabbing out of either disclosure closes it and keeps the newly focused
  control in view when the panel collapses.
- Committed navigation closes the panel. A new pathname focuses the main
  content. When following a link within the same pathname from inside the
  panel, focus returns to the toggle. Cancelling the unsaved-changes prompt
  keeps the current page and the panel open.
- At 760 CSS pixels or wider, the compact disclosure closes and the persistent
  sidebar shows the integration links under a heading without a toggle.
  Focus can stay on a link that remains visible. If the
  focused compact toggle disappears, focus moves to the first navigation link.
  Returning below 760 pixels starts with the panel closed. Focus moves to the
  compact toggle if it was inside the sidebar.

## Layout and appearance

The toggle, links and controls in the compact panel have targets of at least
44 × 44 CSS pixels. Links can wrap within the viewport. Logical CSS properties
keep spacing and alignment at the corresponding edges in left-to-right and
right-to-left layouts. The menu uses the shell's light and dark theme tokens,
including its keyboard focus indicator. The panel opens and closes immediately
in both motion settings.
