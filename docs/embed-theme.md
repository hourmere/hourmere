# Embed theme protocol

Theme options customize the booking page inside both inline and popup iframes. The
popup shell and opener keep their existing presentation. The same options work for
public personal and team booking routes.

| JavaScript `theme` key and iframe query parameter | HTML attribute | Accepted values |
| --- | --- | --- |
| `colorScheme` | `data-hourmere-color-scheme` | `light`, `dark`, `auto` |
| `accentColor` | `data-hourmere-accent-color` | Opaque `#rgb` or `#rrggbb`, case-insensitive |
| `borderRadius` | `data-hourmere-border-radius` | `none`, `sm`, `md`, `lg` |
| `fontFamily` | `data-hourmere-font-family` | `system`, `inherit-from-host` |

## Precedence and defaults

The loader takes each option from the JavaScript `theme` object passed to `initInline`
or `openPopup`, then the inline container or popup opener, then the loader `<script>`
element. Attributes are read when the widget mounts or the popup opens. Script defaults
are read on the first loader installation. The loader forwards only recognized, validated
options to the iframe query. A manual iframe supplies those same query parameters directly.
Percent-encode values, including `#` in a color (`%23`).

Each valid explicit option overrides the corresponding public event branding, then the
Hourmere default applies when the public event response provides no branding. The event
response currently supplies its owning organization's branding. An accent override leaves
the published logo and name intact. With no theme options, the generated snippets, iframe
URL and booking presentation retain their previous behavior.

- `light` and `dark` force the corresponding booking palette. `auto` and the legacy
  default follow `prefers-color-scheme` live. The loader's explicit `auto` allows both
  schemes on its iframe element. For a manual iframe on a host that fixes `color-scheme`,
  set `color-scheme: light dark` on that iframe in the host's stylesheet to follow the
  visitor's preference.
- An explicit accent must meet 4.5:1 contrast against the booking background, panel and
  muted panel. Its button text must also meet 4.5:1 contrast against the accent. The iframe
  checks each applicable scheme separately. In `auto` an accent can therefore apply in
  one scheme and fall back to the public brand in the other. Without public branding,
  fallback uses the Hourmere palette.
- `none`, `sm`, `md` and `lg` set the main and compact radius tokens to 0/0, 6/4, 10/6
  and 16/10 pixels respectively. The default is `md`. Some shapes, such as circular
  avatars, keep their own radius.
- `system` uses the Hourmere system stack. For `inherit-from-host`, the loader takes the
  first supported unquoted generic family in the computed stack of the inline container
  or popup opener and passes it in `hostFont`. Supported generics are `serif`,
  `sans-serif`, `monospace`, `cursive`, `fantasy` and `system-ui`. A manual iframe can
  provide one of those keywords in `hostFont` when using `inherit-from-host`. Without a
  usable generic, the widget uses a system font. Named families, fonts defined by the host,
  and font URLs are never transferred.

Unknown fields are ignored. An invalid value for a recognized option (including a
duplicate theme query parameter) emits a console warning and falls back to branding or
the default. The highest-priority supplied value is the one validated. A contrast
failure emits a warning for the affected scheme. Warnings identify fields and schemes
without echoing untrusted input.

## Isolation

The booking document resolves the theme into web app CSS custom properties. Its
stylesheet is served from Hourmere. Validated dynamic values are written via CSSOM by the
application under the existing `script-src` and `style-src` policy. The protocol introduces
no `<script>` or `<style>` blocks and no policy changes. The host stylesheet stays outside
the booking iframe, and the popup chrome remains in its shadow root. Theme options do not
change the embed origin allow list, iframe sandbox or existing message protocol.

See [website booking widgets](https://hourmere.com/docs/embedding#theme) for setup and
examples.
