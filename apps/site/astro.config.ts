import { satteri } from '@astrojs/markdown-satteri'
import sitemap from '@astrojs/sitemap'
import starlight from '@astrojs/starlight'
import { defineConfig } from 'astro/config'
import docsTablesPlugin from './src/docs-tables.ts'
import { resolveLegalPublicationDate } from './src/privacy-publication.ts'
import { site } from './src/site.ts'
import { siteCopy } from './src/ui-copy.ts'

// Static site for hourmere.com. The homepage and legal pages are plain Astro pages in
// src/pages; Starlight serves documentation from src/content/docs.
export default defineConfig({
  site: 'https://hourmere.com',
  // Emit privacy.html rather than privacy/index.html, so /privacy is served without a
  // redirect (Google requires a static, non-redirecting privacy policy URL). Unlike 'file',
  // 'preserve' keeps Starlight's links free of ".html".
  build: { format: 'preserve' },
  trailingSlash: 'never',
  // Keep the zero-specificity scope Starlight used to configure for the whole site.
  scopedStyleStrategy: 'where',
  // Astro's HTML compression drops the space at a line break next to an inline element
  // ("the\n<a>" renders as "the<a>"), which glues words together in the legal pages.
  compressHTML: false,
  // Documentation tables are classified by cell content so the stylesheet can keep
  // identifiers whole, wrap long code at separators and stack rows on narrow screens.
  markdown: { processor: satteri({ hastPlugins: [docsTablesPlugin()] }) },
  integrations: [
    // Replace Starlight's default sitemap so the manual device-test page stays unlisted.
    sitemap({ filter: (page) => !/^\/embed-test(?:\/|$)/.test(new URL(page).pathname) }),
    {
      name: 'legal-publication-date',
      hooks: {
        'astro:build:start': () => {
          resolveLegalPublicationDate()
        },
      },
    },
    starlight({
      title: 'Hourmere',
      description: 'Open-source scheduling for people and AI agents.',
      logo: {
        light: './src/assets/brand/hourmere-mark.svg',
        dark: './src/assets/brand/hourmere-mark-white.svg',
        alt: '',
      },
      favicon: '/favicon.svg',
      expressiveCode: {
        defaultProps: {
          overridesByLang: {
            'bash,sh,shell,shellscript,zsh': { wrap: true, preserveIndent: true },
          },
        },
      },
      head: [
        {
          tag: 'link',
          attrs: { rel: 'icon', href: '/favicon-32.png', sizes: '32x32', type: 'image/png' },
        },
        { tag: 'link', attrs: { rel: 'apple-touch-icon', href: '/apple-touch-icon.png' } },
        { tag: 'link', attrs: { rel: 'manifest', href: '/site.webmanifest' } },
        { tag: 'meta', attrs: { property: 'og:image', content: site.socialImage.url } },
        {
          tag: 'meta',
          attrs: { property: 'og:image:width', content: String(site.socialImage.width) },
        },
        {
          tag: 'meta',
          attrs: { property: 'og:image:height', content: String(site.socialImage.height) },
        },
        { tag: 'meta', attrs: { property: 'og:image:alt', content: site.socialImage.alt } },
        { tag: 'meta', attrs: { name: 'twitter:card', content: 'summary_large_image' } },
        { tag: 'meta', attrs: { name: 'twitter:image', content: site.socialImage.url } },
        { tag: 'meta', attrs: { name: 'twitter:image:alt', content: site.socialImage.alt } },
      ],
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/hourmere/hourmere' }],
      sidebar: [
        {
          label: 'Get started',
          items: [
            { label: 'Overview', link: '/docs' },
            { label: 'Cloud plans', link: '/docs/cloud-plans' },
            { label: 'Self-hosting', link: '/docs/self-hosting' },
            { label: 'Configuration', link: '/docs/configuration' },
            { label: 'Cal.com / cal.diy import', link: '/docs/calcom-import' },
            { label: 'Install the app', link: '/docs/install-app' },
            { label: 'Delete an account or team', link: '/docs/account-deletion' },
            { label: 'Paid bookings (foundation)', link: '/docs/payments' },
            { label: 'Troubleshooting', link: '/docs/troubleshooting' },
          ],
        },
        {
          label: 'Scheduling',
          items: [
            { label: 'Event types', link: '/docs/event-types' },
            { label: 'Team public home', link: '/docs/team-public-home' },
            { label: 'Availability', link: '/docs/availability' },
            { label: 'Round-robin scheduling', link: '/docs/round-robin-scheduling' },
            { label: 'Collective scheduling', link: '/docs/collective-scheduling' },
            { label: 'Group events', link: '/docs/group-events' },
            { label: 'Recurring bookings', link: '/docs/recurring-bookings' },
            { label: 'Multiple meeting lengths', link: '/docs/multiple-durations' },
            { label: 'Meeting location choices', link: '/docs/location-choices' },
            { label: 'Booking limits', link: '/docs/booking-limits' },
            { label: 'Reschedule and cancel deadlines', link: '/docs/change-deadlines' },
            { label: 'One-time booking links', link: '/docs/one-time-links' },
            { label: 'Booking waitlists', link: '/docs/booking-waitlist' },
            { label: 'Departure booking handoff', link: '/docs/booking-handoffs' },
            { label: 'Routing forms', link: '/docs/routing-forms' },
            { label: 'Create and manage meeting polls', link: '/docs/meeting-polls' },
            { label: 'Voting in a meeting poll', link: '/docs/meeting-poll-voting' },
            { label: 'Share available times in email', link: '/docs/open-time-snippets' },
            { label: 'Troubleshoot availability', link: '/docs/availability-troubleshooting' },
            { label: 'Reminders and follow-ups', link: '/docs/reminders-and-follow-ups' },
            { label: 'Request another time', link: '/docs/request-reschedule' },
            { label: 'After-booking redirects', link: '/docs/after-booking' },
            { label: 'Marking no-shows', link: '/docs/no-shows' },
            { label: 'Booking page branding', link: '/docs/branding' },
            { label: 'Custom booking domains', link: '/docs/custom-domain-setup' },
            { label: 'Notifications', link: '/docs/notifications' },
            { label: 'Analytics', link: '/docs/analytics' },
            { label: 'Audit log', link: '/docs/audit-log' },
            { label: 'CSV booking export', link: '/docs/booking-export' },
            { label: 'Interface languages', link: '/docs/interface-languages' },
          ],
        },
        {
          label: 'Integrations',
          items: [
            { label: 'Google Calendar', link: '/docs/google-calendar' },
            { label: 'Microsoft Calendar', link: '/docs/microsoft-calendar' },
            { label: 'CalDAV', link: '/docs/caldav' },
            { label: 'Zoom accounts', link: '/docs/zoom-connections' },
            { label: 'Automatic Zoom', link: '/docs/automatic-zoom' },
            { label: 'Automatic Google Meet', link: '/docs/automatic-google-meet' },
            { label: 'Webhooks', link: '/docs/webhooks' },
            { label: 'Slack notifications', link: '/docs/slack' },
            { label: 'SMS provider foundation', link: '/docs/sms-provider' },
            { label: 'Make', link: '/docs/make' },
            { label: 'n8n', link: '/docs/n8n' },
            { label: 'Zapier', link: '/docs/zapier' },
            { label: 'Website widgets', link: '/docs/embedding' },
          ],
        },
        {
          label: 'Developers',
          items: [
            { label: 'REST quickstart', link: '/docs/rest' },
            { label: 'API keys', link: '/docs/api-keys' },
            { label: 'SCIM provisioning tokens', link: '/docs/scim' },
            { label: 'Single sign-on', link: '/docs/sso' },
            { label: 'API conventions', link: '/docs/api-conventions' },
            { label: 'MCP quickstart', link: '/docs/mcp' },
            { label: 'CLI', link: '/docs/cli' },
            { label: 'Routing forms for agents and integrations', link: '/docs/routing-forms-api' },
          ],
        },
        { label: 'Compare scheduling options', link: '/docs/comparison' },
        { label: siteCopy.en.home, link: '/' },
        { label: siteCopy.en.pricing, link: '/#pricing' },
      ],
      customCss: ['@fontsource-variable/manrope', './src/styles/starlight.css'],
      components: {
        Footer: './src/components/DocsFooter.astro',
        PageTitle: './src/components/DocsPageTitle.astro',
      },
      routeMiddleware: './src/route-data.ts',
      // The site has its own 404 page in src/pages.
      disable404Route: true,
      credits: false,
    }),
  ],
})
