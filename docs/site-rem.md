# Website rem sizing

All eight conversion chunks are complete.

## Inventory

The baseline covers styles authored in `apps/site` at `88803b6da`. The inventory parses
CSS files and Astro and Worker style blocks with PostCSS. It also includes the inline
`--logo-size` value because the logo wordmark derives its font size from it. Generated
CSS, dependency styles, intrinsic image dimensions and CSS examples in documentation
are outside the inventory.

Each cell counts declarations containing a `px` length. A shorthand or a `clamp()`
counts once, even when it contains several lengths. Spacing includes margins, scroll
margins, padding, gaps and both definitions of the container gutter. Other lengths
include box and grid dimensions, positioning offsets, borders, radii, shadows, focus
outlines and visually hidden dimensions. The final column counts media query conditions
containing a pixel length.

| Component or style source | Font size | Spacing | Line height | Other lengths | Queries | Risk when converting |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| Shared page and container foundations in `global.css` | 1 | 3 | 0 | 12 | 1 | High. Body type, container gutters and keyboard focus affect the homepage, legal pages and 404. |
| Shared buttons, sections, grids and cards in `global.css` | 5 | 9 | 0 | 6 | 0 | High. Fluid headings, grid track minima and button height affect multiple routes and form states. |
| `SiteHeader.astro` and its navigation | 1 | 6 | 0 | 4 | 1 | High. Wrapping, breakpoint visibility and touch targets need coverage. |
| `Logo.astro` in the header and footer | 1 | 1 | 0 | 0 | 0 | Medium. The wordmark and both theme-specific images share a size variable. |
| `SiteFooter.astro` and its link groups | 3 | 8 | 0 | 5 | 1 | Medium. Columns and long links must wrap around their touch targets. |
| Homepage hero, CTA row and getting-started steps in `index.astro` | 4 | 14 | 0 | 9 | 1 | High. Check both fluid text and the transition to a two-column hero. |
| Other homepage sections in `index.astro` | 5 | 16 | 0 | 9 | 2 | High. Grouped layouts, pricing cards and wrapping FAQ summaries share constrained space. |
| `BookingPreview.astro` | 9 | 12 | 0 | 13 | 0 | High. Preview dates and times sit in fixed-count grid columns. |
| `WaitlistForm.astro` | 3 | 8 | 0 | 7 | 0 | High. The input, button and status text must fit in the same area in each state. |
| `Legal.astro` article for `/privacy` and `/terms` | 6 | 19 | 0 | 6 | 0 | Medium. Long links, the contents list, anchor spacing and print layout need coverage. |
| `404.astro` | 1 | 4 | 0 | 0 | 0 | Low. The heading and two action links have a straightforward layout. |
| Standalone `embed-test/index.astro` harness | 1 | 3 | 0 | 2 | 0 | Medium. Keep the fixed-height widget fixture usable while scaling the host controls. |
| Worker waitlist error page in `worker/index.ts` | 0 | 0 | 0 | 3 | 0 | Low. Text and spacing already scale. Check the return link and its focus state. |
| Documentation overrides in `starlight.css`, `DocsPageTitle.astro` and `DocsFooter.astro` | 0 | 0 | 0 | 4 | 1 | Low for authored type. Revisit table accessibility and the short-screen navigation rule only if their geometry changes. |
| **Total** | **40** | **103** | **0** | **80** | **7** | |

The 40 font-size sources contain 47 pixel lengths and the 103 spacing declarations
contain 122. Existing line heights are unitless or inherited. `Base.astro` and the
privacy and terms page templates contribute no pixel sizing of their own. The
documentation title, prose overrides and footer already use relative units or
Starlight's type tokens.

## Legal article slice

`Legal.astro` uses relative sizing for the article's heading, prose, callouts,
contents list, anchor spacing and back-to-contents links. The article also sets
relative typography and spacing where the legal header and body use global
styles. The conversion uses 16 CSS pixels per rem at the default browser text
size. On narrow screens, larger browser text can wrap the legal contents into
one column. The privacy and terms pages share this layout.

This slice covers all 6 baseline font-size and 19 spacing declarations in
`Legal.astro`, as well as its article width cap, contents column width and
back-to-contents minimum target height. The legal layout retains fixed border
strokes and the callout's corner radius from the shared design token.

## Shared site foundations and components (chunks 1–2)

Chunks 1 and 2 are complete. The shared container, header and footer breakpoints
follow the browser's text-size preference. Navigation wraps on narrow screens,
the skip link stays concealed until focused, and the logo keeps its full wordmark
and a square mark as it fits the available space. Shared buttons and cards wrap
long words when space is tight. The 1px separator and component border strokes
and the visually hidden utility's 1px box remain fixed.

The site browser spec checks computed sizes at a 16px browser default and the
720px gutter, 760px navigation and 960px footer transitions. At a 32px browser
default and a 320px viewport, it checks both themes, keyboard focus and skip
navigation, touch targets, grid and footer reflow, and absence of clipping,
overlap and horizontal page scroll. The theme checks also cover a stored theme
choice overriding the system setting.

Chrome 158 matched the `52ca4366a` baseline byte-for-byte in 30 full-page
captures and 30 viewport captures with the skip link focused. The comparison
covered the homepage at 320px, 360px, 1280px and both sides of all three
breakpoints, plus `/privacy`, `/terms` and `/404` at 320px and 1280px, in both
themes. Rendered box geometry and computed sizing also matched in those cases.

## Homepage hero and steps (chunk 3)

Chunk 3 is complete. The hero, its action row and the getting-started steps use
rem sizing. The title and lead keep their fluid viewport terms with relative
minimum and maximum sizes. The hero becomes a two-column grid at 60rem, and its
copy and action links can wrap on narrow screens.

At the 16px browser default, Chrome 158 matched the `4f4106db7` baseline in 36
byte-identical full-page captures using software rasterization. Computed sizes
and element boxes matched across all 18 viewport widths from 320px to 1280px in
both themes. The comparison sampled the fluid type ranges and both sides of the
steps and hero layout transitions.

The site browser spec checks the hero at 959px and 960px with the 16px browser
default, and at 1919px and 1920px with the 32px browser default. At 320px and
200% text size in both themes, it checks the enlarged typography and touch
target, the single-column steps, and the absence of clipping, overlap and
horizontal page scroll.

## Homepage booking illustration (chunk 4)

Chunk 4 is complete. The booking preview uses rem for its width cap, typography,
avatar, spacing, corners and shadows. The 1px border strokes stay fixed. The
header can wrap, and container queries reflow the five weekday cells and six
time slots when their columns no longer fit at the chosen text size.

At the 16px browser default, shared Chrome 158 matched the `9cb78a08e` baseline
in 34 byte-identical full-page homepage captures. Computed sizes and element
boxes for the illustration matched at all 17 widths from 320px to 1280px in
both light and dark themes.

The site browser spec checks the original computed sizes and five-day,
three-time column layout at a 16px browser default. At a 32px browser default
and 320px viewport, it checks both themes for label fit, clipping, overlap and
horizontal page scroll. At the same text size, it checks both sides of the time
grid transition (449px and 450px) and the weekday grid transition (561px and
562px).

## Remaining homepage sections (chunk 5)

Chunk 5 is complete. The agent section, calendar-data lists, self-hosted and
Cloud cards, pricing grid, FAQs and closing actions use rem sizing. The checklist
markers and their text indentation grow together. The FAQ dividers keep their
1px strokes. The pricing grid has one column below 20rem, two from 20rem and
four from 60rem.

At the 16px browser default, shared Chrome 158 matched the `00e17a90c` baseline
in 42 byte-identical full-page homepage captures. Computed sizes and element
boxes matched in both themes at 17 widths from 320px to 1280px with the FAQs
closed, and at four widths with the FAQs open and touch input enabled.

The site browser spec checks both sides of the agent, self-hosting and pricing
layout transitions at the 16px and 32px browser defaults. At a 32px browser
default and 320px viewport, it checks both themes for readable plan prices,
wrapping FAQ labels and answers, separation between checklist markers and
text, and the absence of clipping, overlap and horizontal page scroll.

## Waitlist form and Worker error page (chunk 6)

Chunk 6 is complete. The waitlist uses rem sizing for its email input, form
spacing, consent link, and feedback. Its hidden honeypot box and input border
strokes keep their fixed pixel sizes. The Worker error page's return target and
keyboard focus outline scale with text size.

At the 16px browser default, shared Chrome 158 matched the `2e435eefa` baseline
in 76 byte-identical full-page captures, with equal computed sizes and element
boxes. The comparison covered both themes at seven widths from 320px to 1440px.
It included all three form locations, native success, the Worker error and its
focused return link, and each inline feedback state at 320px and 1280px.

At a 32px browser default and 320px viewport in both themes, the site browser
spec checks all three form locations, then exercises pending, success, invalid,
rate-limited and unavailable feedback. It verifies reserved feedback space,
keyboard focus, and the absence of clipping, overlap and horizontal page scroll.
With JavaScript disabled, it verifies the native success notice, submits the
native form, and follows the Worker error page's return link with the keyboard.

## Custom 404 and standalone embed test page (chunk 7)

Chunk 7 is complete. Both pages use rem for host spacing and the bounds of their
fluid headings. The embed test page also scales its content width cap and popup
button padding. The inline widget fixture remains 720px high.

At the 16px browser default, shared Chrome 158 matched the `2e435eefa` baseline
in 28 byte-identical full-page captures, with equal computed sizes and element
boxes at the same seven widths in both themes. At a 32px browser default and
320px viewport, the site browser spec checks both themes for wrapping and fit of
the 404 actions and embed host controls, including the widget load failure
message and the fixed-height fixture.

## Documentation geometry and site-wide recheck (chunk 8)

The documentation title, last-verified line, prose, and footer use Starlight's
relative type tokens. Tables keep their scrollable grid at wider content widths
and stack as labelled cards at 39rem. Cards drop their column minima at a
content width of 17.25rem or less so that long identifiers and prose fit at 200%.
The header gives the wordmark its own row at 17rem and keeps search and the menu
reachable. The short-screen contents navigation threshold is 31.25rem,
equivalent to 500px with default text and 1000px at 200%.

At the 16px browser default, shared Chrome 158 matched the `35e96430b` baseline
in 36 byte-identical full-page captures of the homepage, legal pages, 404,
embed test and four documentation pages at 320px and 1280px in both themes.
It also matched 14 viewport captures of the configuration page at the table
and short-screen contents navigation transitions. Computed sizes and measured
element boxes matched in all 50 cases.

The site browser spec checks both sides of the table and contents navigation
breakpoints at 16px and 32px browser defaults, and the header transition at
32px. At 32px and 320px width, it checks both themes for uncut documentation
content, usable search and navigation, accessible table headings, and copy
controls that clear their code blocks. It also rechecks both legal pages in
both themes. A separate layout sweep at that size covered all 57 published
documentation routes in each theme. The 114 page loads and 162 card tables
showed no horizontal overflow or clipping of the measured text.

The site-wide inventory retains fixed pixels for border strokes, the 1×1
visually hidden skip link, waitlist honeypot and stacked-table headers, and
the 720px inline widget test fixture. The legal callout keeps its fixed stroke
and radius. Marketing keyboard focus and the Worker return-link outline and
offset use rem.
