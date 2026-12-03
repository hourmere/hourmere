import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import type { Locator, Page } from '@playwright/test'
import { parse } from 'yaml'
import { waitlistMessages } from '../../../apps/site/src/waitlist-client.ts'
import { handleWaitlist } from '../../../apps/site/worker/index.ts'
import { expect, test } from '../site-fixtures.ts'

// For local runs Playwright connects to the shared Chrome instead of starting a browser.
test.skip(
  !process.env.CI && !process.env.PW_TEST_CONNECT_WS_ENDPOINT,
  'Static-site rendering regression requires CI or the shared Chrome',
)

const legalPages = [
  { path: '/privacy', firstSection: '#scope' },
  { path: '/terms', firstSection: '#the-service' },
]

// Computed values of the built site before moving its styles to shared tokens.
const marketingTheme = {
  light: {
    background: 'rgb(255, 255, 255)',
    text: 'rgb(14, 16, 21)',
    link: 'rgb(31, 79, 216)',
    muted: 'rgb(71, 80, 102)',
    softBackground: 'rgb(234, 240, 253)',
    surface: 'rgb(255, 255, 255)',
    border: 'rgb(214, 222, 239)',
    hoverBackground: 'rgb(10, 30, 74)',
    hoverBorder: 'rgb(10, 30, 74)',
  },
  dark: {
    background: 'rgb(14, 16, 21)',
    text: 'rgb(233, 237, 247)',
    link: 'rgb(143, 174, 255)',
    muted: 'rgb(169, 179, 201)',
    softBackground: 'rgb(17, 26, 51)',
    surface: 'rgb(21, 28, 46)',
    border: 'rgb(40, 50, 82)',
    hoverBackground: 'rgb(31, 79, 216)',
    hoverBorder: 'rgb(143, 174, 255)',
  },
} as const

test('marketing keeps its system and stored theme colours, spacing, and shape', async ({
  page,
  siteOrigin,
}, testInfo) => {
  const body = page.locator('body')
  const primary = page.locator('.hero .btn-primary')
  const card = page.locator('#how-it-works .card').first()
  const preview = page.locator('.preview .booking')
  const narrow = testInfo.project.name === 'site-mobile'
  const selections = [
    { system: 'light', stored: null },
    { system: 'dark', stored: null },
    { system: 'dark', stored: 'light' },
    { system: 'light', stored: 'dark' },
  ] as const

  await open(page, siteOrigin, '/')
  for (const { system, stored } of selections) {
    await test.step(`system ${system}, theme ${stored ?? 'auto'}`, async () => {
      await page.emulateMedia({ colorScheme: system })
      if (stored) {
        await page.evaluate((theme) => localStorage.setItem('starlight-theme', theme), stored)
        await open(page, siteOrigin, '/')
      }
      const theme = stored ?? system
      const values = marketingTheme[theme]
      await expect(body).toHaveCSS('color-scheme', theme)
      await expect(body).toHaveCSS('background-color', values.background)
      await expect(body).toHaveCSS('color', values.text)
      await expect(body).toHaveCSS('font-size', '17px')
      await expect(page.locator('.hero-grid')).toHaveCSS('padding-left', narrow ? '16px' : '24px')
      await expect(page.locator('.hero .note a').first()).toHaveCSS('color', values.link)
      await expect(page.locator('.hero .lead').first()).toHaveCSS('color', values.muted)
      await expect(page.locator('#how-it-works')).toHaveCSS(
        'background-color',
        values.softBackground,
      )
      await expect(card).toHaveCSS('background-color', values.surface)
      await expect(card).toHaveCSS('border-top-color', values.border)
      await expect(card).toHaveCSS('border-radius', '14px')
      await expect(card).toHaveCSS('padding', '24px')
      await expect(preview).toHaveCSS('border-radius', '18px')
      await expect(preview.locator('.day.selected')).toHaveCSS('border-radius', '10px')
      await expect(page.locator('.closing .btn-light')).toHaveCSS(
        'background-color',
        'rgb(255, 255, 255)',
      )
      await expect(primary).toHaveCSS('background-color', 'rgb(31, 79, 216)')
      await expect(primary).toHaveCSS('color', 'rgb(255, 255, 255)')
      await expect(primary).toHaveCSS('gap', '8px')
      if (!narrow) {
        await primary.hover()
        await expect(primary).toHaveCSS('background-color', values.hoverBackground)
        await expect(primary).toHaveCSS('border-top-color', values.hoverBorder)
        await page.mouse.move(0, 0)
      }
    })
  }
})

test('legal pages keep their light print palette after selecting dark', async ({
  page,
  siteOrigin,
}) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.addInitScript(() => localStorage.setItem('starlight-theme', 'dark'))
  await open(page, siteOrigin, '/privacy')
  const body = page.locator('body')
  const callout = page.locator('.prose .callout').first()
  await expect(body).toHaveCSS('background-color', marketingTheme.dark.background)
  await expect(callout).toHaveCSS('background-color', 'rgb(22, 36, 74)')
  await page.emulateMedia({ media: 'print' })
  await expect(body).toHaveCSS('color-scheme', 'light')
  await expect(body).toHaveCSS('background-color', marketingTheme.light.background)
  await expect(body).toHaveCSS('color', marketingTheme.light.text)
  await expect(callout).toHaveCSS('background-color', 'rgb(234, 240, 253)')
  await expect(callout).toHaveCSS('border-left-width', '4px')
})

for (const theme of ['light', 'dark'] as const) {
  test(`Starlight keeps its ${theme} accents with the opposite system setting`, async ({
    page,
    siteOrigin,
  }) => {
    await page.emulateMedia({ colorScheme: theme === 'light' ? 'dark' : 'light' })
    await page.addInitScript((stored) => localStorage.setItem('starlight-theme', stored), theme)
    await open(page, siteOrigin, '/docs')
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
    const accents = await page.evaluate(() => {
      const probe = document.createElement('span')
      document.body.append(probe)
      const colors = ['--sl-color-accent-low', '--sl-color-accent', '--sl-color-accent-high'].map(
        (name) => {
          probe.style.color = `var(${name})`
          return getComputedStyle(probe).color
        },
      )
      probe.remove()
      return colors
    })
    expect(accents).toEqual(
      theme === 'light'
        ? ['rgb(234, 240, 253)', 'rgb(31, 79, 216)', 'rgb(10, 30, 74)']
        : ['rgb(22, 36, 74)', 'rgb(91, 130, 240)', 'rgb(195, 210, 251)'],
    )
  })
}

for (const { path } of legalPages) {
  test(`${path} preserves its default legal layout sizes`, async ({
    page,
    siteOrigin,
  }, testInfo) => {
    await open(page, siteOrigin, path)
    const article = page.locator('article.legal')
    const narrow = testInfo.project.name === 'site-mobile'
    await expect(page.locator('html')).toHaveCSS('font-size', '16px')
    await expect(article).toHaveCSS('width', narrow ? '360px' : '800px')
    await expect(article).toHaveCSS('padding-block', '56px 80px')
    await expect(article.locator('h1')).toHaveCSS('font-size', narrow ? '34px' : '46px')
    await expect(article.locator('.eyebrow')).toHaveCSS('font-size', '14px')
    await expect(article.locator('.effective').first()).toHaveCSS('font-size', '17px')
    await expect(article.locator('.callout').first()).toHaveCSS('padding', '16px 20px')
    await expect(article.locator('.prose > h2').first()).toHaveCSS('font-size', '26px')
    await expect(article.locator('.toc ol')).toHaveCSS('column-width', '240px')
    await expect(article.locator('.back-to-contents a').first()).toHaveCSS('min-height', '44px')
  })
}

// Set Chrome's default for this page, including rem media queries, in the shared browser too.
const largeTextTest = test.extend({
  page: async ({ page }, use) => {
    const session = await page.context().newCDPSession(page)
    try {
      await session.send('Page.setFontSizes', { fontSizes: { standard: 32 } })
      await use(page)
    } finally {
      await session.detach()
    }
  },
})

test('documentation preserves default title, text and footer sizes', async ({
  page,
  siteOrigin,
}, testInfo) => {
  await open(page, siteOrigin, '/docs/comparison')
  const narrow = testInfo.project.name === 'site-mobile'
  await expectDocumentationSizing(page, 1, narrow)
})

async function expectDocumentationSizing(page: Page, scale: number, narrow: boolean) {
  const footer = page.locator('.site-links')
  await expect(page.locator('html')).toHaveCSS('font-size', `${16 * scale}px`)
  await expect(page.locator('h1#_top')).toHaveCSS('font-size', `${(narrow ? 35 : 42) * scale}px`)
  await expect(page.locator('.last-verified')).toHaveCSS('font-size', `${14 * scale}px`)
  await expect(page.locator('.sl-markdown-content > p').first()).toHaveCSS(
    'font-size',
    `${16 * scale}px`,
  )
  await expect(footer).toHaveCSS('font-size', `${14 * scale}px`)
  await expect(footer).toHaveCSS('gap', `${8 * scale}px ${20 * scale}px`)
  await expect(footer).toHaveCSS('margin-top', `${32 * scale}px`)
  await expect(footer).toHaveCSS('padding-top', `${16 * scale}px`)
  await expect(footer).toHaveCSS('border-top-width', '1px')
  await expect(footer.getByRole('link', { name: 'Privacy Policy' })).toHaveCSS(
    'min-height',
    `${44 * scale}px`,
  )
}

largeTextTest(
  'documentation header reflows at 544px with 200% text',
  async ({ page, siteOrigin }) => {
    await page.setViewportSize({ width: 545, height: 1000 })
    await open(page, siteOrigin, '/docs/comparison')
    const header = page.locator('.page > header')
    const bar = header.locator('.header')
    await expect(bar).toHaveCSS('display', 'flex')
    await assertSiteBoxesFit(header, ['.site-title span'], 545)

    await page.setViewportSize({ width: 544, height: 1000 })
    await expect(bar).toHaveCSS('display', 'grid')
    await assertSiteBoxesFit(header, ['.site-title span'], 544)
  },
)

for (const [layoutTest, scale] of [
  [test, 1],
  [largeTextTest, 2],
] as const) {
  layoutTest(
    `documentation navigation reflows at a ${500 * scale}px screen height`,
    async ({ page, siteOrigin }, testInfo) => {
      const narrow = testInfo.project.name === 'site-mobile'
      const width = (narrow ? 360 : 1280) * scale
      const height = 500 * scale
      await page.setViewportSize({ width, height: height + 1 })
      await open(page, siteOrigin, '/docs/comparison')
      await expect(page.locator('html')).toHaveCSS('font-size', `${16 * scale}px`)

      const mobileNav = page.locator('mobile-starlight-toc nav')
      const dropdown = mobileNav.locator('.dropdown')
      const desktopNav = page.locator('.right-sidebar')
      if (narrow) {
        await expect(mobileNav).toHaveCSS('position', 'fixed')
        await expect(dropdown).not.toHaveCSS('max-height', 'none')
      } else {
        await expect(desktopNav).toHaveCSS('position', 'fixed')
        await expect(desktopNav).toHaveCSS('padding-top', `${64 * scale}px`)
        await expect(desktopNav).toHaveCSS('overflow-y', 'auto')
      }

      await page.setViewportSize({ width, height })
      await expect(page.locator('.main-frame')).toHaveCSS(
        'padding-top',
        `${(narrow ? 56 : 64) * scale}px`,
      )
      if (narrow) {
        await expect(mobileNav).toHaveCSS('position', 'static')
        const summary = mobileNav.locator('summary')
        await summary.press('Enter')
        await expect(dropdown).toBeVisible()
        await expect(dropdown).toHaveCSS('max-height', 'none')
        const firstSection = '#deployment-and-ownership'
        await dropdown.getByRole('link', { name: 'Deployment and ownership' }).click()
        await expect(page).toHaveURL(`${siteOrigin}/docs/comparison${firstSection}`)
        await expect(page.locator(firstSection)).toBeInViewport()
        await expect(dropdown).toBeHidden()
      } else {
        await expect(desktopNav).toHaveCSS('position', 'static')
        await expect(desktopNav).toHaveCSS('padding-top', '0px')
        await expect(desktopNav).toHaveCSS('overflow-y', 'visible')
      }
    },
  )

  layoutTest(
    `documentation tables stack at ${624 * scale}px of content width`,
    async ({ page, siteOrigin }) => {
      // Below the sidebar breakpoint the content panel contributes 1rem on either side.
      const width = 656 * scale
      await page.setViewportSize({ width: width + 1, height: 1200 })
      await open(page, siteOrigin, '/docs/configuration')
      const content = page.locator('.sl-markdown-content')
      const table = content.getByRole('table').first()
      const row = table.locator('tbody tr').first()
      const prose = table.locator('td[data-cell="prose"]').first()
      const code = content.locator('td[data-cell="code"]').first()
      await expect(content).toHaveCSS('width', `${624 * scale + 1}px`)
      await expect(row).toHaveCSS('display', 'table-row')
      await expect(prose).toHaveCSS('min-width', `${240 * scale}px`)
      await expect(code).toHaveCSS('min-width', `${176 * scale}px`)
      await expect(table).toHaveCSS('overflow-x', 'auto')

      await page.setViewportSize({ width, height: 1200 })
      await expect(content).toHaveCSS('width', `${624 * scale}px`)
      await expect(row).toHaveCSS('display', 'block')
      await expect(row).toHaveCSS('padding', `${12 * scale}px ${16 * scale}px`)
      await expect(row).toHaveCSS('border-radius', `${8 * scale}px`)
      await expect(row).toHaveCSS('border-top-width', '1px')

      // A narrower card drops the minimum column sizes so its text can fit.
      await page.setViewportSize({ width: 308 * scale + 1, height: 1200 })
      await expect(content).toHaveCSS('width', `${276 * scale + 1}px`)
      await expect(prose).toHaveCSS('min-width', `${240 * scale}px`)
      await expect(code).toHaveCSS('min-width', `${176 * scale}px`)
      await page.setViewportSize({ width: 308 * scale, height: 1200 })
      await expect(content).toHaveCSS('width', `${276 * scale}px`)
      await expect(prose).toHaveCSS('min-width', '0px')
      await expect(code).toHaveCSS('min-width', '0px')
    },
  )
}

test('shared site components preserve their default sizes', async ({
  page,
  siteOrigin,
}, testInfo) => {
  await open(page, siteOrigin, '/')
  const narrow = testInfo.project.name === 'site-mobile'
  const header = page.locator('.site-header')
  const bar = header.locator('.bar')
  const features = page.locator('#features')
  const card = features.locator('.card').first()
  const footer = page.locator('.site-footer')
  const button = page.locator('.hero .btn').last()

  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await expect(page.locator('body')).toHaveCSS('font-size', '17px')
  await expect(bar).toHaveCSS('width', narrow ? '360px' : '1120px')
  await expect(bar).toHaveCSS('padding-inline', narrow ? '16px' : '24px')
  await expect(bar).toHaveCSS('min-height', '68px')
  await expect(header.locator('.mark:visible')).toHaveCSS('width', '30px')
  await expect(header.locator('.word')).toHaveCSS('font-size', '20.4px')
  await expect(header.getByRole('link', { name: 'Docs' })).toHaveCSS('min-height', '44px')
  await expect(header.locator('.github svg')).toHaveCSS('width', '20px')
  await expect(button).toHaveCSS('min-height', '46px')
  await expect(button).toHaveCSS('padding', '10px 20px')
  await expect(features).toHaveCSS('padding-block', '72px')
  await expect(features.locator('h2')).toHaveCSS('font-size', narrow ? '28px' : '38px')
  await expect(features.locator('.section-intro')).toHaveCSS('max-width', '680px')
  await expect(features.locator('.grid')).toHaveCSS('gap', '20px')
  await expect(card).toHaveCSS('padding', '24px')
  await expect(card.locator('h3')).toHaveCSS('font-size', '19px')
  await expect(footer).toHaveCSS('padding-block', '48px 32px')
  await expect(footer.locator('.mark:visible')).toHaveCSS('width', '28px')
  await expect(footer.locator('.columns')).toHaveCSS('gap', '32px')
  await expect(footer.getByRole('link', { name: 'Privacy Policy' })).toHaveCSS('min-height', '44px')

  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to content' })
  await expect(skip).toBeFocused()
  await expect(skip).toHaveCSS('outline-width', '3px')
  await expect(skip).toHaveCSS('outline-offset', '2px')
})

test('shared site breakpoints preserve navigation, gutters and footer columns', async ({
  page,
  siteOrigin,
}) => {
  await open(page, siteOrigin, '/')
  const header = page.locator('.site-header')
  const sectionLink = header.getByRole('link', { name: 'Features' })
  const about = page.locator('.site-footer .about')
  await page.setViewportSize({ width: 719, height: 844 })
  await expect(header.locator('.bar')).toHaveCSS('padding-inline', '16px')
  await page.setViewportSize({ width: 720, height: 844 })
  await expect(header.locator('.bar')).toHaveCSS('padding-inline', '24px')
  await page.setViewportSize({ width: 760, height: 844 })
  await expect(sectionLink).toBeHidden()
  await expect(header.locator('.github span')).toBeHidden()
  await page.setViewportSize({ width: 761, height: 844 })
  await expect(sectionLink).toBeVisible()
  await expect(header.locator('.github span')).toBeVisible()
  await page.setViewportSize({ width: 959, height: 844 })
  await expect(about).toHaveCSS('grid-column', '1 / -1')
  await page.setViewportSize({ width: 960, height: 844 })
  await expect(about).toHaveCSS('grid-column', 'auto')
})

test('homepage hero and steps preserve their default sizes and breakpoint', async ({
  page,
  siteOrigin,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await open(page, siteOrigin, '/')
  const hero = page.locator('.hero')
  const heroGrid = hero.locator('.hero-grid')
  const heading = hero.getByRole('heading')
  const lead = hero.locator('.lead').first()
  const note = hero.locator('.note')
  const steps = page.locator('#how-it-works .steps')
  const stepNumber = steps.locator('.step-number').first()

  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await expect(hero).toHaveCSS('padding-block', '64px 72px')
  await expect(hero.locator('.status')).toHaveCSS('font-size', '14px')
  await expect(hero.locator('.status-dot')).toHaveCSS('width', '9px')
  await expect(heading).toHaveCSS('font-size', '36px')
  await expect(lead).toHaveCSS('font-size', '18px')
  await expect(lead).toHaveCSS('max-width', '640px')
  await expect(hero.locator('.cta-row')).toHaveCSS('gap', '12px')
  await expect(hero.locator('.cta-row')).toHaveCSS('margin-top', '28px')
  await expect(note).toHaveCSS('font-size', '15px')
  await expect(note).toHaveCSS('max-width', '560px')
  await expect(steps).toHaveCSS('grid-template-columns', '288px')
  await expect(steps).toHaveCSS('gap', '20px')
  await expect(stepNumber).toHaveCSS('width', '36px')
  await expect(stepNumber).toHaveCSS('height', '36px')
  if (testInfo.project.name === 'site-mobile') {
    await expect(note.getByRole('link', { name: 'Join the waitlist' })).toHaveCSS(
      'min-height',
      '44px',
    )
  }

  await page.setViewportSize({ width: 850, height: 844 })
  await expect(heading).toHaveCSS('font-size', '51px')
  await expect(lead).toHaveCSS('font-size', '18.7px')
  await page.setViewportSize({ width: 959, height: 844 })
  await expect(heading).toHaveCSS('font-size', '52px')
  await expect(lead).toHaveCSS('font-size', '20px')
  await expect(heroGrid).toHaveCSS('gap', '48px')
  await expect(heroGrid).toHaveCSS('grid-template-columns', '911px')
  await page.setViewportSize({ width: 960, height: 844 })
  await expect(heroGrid).toHaveCSS('gap', '64px')
  await expect(heroGrid).toHaveCSS('grid-template-columns', /^\S+px \S+px$/)
})

test('the remaining homepage sections preserve sizes and reflow at the default text size', async ({
  page,
  siteOrigin,
}, testInfo) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await open(page, siteOrigin, '/')
  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await assertHomepageSectionSizing(page, 1)
  if (testInfo.project.name === 'site-mobile') {
    await expect(page.locator('.closing [data-waitlist-link]')).toHaveCSS('min-height', '44px')
  }

  const pricing = page.locator('.plans')
  const agents = page.locator('#agents .split')
  const selfHost = page.locator('#self-host .two')
  await expectGridColumns(pricing, 2)
  await page.setViewportSize({ width: 319, height: 844 })
  await expectGridColumns(pricing, 1)
  // Two 340px cards, a 20px gap and two 24px gutters take 748px.
  await page.setViewportSize({ width: 747, height: 844 })
  await expectGridColumns(selfHost, 1)
  await page.setViewportSize({ width: 748, height: 844 })
  await expectGridColumns(selfHost, 2)
  await page.setViewportSize({ width: 899, height: 844 })
  await expectGridColumns(agents, 1)
  await page.setViewportSize({ width: 900, height: 844 })
  await expectGridColumns(agents, 2)
  await expect(agents).toHaveCSS('gap', '56px')
  await page.setViewportSize({ width: 959, height: 844 })
  await expectGridColumns(pricing, 2)
  await page.setViewportSize({ width: 960, height: 844 })
  await expectGridColumns(pricing, 4)
  await expect(pricing).toHaveCSS('gap', '20px')
  await expect(pricing.locator('.plan').first()).toHaveCSS('padding', '24px')
})

const waitlistForms = ['#cloud-waitlist', '#pricing-waitlist', '#faq-waitlist'] as const
const waitlistRows = [
  ':scope > form > :is(label, .waitlist-fields, .waitlist-consent, .waitlist-feedback)',
  '.waitlist-fields > *',
  '.waitlist-status:is([data-state], :target)',
]

test('the waitlist forms preserve their default sizes', async ({ page, siteOrigin }, testInfo) => {
  await open(page, siteOrigin, '/')
  await page.locator('#faq summary').filter({ hasText: 'When will Hourmere Cloud' }).click()
  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  for (const selector of waitlistForms) {
    await assertWaitlistSizing(page.locator(selector), 1, testInfo.project.name === 'site-mobile')
  }
})

async function assertWaitlistSizing(waitlist: Locator, scale: number, coarse: boolean) {
  const sizes = [
    ['', 'margin-top', 24],
    ['', 'scroll-margin-top', 24],
    ['form > label', 'margin-bottom', 6],
    ['.waitlist-fields', 'gap', 10],
    ['input[type=email]', 'flex-basis', 220],
    ['input[type=email]', 'font-size', 16],
    ['input[type=email]', 'min-height', 46],
    ['input[type=email]', 'padding-block', 10],
    ['input[type=email]', 'padding-inline', 12],
    ['input[type=email]', 'border-radius', 10],
    ['button', 'min-height', 46],
    ['.waitlist-consent', 'font-size', 14],
    ['.waitlist-consent', 'margin-top', 12],
    ['.waitlist-feedback', 'font-size', 16],
    ['.waitlist-feedback', 'margin-top', 12],
    ['.waitlist-status', 'scroll-margin-top', 24],
  ] as const
  for (const [selector, property, size] of sizes) {
    const element = selector ? waitlist.locator(selector) : waitlist
    await expect(element).toHaveCSS(property, `${size * scale}px`)
  }
  await expect(waitlist.locator('input[type=email]')).toHaveCSS('border-width', '2px')
  await expect(waitlist.locator('.waitlist-trap')).toHaveCSS('width', '1px')
  await expect(waitlist.locator('.waitlist-trap')).toHaveCSS('height', '1px')
  if (coarse) {
    await expect(waitlist.getByRole('link', { name: 'privacy policy' })).toHaveCSS(
      'min-height',
      `${44 * scale}px`,
    )
  }
}

for (const scheme of ['light', 'dark'] as const) {
  largeTextTest(
    `waitlist forms and feedback fit at 320px and 200% text in ${scheme}`,
    async ({ page, siteOrigin }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 320, height: 844 })
      await open(page, siteOrigin, '/')
      await page.locator('#faq summary').filter({ hasText: 'When will Hourmere Cloud' }).click()
      await expect(page.locator('html')).toHaveCSS('font-size', '32px')
      await expect(page.locator('html')).toHaveCSS('color-scheme', scheme)
      for (const selector of waitlistForms) {
        const waitlist = page.locator(selector)
        await assertWaitlistSizing(waitlist, 2, testInfo.project.name === 'site-mobile')
        await expect(waitlist.locator('[data-waitlist-status]')).toBeHidden()
        await assertSiteBoxesFit(waitlist, waitlistRows)
      }

      const waitlist = page.locator('#cloud-waitlist')
      const email = waitlist.getByRole('textbox', { name: 'Email address' })
      const submit = waitlist.getByRole('button', { name: 'Join the Cloud waitlist' })
      const status = waitlist.locator('[data-waitlist-status]')
      const feedbackHeight = await waitlist
        .locator('.waitlist-feedback')
        .evaluate((element) => getComputedStyle(element).height)
      await page.locator('.hero [data-waitlist-link]').first().click()
      await expect(email).toBeFocused()

      for (const [code, message] of [
        [400, waitlistMessages.invalid],
        [429, waitlistMessages.rateLimited],
        [503, waitlistMessages.unavailable],
        [200, waitlistMessages.success],
      ] as const) {
        await test.step(message, async () => {
          const allowReply = Promise.withResolvers<void>()
          await page.route(
            `${siteOrigin}/api/waitlist`,
            async (route) => {
              await allowReply.promise
              await route.fulfill({ status: code, json: { message } })
            },
            { times: 1 },
          )
          try {
            await email.fill('person@example.com')
            await email.press('Enter')
            await expect(status).toBeVisible()
            await expect(status).toHaveText(waitlistMessages.pending)
            await expect(submit).toBeDisabled()
            await assertSiteBoxesFit(waitlist, waitlistRows)
          } finally {
            allowReply.resolve()
          }

          await expect(status).toHaveText(message)
          await expect(status).toBeFocused()
          await expect(status).toHaveCSS('outline-width', '6px')
          await expect(submit).toBeEnabled()
          await expect(waitlist.locator('.waitlist-feedback')).toHaveCSS('height', feedbackHeight)
          await assertSiteBoxesFit(waitlist, waitlistRows)
        })
      }
    },
  )
}

test.describe('waitlist without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('the Worker error page preserves its default sizes', async ({ page, siteOrigin }) => {
    await page.emulateMedia({ colorScheme: 'light' })
    await openWaitlistError(page, siteOrigin)
    await assertWaitlistError(page, siteOrigin, 'light', 1)
  })

  for (const scheme of ['light', 'dark'] as const) {
    largeTextTest(
      `the Worker error page fits at 320px and 200% text in ${scheme}`,
      async ({ page, siteOrigin }) => {
        await page.emulateMedia({ colorScheme: scheme })
        await page.setViewportSize({ width: 320, height: 844 })
        await openWaitlistError(page, siteOrigin)
        await assertSiteBoxesFit(page.locator('main'), [':scope > *', 'a'])
        await assertWaitlistError(page, siteOrigin, scheme, 2)

        await open(page, siteOrigin, '/?waitlist=success#cloud-waitlist-success')
        const waitlist = page.locator('#cloud-waitlist')
        await expect(waitlist.getByRole('status')).toHaveText(waitlistMessages.success)
        await expect(waitlist.getByRole('status')).toBeVisible()
        await assertSiteBoxesFit(waitlist, waitlistRows)
      },
    )
  }
})

async function openWaitlistError(page: Page, siteOrigin: string) {
  const endpoint = `${siteOrigin}/api/waitlist`
  await page.route(endpoint, async (route) => {
    const request = route.request()
    const response = await handleWaitlist(
      new Request(request.url(), {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData(),
      }),
      {
        WAITLIST_DEVELOPMENT: 'true',
        ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
        WAITLIST_RATE_LIMITER: { limit: async () => ({ success: false }) },
        WAITLIST_DB: {
          prepare: () => {
            throw new Error('The rate-limited submission must not reach the database')
          },
        },
      },
    )
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    })
  })
  await open(page, siteOrigin, '/#cloud-waitlist')
  const waitlist = page.locator('#cloud-waitlist')
  await waitlist.getByRole('textbox', { name: 'Email address' }).fill('person@example.com')
  const failure = page.waitForResponse(endpoint)
  await waitlist.getByRole('button', { name: 'Join the Cloud waitlist' }).click()
  expect((await failure).status()).toBe(429)
}

async function assertWaitlistError(
  page: Page,
  siteOrigin: string,
  scheme: 'light' | 'dark',
  scale: number,
) {
  await expect(page.locator('html')).toHaveCSS('font-size', `${16 * scale}px`)
  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    marketingTheme[scheme].background,
  )
  await expect(page.getByRole('heading')).toHaveCSS('font-size', `${32 * scale}px`)
  await expect(page.getByRole('alert')).toHaveText(waitlistMessages.rateLimited)
  const link = page.getByRole('link', { name: 'Return to the waitlist form' })
  await expect(link).toHaveCSS('min-height', `${44 * scale}px`)
  await expect(link).toHaveCSS('color', marketingTheme[scheme].link)
  await page.keyboard.press('Tab')
  await expect(link).toBeFocused()
  await expect(link).toHaveCSS('outline-width', `${3 * scale}px`)
  await expect(link).toHaveCSS('outline-offset', `${2 * scale}px`)
  await page.keyboard.press('Enter')
  await expect(page).toHaveURL(`${siteOrigin}/#cloud-waitlist`)
  await expect(
    page.locator('#cloud-waitlist').getByRole('textbox', { name: 'Email address' }),
  ).toBeVisible()
}

async function assertSiteBoxesFit(container: Locator, groups: string[], width = 320) {
  const layout = await container.evaluate((element, selectors) => {
    const root = document.documentElement
    const clipped: string[] = []
    const overlapping: string[] = []
    const label = (box: Element) => box.textContent?.trim() || box.tagName
    for (const selector of selectors) {
      const boxes = [...element.querySelectorAll(selector)]
      for (const [index, box] of boxes.entries()) {
        const bounds = box.getBoundingClientRect()
        const parent = box.parentElement?.getBoundingClientRect() ?? element.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(box)
        const { overflowY } = getComputedStyle(box)
        if (
          bounds.left < parent.left - 1 ||
          bounds.right > parent.right + 1 ||
          bounds.left < -1 ||
          bounds.right > root.clientWidth + 1 ||
          // A single-line email input scrolls its value inside the control as users type.
          (!(box instanceof HTMLInputElement) && box.scrollWidth > box.clientWidth + 1) ||
          (['hidden', 'clip'].includes(overflowY) && box.scrollHeight > box.clientHeight + 1) ||
          [...text.getClientRects()].some(
            (rect) =>
              rect.width > 0 && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1),
          )
        ) {
          clipped.push(label(box))
        }
        for (const sibling of boxes.slice(index + 1)) {
          const other = sibling.getBoundingClientRect()
          if (
            bounds.left < other.right - 1 &&
            bounds.right > other.left + 1 &&
            bounds.top < other.bottom - 1 &&
            bounds.bottom > other.top + 1
          ) {
            overlapping.push(`${label(box)} / ${label(sibling)}`)
          }
        }
      }
    }
    return {
      viewport: root.clientWidth,
      scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
      clipped,
      overlapping,
    }
  }, groups)
  expect(layout).toEqual({ viewport: width, scrollWidth: width, clipped: [], overlapping: [] })
}

async function assertHomepageSectionSizing(page: Page, scale: number) {
  const sizes = [
    ['#agents .split', 'gap', 32],
    ['.agent-card h3', 'margin-bottom', 14],
    ['.checklist', 'gap', 10],
    ['.checklist li', 'padding-left', 30],
    ['.container.narrow h2', 'max-width', 820],
    ['.data-list', 'margin-bottom', 28],
    ['#self-host .small', 'font-size', 15],
    ['#self-host .small', 'margin-top', 14],
    ['.plans', 'gap', 12],
    ['.plan', 'padding', 24],
    ['.plan .price', 'font-size', 34],
    ['.plan .price', 'margin-top', 4],
    ['.plan .price', 'margin-bottom', 10],
    ['.plan .price span', 'font-size', 15],
    ['.faq summary', 'font-size', 18],
    ['.faq summary', 'padding-block', 18],
    ['.closing', 'padding-block', 64],
    ['.closing h2', 'font-size', 26],
    ['.closing-inner', 'row-gap', 16],
    ['.closing-inner', 'column-gap', 32],
    ['.closing .cta-row', 'gap', 12],
  ] as const
  for (const [selector, property, size] of sizes) {
    await expect(page.locator(selector).first()).toHaveCSS(property, `${size * scale}px`)
  }
  await expect(page.locator('.faq')).toHaveCSS('border-top-width', '1px')
  await expect(page.locator('.faq details').first()).toHaveCSS('border-bottom-width', '1px')
  const markers = await page.locator('.checklist li').evaluateAll((items) =>
    items.map((item) => {
      const marker = getComputedStyle(item, '::before')
      return {
        content: marker.content,
        position: marker.position,
        left: marker.left,
        width: marker.width,
        height: marker.height,
      }
    }),
  )
  expect(markers.length).toBeGreaterThan(0)
  for (const marker of markers) {
    expect(marker).toEqual({
      content: '""',
      position: 'absolute',
      left: `${2 * scale}px`,
      width: `${16 * scale}px`,
      height: `${16 * scale}px`,
    })
  }
}

test('the custom 404 and embed test page preserve their default sizes', async ({
  page,
  siteOrigin,
}, testInfo) => {
  const narrow = testInfo.project.name === 'site-mobile'
  await open(page, siteOrigin, '/404')
  const error = page.locator('.not-found')
  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await expect(error).toHaveCSS('padding-block', '96px 120px')
  await expect(error.locator('h1')).toHaveCSS('font-size', narrow ? '32px' : '44px')
  await expect(error.locator('h1')).toHaveCSS('margin-bottom', '12px')
  await expect(error.locator('p:not(.eyebrow)')).toHaveCSS('margin-bottom', '28px')
  await expect(error.locator('.links')).toHaveCSS('gap', '12px')

  await openEmbedTest(page, siteOrigin)
  const embed = page.locator('main')
  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await expect(embed).toHaveCSS('padding', '32px 16px 64px')
  await expect(embed).toHaveCSS('max-width', '960px')
  await expect(embed.locator('h1')).toHaveCSS('font-size', narrow ? '28px' : '40px')
  await expect(embed.locator('section').first()).toHaveCSS('margin-block', '32px')
  await expect(embed.getByRole('button')).toHaveCSS('padding', '12px 20px')
  await expect(embed.locator('[data-hourmere-inline]')).toHaveCSS('height', '720px')
})

for (const scheme of ['light', 'dark'] as const) {
  largeTextTest(
    `the custom 404 fits at 320px with 200% text in ${scheme} mode`,
    async ({ page, siteOrigin }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 320, height: 844 })
      await open(page, siteOrigin, '/404')
      const error = page.locator('.not-found')
      await expect(page.locator('html')).toHaveCSS('font-size', '32px')
      await expect(page.locator('body')).toHaveCSS(
        'background-color',
        marketingTheme[scheme].background,
      )
      await expect(error).toHaveCSS('padding-block', '192px 240px')
      await expect(error.locator('h1')).toHaveCSS('font-size', '64px')
      await expect(error.locator('h1')).toHaveCSS('margin-bottom', '24px')
      await expect(error.locator('p:not(.eyebrow)')).toHaveCSS('margin-bottom', '56px')
      await expect(error.locator('.links')).toHaveCSS('gap', '24px')
      await expect(error.getByRole('link', { name: 'Go to the homepage' })).toHaveAttribute(
        'href',
        '/',
      )
      await expect(error.getByRole('link', { name: 'Browse documentation' })).toHaveAttribute(
        'href',
        '/docs',
      )
      await assertSiteBoxesFit(error, ['h1, p, .links a'])
    },
  )

  largeTextTest(
    `the embed test page fits at 320px with 200% text in ${scheme} mode`,
    async ({ page, siteOrigin }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 320, height: 844 })
      await openEmbedTest(page, siteOrigin)
      const embed = page.locator('main')
      await expect(page.locator('html')).toHaveCSS('font-size', '32px')
      await expect(page.locator('html')).toHaveCSS('color-scheme', 'light dark')
      await expect(embed).toHaveCSS('padding', '64px 32px 128px')
      await expect(embed).toHaveCSS('max-width', '1920px')
      await expect(embed.locator('h1')).toHaveCSS('font-size', '56px')
      await expect(embed.locator('section').first()).toHaveCSS('margin-block', '64px')
      await expect(embed.getByRole('button')).toHaveCSS('padding', '24px 40px')
      await expect(embed.getByRole('button')).toBeDisabled()
      await expect(embed.getByRole('status')).toHaveText(/Booking widget could not load/)
      await expect(embed.locator('[data-hourmere-inline]')).toHaveCSS('height', '720px')
      await assertSiteBoxesFit(embed, ['h1, h2, p, button, [data-hourmere-inline]'])
    },
  )
}

async function openEmbedTest(page: Page, siteOrigin: string) {
  // Exercise the standalone host's fallback without loading the live booking widget.
  await page.route('https://app.hourmere.com/hourmere-embed.js', (route) =>
    route.abort('blockedbyclient'),
  )
  await open(page, siteOrigin, '/embed-test/')
}

test('the booking illustration preserves its default sizes and columns', async ({
  page,
  siteOrigin,
}, testInfo) => {
  if (testInfo.project.name === 'site-mobile') {
    await page.setViewportSize({ width: 320, height: 844 })
  }
  await open(page, siteOrigin, '/')
  const preview = page.locator('.preview')

  await expect(page.locator('html')).toHaveCSS('font-size', '16px')
  await expect(preview.getByRole('img', { name: /^Example booking page:/ })).toBeVisible()
  await assertBookingPreviewSizing(preview, 1)
  await assertBookingPreviewColumns(preview, 5, 3)
})

async function assertBookingPreviewSizing(preview: Locator, scale: number) {
  const sizes = [
    ['', 'max-width', 440],
    ['.booking', 'padding', 22],
    ['.booking', 'border-radius', 18],
    ['.head', 'gap', 14],
    ['.head', 'padding-bottom', 16],
    ['.avatar', 'width', 44],
    ['.avatar', 'height', 44],
    ['.avatar', 'font-size', 15],
    ['.host', 'font-size', 14],
    ['.event', 'font-size', 19],
    ['.meta', 'font-size', 14],
    ['.days', 'gap', 6],
    ['.day-name', 'font-size', 13],
    ['.day-date', 'font-size', 17],
    ['.day.selected', 'border-radius', 10],
    ['.times', 'gap', 8],
    ['.time', 'font-size', 15],
    ['.time', 'padding-block', 9],
    ['.tz', 'font-size', 13],
    ['.dot', 'width', 8],
    ['.dot', 'height', 8],
    ['figcaption', 'font-size', 13],
    ['figcaption', 'margin-top', 10],
  ] as const
  for (const [selector, property, size] of sizes) {
    const element = selector ? preview.locator(selector).first() : preview
    await expect(element).toHaveCSS(property, `${size * scale}px`)
  }
  await expect(preview.locator('.booking')).toHaveCSS('border-width', '1px')
}

async function assertBookingPreviewColumns(
  preview: Locator,
  dayColumns: number,
  timeColumns: number,
) {
  for (const [grid, columns] of [
    ['.days', dayColumns],
    ['.times', timeColumns],
  ] as const) {
    await expectGridColumns(preview.locator(grid), columns)
  }
}

async function expectGridColumns(grid: Locator, columns: number) {
  await expect(grid).toHaveCSS(
    'grid-template-columns',
    new RegExp(`^(?:\\S+px ){${columns - 1}}\\S+px$`),
  )
}

async function assertBookingPreviewLabels(preview: Locator) {
  for (const [selector, count] of [
    ['.day-name', 5],
    ['.day-date', 5],
    ['.time', 6],
  ] as const) {
    const labels = preview.locator(selector)
    await expect(labels).toHaveCount(count)
    const splitLabels = await labels.evaluateAll((elements) =>
      elements.flatMap((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        const lines = [...range.getClientRects()].filter((rect) => rect.width > 0)
        return lines.length === 1 ? [] : [element.textContent]
      }),
    )
    expect(splitLabels, 'Weekdays, dates and times each fit on one line').toEqual([])
  }
}

for (const scheme of ['light', 'dark'] as const) {
  largeTextTest(
    `homepage and shared components fit at 320px at 200% browser text size in ${scheme} mode`,
    async ({ page, siteOrigin }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 320, height: 844 })
      await open(page, siteOrigin, '/')
      const header = page.locator('.site-header')
      const footer = page.locator('.site-footer')
      const features = page.locator('#features')
      const grid = features.locator('.grid')
      const hero = page.locator('.hero')
      const heroGrid = hero.locator('.hero-grid')
      const note = hero.locator('.note')
      const button = hero.locator('.btn').last()
      const preview = hero.locator('.preview')
      const steps = page.locator('#how-it-works .steps')
      const stepNumber = steps.locator('.step-number').first()

      await expect(page.locator('html')).toHaveCSS('font-size', '32px')
      await expect(page.locator('html')).toHaveCSS('color-scheme', scheme)
      await expect(page.locator('body')).toHaveCSS('font-size', '34px')
      await expect(header.getByRole('link', { name: 'Features' })).toBeHidden()
      for (const name of ['Docs', 'Pricing', 'GitHub']) {
        const link = header.getByRole('link', { name })
        await expect(link).toBeVisible()
        await expect(link).toHaveCSS('min-height', '88px')
      }
      await expect(header.locator('.github svg')).toHaveCSS('width', '40px')
      await expect(button).toHaveCSS('font-size', '32px')
      await expect(button).toHaveCSS('min-height', '92px')
      await expect(hero).toHaveCSS('padding-block', '128px 144px')
      await expect(hero.getByRole('heading')).toHaveCSS('font-size', '72px')
      await expect(hero.locator('.status')).toHaveCSS('font-size', '28px')
      await expect(hero.locator('.status-dot')).toHaveCSS('width', '18px')
      await expect(hero.locator('.status-dot')).toHaveCSS('height', '18px')
      await expect(hero.locator('.lead').first()).toHaveCSS('font-size', '36px')
      await expect(hero.locator('.cta-row')).toHaveCSS('gap', '24px')
      await expect(hero.locator('.cta-row')).toHaveCSS('margin-top', '56px')
      await expect(note).toHaveCSS('font-size', '30px')
      await assertBookingPreviewSizing(preview, 2)
      await assertBookingPreviewColumns(preview, 2, 1)
      await assertBookingPreviewLabels(preview)
      if (testInfo.project.name === 'site-mobile') {
        await expect(note.getByRole('link', { name: 'Join the waitlist' })).toHaveCSS(
          'min-height',
          '88px',
        )
      }
      await expect(steps).toHaveCSS('grid-template-columns', '256px')
      await expect(steps).toHaveCSS('gap', '40px')
      await expect(stepNumber).toHaveCSS('width', '72px')
      await expect(stepNumber).toHaveCSS('height', '72px')
      await expect(features.locator('h2')).toHaveCSS('font-size', '56px')
      await expect(grid).toHaveCSS('grid-template-columns', '256px')
      await expect(grid.locator('.card').first()).toHaveCSS('padding', '48px')
      await assertHomepageSectionSizing(page, 2)
      const pricing = page.locator('.plans')
      const agents = page.locator('#agents .split')
      const selfHost = page.locator('#self-host .two')
      await expectGridColumns(pricing, 1)
      await expectGridColumns(agents, 1)
      await expectGridColumns(selfHost, 1)
      if (testInfo.project.name === 'site-mobile') {
        await expect(page.locator('.closing [data-waitlist-link]')).toHaveCSS('min-height', '88px')
      }
      await expect(footer.locator('.columns')).toHaveCSS('grid-template-columns', '256px')
      await expect(footer.getByRole('link', { name: 'Privacy Policy' })).toHaveCSS(
        'min-height',
        '88px',
      )

      for (const [chrome, defaultSize, wordSize] of [
        [header, 30, '40.8px'],
        [footer, 28, '38.08px'],
      ] as const) {
        const mark = chrome.locator(`.mark-${scheme}`)
        const word = chrome.locator('.word')
        await expect(mark).toBeVisible()
        await expect(chrome.locator(`.mark-${scheme === 'light' ? 'dark' : 'light'}`)).toBeHidden()
        await expect(word).toHaveCSS('font-size', wordSize)
        const [markBox, wordBox] = await Promise.all([mark.boundingBox(), word.boundingBox()])
        if (!markBox || !wordBox) throw new Error('The brand mark and wordmark must both render')
        expect(markBox.width).toBeGreaterThan(defaultSize)
        expect(markBox.height).toBe(markBox.width)
        expect(
          Math.abs(markBox.y + markBox.height / 2 - (wordBox.y + wordBox.height / 2)),
        ).toBeLessThan(1)
      }

      await page.keyboard.press('Tab')
      const skip = page.getByRole('link', { name: 'Skip to content' })
      await expect(skip).toBeFocused()
      await expect(skip).toBeInViewport({ ratio: 1 })
      await expect(skip).toHaveCSS('outline-style', 'solid')
      await expect(skip).toHaveCSS('outline-width', '6px')
      await expect(skip).toHaveCSS('outline-offset', '4px')
      await page.keyboard.press('Enter')
      await expect(page).toHaveURL(`${siteOrigin}/#main`)
      await page.keyboard.press('Tab')
      await expect(page.locator('main :focus')).toHaveCount(1)
      await button.focus()
      await expect(button).toHaveCSS('outline-style', 'solid')
      await expect(button).toHaveCSS('outline-width', '6px')

      const questions = page.locator('.faq summary')
      await expect(questions).toHaveCount(6)
      for (const question of await questions.all()) {
        await expect(question).toHaveCSS('display', 'list-item')
        await expect(question).toHaveCSS('list-style-type', 'disclosure-closed')
        await question.click()
        await expect(question).toHaveCSS('list-style-type', 'disclosure-open')
      }
      await expect(page.locator('.faq details[open]')).toHaveCount(6)
      await expect(page.locator('.faq details > p').first()).toHaveCSS('margin-bottom', '36px')
      const questionLines = await questions
        .filter({ hasText: 'What can an AI assistant do with Hourmere?' })
        .evaluate((question) => {
          const range = document.createRange()
          range.selectNodeContents(question)
          return range.getClientRects().length
        })
      expect(questionLines, 'Long FAQ labels wrap beside the disclosure marker').toBeGreaterThan(1)
      const priceLines = await pricing.locator('.price').evaluateAll((prices) =>
        prices.map((price) => {
          const amount = [...price.childNodes].find(
            (node) => node.nodeType === Node.TEXT_NODE && node.textContent?.trim(),
          )
          if (!amount) return 0
          const range = document.createRange()
          range.selectNodeContents(amount)
          return [...range.getClientRects()].filter((rect) => rect.width > 0).length
        }),
      )
      expect(priceLines, 'Each plan price fits on one line').toEqual([1, 1, 1, 1])
      await assertMarketingLayout(page, 320)
      // At 32px defaults the gutters, card padding and border take 154px combined.
      for (const [width, days, times] of [
        [449, 3, 2],
        [450, 3, 3],
        [561, 4, 3],
        [562, 5, 3],
      ] as const) {
        await page.setViewportSize({ width, height: 844 })
        await assertBookingPreviewColumns(preview, days, times)
        await assertBookingPreviewLabels(preview)
      }
      // At an intermediate width, the enlarged track minimum still fits only one card.
      await page.setViewportSize({ width: 800, height: 844 })
      await expect(grid).toHaveCSS('grid-template-columns', '736px')
      await expect(steps).toHaveCSS('grid-template-columns', '736px')
      await expect(header.getByRole('link', { name: 'Features' })).toBeHidden()
      await expect(footer.locator('.about')).toHaveCSS('grid-column', '1 / -1')
      await expect(header.locator(`.mark-${scheme}`)).toHaveCSS('width', '60px')
      await expect(footer.locator(`.mark-${scheme}`)).toHaveCSS('width', '56px')

      for (const [width, layout, columns] of [
        [639, pricing, 1],
        [640, pricing, 2],
        [1495, selfHost, 1],
        [1496, selfHost, 2],
        [1799, agents, 1],
        [1800, agents, 2],
      ] as const) {
        await page.setViewportSize({ width, height: 844 })
        await expectGridColumns(layout, columns)
      }
      await expect(agents).toHaveCSS('gap', '112px')
      await page.setViewportSize({ width: 1919, height: 844 })
      await expect(heroGrid).toHaveCSS('gap', '96px')
      await expect(heroGrid).toHaveCSS('grid-template-columns', '1823px')
      await expectGridColumns(pricing, 2)
      await page.setViewportSize({ width: 1920, height: 844 })
      await expect(heroGrid).toHaveCSS('gap', '128px')
      await expect(heroGrid).toHaveCSS('grid-template-columns', /^\S+px \S+px$/)
      await assertBookingPreviewColumns(preview, 5, 3)
      await expectGridColumns(pricing, 4)
      await expect(pricing).toHaveCSS('gap', '40px')
      await expect(pricing.locator('.plan').first()).toHaveCSS('padding', '48px')

      const override = scheme === 'light' ? 'dark' : 'light'
      await page.evaluate((theme) => localStorage.setItem('starlight-theme', theme), override)
      await page.reload()
      await expect(page.locator('html')).toHaveCSS('color-scheme', override)
      await expect(header.locator(`.mark-${override}`)).toBeVisible()
      await expect(footer.locator(`.mark-${scheme}`)).toBeHidden()
    },
  )
}

async function assertMarketingLayout(page: Page, width: number) {
  const layout = await page.evaluate(() => {
    const clipped: string[] = []
    const overlapping: string[] = []
    const root = document.documentElement
    const groups = document.querySelectorAll(
      [
        '.site-header :is(.bar, nav ul)',
        '.hero-grid, .hero-grid > :first-child, .hero .cta-row',
        '.preview, .booking, .booking :is(.head, .head > span:last-child, .days, .day, .times)',
        '#how-it-works :is(.container, .steps, .card), #features .grid',
        '#agents :is(.split, .split > div), .checklist, #calendar-data .container',
        '#self-host :is(.two, .card), #pricing :is(.plans, .plan)',
        '#faq :is(.faq, details), .closing :is(.closing-inner, .cta-row)',
        '.site-footer :is(.columns, ul)',
      ].join(', '),
    )
    for (const group of groups) {
      const bounds = group.getBoundingClientRect()
      const checkVertical =
        group.closest('.preview, #agents, #calendar-data, #self-host, #pricing, #faq, .closing') !==
        null
      const boxes = [...group.children].filter((child) => child.getClientRects().length > 0)
      for (const [index, box] of boxes.entries()) {
        const a = box.getBoundingClientRect()
        if (
          a.left < bounds.left - 1 ||
          a.right > bounds.right + 1 ||
          a.right > root.clientWidth + 1 ||
          (checkVertical && (a.top < bounds.top - 1 || a.bottom > bounds.bottom + 1))
        ) {
          clipped.push(box.textContent?.trim().slice(0, 60) ?? box.tagName)
        }
        for (const sibling of boxes.slice(index + 1)) {
          const b = sibling.getBoundingClientRect()
          if (
            a.left < b.right - 1 &&
            b.left < a.right - 1 &&
            a.top < b.bottom - 1 &&
            b.top < a.bottom - 1
          ) {
            overlapping.push(`${box.textContent?.trim()} / ${sibling.textContent?.trim()}`)
          }
        }
      }
    }

    const textBoxes = document.querySelectorAll(
      [
        '.site-header :is(.word, nav a), .hero :is(.status, h1, .lead, .note, .note a, .btn)',
        '.preview :is(.avatar, .host, .event, .meta, .day-name, .day-date, .time, .tz, figcaption)',
        '#how-it-works :is(h2, h3, p, .step-number), #features :is(h2, h3, p)',
        ':is(#agents, #calendar-data, #self-host, #pricing) :is(h2, h3, p, li):not(.waitlist *)',
        '#faq :is(h2, summary, details > p), .closing :is(h2, .btn)',
        '.site-footer :is(.word, a, h2, p)',
      ].join(', '),
    )
    for (const box of textBoxes) {
      const bounds = box.getBoundingClientRect()
      let marker = box.querySelector('.dot')?.getBoundingClientRect()
      if (box.matches('.checklist li')) {
        const style = getComputedStyle(box, '::before')
        marker = new DOMRect(
          bounds.left + Number.parseFloat(style.left),
          bounds.top + Number.parseFloat(style.top),
          Number.parseFloat(style.width),
          Number.parseFloat(style.height),
        )
      }
      const { overflowX, overflowY } = getComputedStyle(box)
      if (
        (['hidden', 'clip'].includes(overflowX) && box.scrollWidth > box.clientWidth + 1) ||
        (['hidden', 'clip'].includes(overflowY) && box.scrollHeight > box.clientHeight + 1)
      ) {
        clipped.push(box.textContent?.trim().slice(0, 60) ?? box.tagName)
      }
      const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!node.textContent?.trim()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && (rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
            clipped.push(node.textContent.trim())
          }
          if (
            marker &&
            rect.left < marker.right - 1 &&
            rect.right > marker.left + 1 &&
            rect.top < marker.bottom - 1 &&
            rect.bottom > marker.top + 1
          ) {
            overlapping.push(`Marker / ${node.textContent.trim()}`)
          }
        }
      }
    }
    return {
      viewport: root.clientWidth,
      scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
      clipped,
      overlapping,
    }
  })
  expect(layout).toEqual({ viewport: width, scrollWidth: width, clipped: [], overlapping: [] })
}

const legalLayouts = legalPages.flatMap((legal) =>
  (['light', 'dark'] as const).map((scheme) => ({ ...legal, scheme })),
)
for (const { path, firstSection, scheme } of legalLayouts) {
  largeTextTest(`${path} fits 320px at 200% text (${scheme})`, async ({ page, siteOrigin }) => {
    await page.emulateMedia({ colorScheme: scheme })
    await page.setViewportSize({ width: 320, height: 844 })
    await open(page, siteOrigin, path)
    const article = page.locator('article.legal')
    const contents = article.getByRole('navigation', { name: 'Contents' })
    const returnLink = article.locator('.back-to-contents a').first()
    await expect(page.locator('html')).toHaveCSS('font-size', '32px')
    await expect(page.locator('html')).toHaveCSS('color-scheme', scheme)
    await expect(article.locator('h1')).toHaveCSS('font-size', '68px')
    await expect(article.locator('.eyebrow')).toHaveCSS('font-size', '28px')
    await expect(article.locator('.effective').first()).toHaveCSS('font-size', '34px')
    await expect(article.locator('.prose > h2').first()).toHaveCSS('font-size', '52px')
    await expect(contents.getByRole('heading')).toHaveCSS('font-size', '32px')
    await expect(returnLink).toHaveCSS('font-size', '30px')
    await expect(returnLink).toHaveCSS('min-height', '88px')

    const layout = await article.evaluate((element) => {
      const root = document.documentElement
      const blocks = [...element.querySelectorAll('h1, h2, h3, p, li')]
      // Inline glyph bounds can extend vertically beyond a heading's line box. Check
      // vertical clipping only where an overflow rule would actually hide content.
      const clipped = [element, ...element.querySelectorAll('*')]
        .filter((box) => {
          const { overflowX, overflowY } = getComputedStyle(box)
          return (
            (['hidden', 'clip'].includes(overflowX) && box.scrollWidth > box.clientWidth + 1) ||
            (['hidden', 'clip'].includes(overflowY) && box.scrollHeight > box.clientHeight + 1)
          )
        })
        .map((box) => box.textContent?.trim().slice(0, 60) ?? box.tagName)
      const overlapping: string[] = []
      let previousBottom = 0
      for (const block of blocks) {
        const bounds = block.getBoundingClientRect()
        const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          if (!node.textContent?.trim()) continue
          if (node.parentElement?.closest('h1, h2, h3, p, li') !== block) continue
          const range = document.createRange()
          range.selectNodeContents(node)
          for (const rect of range.getClientRects()) {
            if (!rect.width) continue
            if (rect.left < bounds.left - 1 || rect.right > bounds.right + 1) {
              clipped.push(node.textContent.trim().slice(0, 60))
            }
          }
        }
        if (bounds.top < previousBottom - 1) {
          overlapping.push(block.textContent?.trim().slice(0, 60) ?? block.tagName)
        }
        // A parent list item can contain another checked block.
        if (!block.querySelector('h1, h2, h3, p, li')) {
          previousBottom = Math.max(previousBottom, bounds.bottom)
        }
      }
      return {
        viewport: root.clientWidth,
        scrollWidth: Math.max(root.scrollWidth, document.body.scrollWidth),
        clipped,
        overlapping,
      }
    })
    expect(layout).toEqual({ viewport: 320, scrollWidth: 320, clipped: [], overlapping: [] })

    await contents.getByRole('link').first().click()
    await expect(page).toHaveURL(new URL(path + firstSection, siteOrigin).href)
    await expect(article.locator(firstSection)).toBeInViewport()
    await returnLink.click()
    await expect(page).toHaveURL(new URL(`${path}#contents`, siteOrigin).href)
    await expect(contents.getByRole('heading')).toBeInViewport()
  })
}

// Every published documentation page whose Markdown holds a table. The route drops the
// extension, and index.md is the /docs landing page.
function pagesWithTables() {
  const directory = fileURLToPath(
    new URL('../../../apps/site/src/content/docs/docs/', import.meta.url),
  )
  return readdirSync(directory)
    .filter((file) => file.endsWith('.md'))
    .filter((file) => {
      const source = readFileSync(directory + file, 'utf8')
      const frontmatter = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? ''
      return parse(frontmatter)?.draft !== true && /^\|[\s:-]*-[\s:|-]*\|\s*$/m.test(source)
    })
    .map((file) => (file === 'index.md' ? '/docs' : `/docs/${file.slice(0, -3)}`))
    .sort()
}

// Minimum column widths by cell kind, in CSS pixels; see apps/site/src/styles/starlight.css.
const minimum = { code: 11 * 16, prose: 15 * 16, card: 16 * 16 }

async function tableLayout(page: Page) {
  return page.evaluate((minimum) => {
    const pixels = (value: number) => Math.round(value)
    function lineCount(rects: Iterable<DOMRect>) {
      const tops: number[] = []
      for (const rect of rects) {
        if (rect.width <= 0 || rect.height <= 0) continue
        if (!tops.some((top) => Math.abs(top - rect.top) < 4)) tops.push(rect.top)
      }
      return tops.length
    }
    function textNodes(element: Element) {
      const nodes: Text[] = []
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node.textContent ?? '').trim()) nodes.push(node as Text)
      }
      return nodes
    }
    // Rendered lines of an element, counted from its text so inline code boxes do not count.
    function lines(element: Element) {
      const rects: DOMRect[] = []
      for (const node of textNodes(element)) {
        const range = document.createRange()
        range.selectNodeContents(node)
        rects.push(...range.getClientRects())
      }
      return lineCount(rects)
    }
    // Letter or digit runs rendered across several line boxes: a break inside a word.
    // Punctuation, spaces and the build-time <wbr> points are legitimate boundaries.
    function brokenWords(element: Element) {
      const broken: string[] = []
      for (const node of textNodes(element)) {
        for (const match of (node.textContent ?? '').matchAll(/[\p{L}\p{N}]+/gu)) {
          const range = document.createRange()
          range.setStart(node, match.index)
          range.setEnd(node, match.index + match[0].length)
          if (lineCount(range.getClientRects()) > 1) broken.push(match[0])
        }
      }
      return broken
    }
    const content = document.querySelector('.sl-markdown-content')
    if (!content) throw new Error('No documentation content')
    const contentWidth = content.getBoundingClientRect().width
    const tables = [...content.querySelectorAll('table')]
    const firstRow = tables[0]?.querySelector('tbody tr')
    const cards = firstRow ? getComputedStyle(firstRow).display === 'block' : false
    const cells = [...content.querySelectorAll('tbody td')]
    const kinds = cells.map((cell) => cell.getAttribute('data-cell'))
    let clippedHeaders = 0
    let visibleHeaders = 0
    const narrowColumns: string[] = []
    const label = (cell: Element) =>
      `${cell.getAttribute('data-label')}: ${(cell.textContent ?? '').trim().slice(0, 40)}`
    for (const table of tables) {
      const head = table.querySelector('thead')
      if (head) {
        const bounds = head.getBoundingClientRect()
        const style = getComputedStyle(head)
        if (style.position === 'absolute' && style.clipPath === 'inset(50%)') {
          if (bounds.width <= 1 && bounds.height <= 1) clippedHeaders++
        } else if (bounds.width > 1 && bounds.height > 1 && style.visibility === 'visible') {
          visibleHeaders++
        }
      }
      for (const row of table.querySelectorAll('tbody tr')) {
        for (const cell of row.children) {
          const kind = cell.getAttribute('data-cell')
          const width = cell.getBoundingClientRect().width
          const floor = cards
            ? minimum.card
            : kind === 'prose'
              ? minimum.prose
              : kind === 'code'
                ? minimum.code
                : 0
          if (width + 1 < floor) narrowColumns.push(`${label(cell)} (${pixels(width)}px)`)
        }
      }
    }
    return {
      cards,
      contentWidth: pixels(contentWidth),
      overflow:
        Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) -
        document.documentElement.clientWidth,
      tables: tables.length,
      cells: cells.length,
      unclassified: cells.filter(
        (_, index) => !['short', 'code', 'prose'].includes(kinds[index] ?? ''),
      ).length,
      unlabelled: cells.filter((cell) => !cell.getAttribute('data-label')).length,
      // Tables wider than their container clip the page; scrolling ones must say so.
      wideTables: tables.filter((table) => table.getBoundingClientRect().width > contentWidth + 1)
        .length,
      unscrollable: tables.filter(
        (table) =>
          table.scrollWidth > table.clientWidth + 1 && getComputedStyle(table).overflowX !== 'auto',
      ).length,
      scrollingTables: tables.filter((table) => table.scrollWidth > table.clientWidth + 1).length,
      clippedHeaders,
      visibleHeaders,
      missingLabels: cards
        ? cells.filter(
            (cell) =>
              !getComputedStyle(cell, '::before').content.includes(
                cell.getAttribute('data-label') ?? '\u0000',
              ),
          ).length
        : 0,
      brokenHeaderWords: [...content.querySelectorAll('th')].flatMap(brokenWords),
      brokenWords: cells.flatMap((cell) => brokenWords(cell)),
      wrappedShortValues: cells
        .filter((cell) => cell.getAttribute('data-cell') === 'short' && lines(cell) > 1)
        .map(label),
      crowdedCode: [...content.querySelectorAll('td[data-cell="code"] code')]
        .map((code) => ({ code: code.textContent, lines: lines(code) }))
        .filter(({ lines }) => lines > 3),
      overflowingCells: cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map(label),
      narrowColumns,
      tallestRow: pixels(
        Math.max(
          0,
          ...[...content.querySelectorAll('tbody tr')].map(
            (row) => row.getBoundingClientRect().height,
          ),
        ),
      ),
    }
  }, minimum)
}

type Layout = Awaited<ReturnType<typeof tableLayout>>

function assertTables(layout: Layout) {
  assertTableContainment(layout)
  expect(layout.brokenHeaderWords, 'Table headers never wrap inside a word').toEqual([])
  expect(layout.brokenWords, 'Prose and code never wrap inside a word').toEqual([])
  expect(layout.wrappedShortValues, 'Short values and identifiers stay on one line').toEqual([])
  expect(layout.crowdedCode, 'Long code wraps at a few separator points at most').toEqual([])
  expect(layout.narrowColumns, 'Columns keep their readable minimum width').toEqual([])
}

function assertTableContainment(layout: Layout) {
  expect(layout.tables, 'The page contains real documentation tables').toBeGreaterThan(0)
  expect(layout.cells, 'The table cells were measured').toBeGreaterThan(0)
  expect(layout.unclassified, 'Every cell carries its build-time kind').toBe(0)
  expect(layout.unlabelled, 'Every cell carries its column header').toBe(0)
  expect(layout.overflow, 'Documentation tables stay inside the page viewport').toBeLessThanOrEqual(
    1,
  )
  expect(layout.wideTables, 'Tables never exceed the content column').toBe(0)
  expect(layout.unscrollable, 'A table wider than its content scrolls horizontally').toBe(0)
  expect(layout.overflowingCells, 'Cell content never overflows its cell').toEqual([])
  if (layout.cards) {
    expect(layout.clippedHeaders, 'Stacked cards visually conceal the header row').toBe(
      layout.tables,
    )
    expect(layout.missingLabels, 'Every stacked cell shows its column header').toBe(0)
    expect(layout.scrollingTables, 'Stacked cards never scroll horizontally').toBe(0)
  } else {
    expect(layout.visibleHeaders, 'Table headers are visible').toBe(layout.tables)
  }
}

async function open(page: Page, siteOrigin: string, path: string) {
  const response = await page.goto(siteOrigin + path)
  expect(response?.status(), 'The built documentation route exists').toBe(200)
  await page.evaluate(() => document.fonts.ready)
}

const pages = pagesWithTables()

test('the documentation pages with tables are known', () => {
  expect(pages).toEqual(
    expect.arrayContaining([
      '/docs/comparison',
      '/docs/configuration',
      '/docs/mcp',
      '/docs/zoom-connections',
    ]),
  )
})

for (const path of pages) {
  test(`${path} tables read well`, async ({ page, siteOrigin }, testInfo) => {
    await open(page, siteOrigin, path)
    const layout = await tableLayout(page)
    // The 360px project stacks rows as cards; the desktop project keeps the table grid.
    expect(layout.cards, 'Narrow screens stack rows; wide screens keep the grid').toBe(
      testInfo.project.name === 'site-mobile',
    )
    assertTables(layout)
  })
}

test('the configuration tables stack at 1200px and preserve the URL breakpoints', async ({
  page,
  siteOrigin,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'site-desktop', 'Desktop viewport coverage')
  await page.setViewportSize({ width: 1200, height: 1000 })
  await open(page, siteOrigin, '/docs/configuration')

  const layout = await tableLayout(page)
  expect(layout.cards, 'The documentation column between both sidebars uses cards').toBe(true)
  assertTables(layout)

  const url = 'postgres://hourmere@db:5432/hourmere'
  const example = page.locator('td code').filter({ hasText: url })
  await expect(example).toHaveText(url)
  expect(
    await example
      .locator('wbr')
      .evaluateAll((breaks) => breaks.map((point) => point.previousSibling?.textContent)),
  ).toEqual(['postgres://', 'hourmere@db:5432/'])
})

for (const scheme of ['light', 'dark'] as const) {
  largeTextTest(
    `documentation fits at 320px with 200% text in ${scheme}`,
    async ({ page, siteOrigin }) => {
      await page.emulateMedia({ colorScheme: scheme })
      await page.setViewportSize({ width: 320, height: 844 })
      await open(page, siteOrigin, '/docs/comparison')
      await expect(page.locator('html')).toHaveAttribute('data-theme', scheme)
      await expectDocumentationSizing(page, 2, true)

      const header = page.locator('.page > header')
      const title = header.locator('.site-title')
      const search = header.getByRole('button', { name: 'Search' })
      const menu = page.locator('.sl-menu-button')
      await assertSiteBoxesFit(header, ['.site-title span'])
      const bounds = await Promise.all(
        [title, search, menu].map(async (control) => {
          await expect(control).toBeInViewport({ ratio: 1 })
          const box = await control.boundingBox()
          if (!box) throw new Error('The documentation header controls must render')
          return box
        }),
      )
      for (const [index, a] of bounds.entries()) {
        for (const b of bounds.slice(index + 1)) {
          expect(
            a.x < b.x + b.width - 1 &&
              b.x < a.x + a.width - 1 &&
              a.y < b.y + b.height - 1 &&
              b.y < a.y + a.height - 1,
            'The wordmark, search and menu have separate targets',
          ).toBe(false)
        }
      }

      const frame = page.locator('.main-frame')
      const nav = page.locator('mobile-starlight-toc nav')
      await expect(nav).toHaveCSS('position', 'static')
      const [headerBox, navBox] = await Promise.all([header.boundingBox(), nav.boundingBox()])
      if (!headerBox || !navBox) throw new Error('Documentation and page navigation must render')
      expect(
        navBox.y,
        'The documentation header clears the page navigation',
      ).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1)
      await search.click()
      const searchDialog = page.getByRole('dialog', { name: 'Search' })
      await expect(searchDialog).toBeVisible()
      await searchDialog.getByRole('button', { name: 'Cancel' }).click()
      await expect(searchDialog).toBeHidden()
      await menu.click()
      await expect(page.locator('#starlight__sidebar:popover-open')).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.locator('#starlight__sidebar')).toBeHidden()
      // A heading's permalink has a concealed label and an enlarged hit area in the gutter.
      const prose =
        '.sl-markdown-content > p, .sl-markdown-content .sl-heading-wrapper > :first-child'
      await assertSiteBoxesFit(frame, ['h1#_top, .last-verified', prose, '.site-links a'])
      await nav.locator('summary').click()
      await expect(nav.locator('.dropdown')).toBeVisible()
      await assertSiteBoxesFit(frame, ['mobile-starlight-toc :is(summary, .dropdown a)'])
      const layout = await tableLayout(page)
      expect(layout.cards).toBe(true)
      assertTableContainment(layout)

      await open(page, siteOrigin, '/docs/configuration')
      const configuration = await tableLayout(page)
      expect(configuration.cards).toBe(true)
      assertTableContainment(configuration)
      for (const kind of ['prose', 'code']) {
        await expect(page.locator(`td[data-cell="${kind}"]`).first()).toHaveCSS('min-width', '0px')
      }
      await assertTableIdentifierFits(page)

      await open(page, siteOrigin, '/docs/self-hosting')
      assertCopy(await copyLayout(page))
      await assertSiteBoxesFit(page.locator('.main-frame'), [prose, '.site-links a'])
    },
  )
}

test('at 320px the full identifier fits and table headers remain accessible', async ({
  page,
  siteOrigin,
}, testInfo) => {
  test.skip(testInfo.project.name !== 'site-mobile', 'Mobile viewport coverage')
  await page.setViewportSize({ width: 320, height: 844 })
  await open(page, siteOrigin, '/docs/configuration')

  const layout = await tableLayout(page)
  expect(layout.cards).toBe(true)
  expect(layout.clippedHeaders, 'Every header row is visually clipped').toBe(layout.tables)
  expect(layout.missingLabels).toBe(0)
  expect(layout.overflow).toBeLessThanOrEqual(1)
  expect(layout.scrollingTables).toBe(0)

  await assertTableIdentifierFits(page)
})

async function assertTableIdentifierFits(page: Page) {
  const identifier = 'MICROSOFT_CALENDAR_CLIENT_SECRET'
  const cell = page.locator('td[data-label="Variable"]').filter({ hasText: identifier })
  const table = page.getByRole('table').filter({ has: cell })
  await expect(table.getByRole('columnheader', { name: 'Variable', exact: true })).toHaveCount(1)
  const code = cell.locator('code')
  await expect(code).toHaveText(identifier)
  expect(
    await code.evaluate((element) => {
      const bounds = element.closest('td')?.getBoundingClientRect()
      if (!bounds) throw new Error('Missing identifier cell')
      const range = document.createRange()
      range.selectNodeContents(element)
      const lines = [...range.getClientRects()].filter((rect) => rect.width > 0)
      return (
        lines.length > 0 &&
        lines.every(
          (rect) =>
            rect.left >= bounds.left - 1 &&
            rect.right <= bounds.right + 1 &&
            rect.top >= bounds.top - 1 &&
            rect.bottom <= bounds.bottom + 1,
        )
      )
    }),
    'The identifier is readable inside its own cell',
  ).toBe(true)
}

test('table geometry assertions reject squeezed columns, wrapped words and page overflow', async ({
  page,
  siteOrigin,
}) => {
  await open(page, siteOrigin, '/docs/configuration')
  const baseline = await tableLayout(page)
  assertTables(baseline)
  const squeezed = await page.addStyleTag({
    // Reintroduce blanket wrapping and squeeze every cell, so each oracle has a deterministic
    // negative control independently of the font metrics. The stacked layout hides the
    // header row, so show it again for the header oracle.
    content: `
      .sl-markdown-content thead {
        position: static !important;
        clip-path: none !important;
        width: auto !important;
        height: auto !important;
        overflow: visible !important;
      }
      .sl-markdown-content :is(th, td),
      .sl-markdown-content td code {
        overflow-wrap: anywhere !important;
        white-space: normal !important;
        min-width: 0 !important;
        max-width: 5ch !important;
        width: 5ch !important;
        display: block !important;
      }
    `,
  })
  try {
    const wrapped = await tableLayout(page)
    expect(wrapped.brokenHeaderWords.length).toBeGreaterThan(0)
    expect(wrapped.brokenWords.length).toBeGreaterThan(0)
    expect(wrapped.wrappedShortValues.length).toBeGreaterThan(0)
    expect(wrapped.crowdedCode.length).toBeGreaterThan(0)
    expect(wrapped.narrowColumns.length).toBeGreaterThan(0)
    for (const [key, message] of [
      ['brokenHeaderWords', 'Table headers never wrap inside a word'],
      ['brokenWords', 'Prose and code never wrap inside a word'],
      ['wrappedShortValues', 'Short values and identifiers stay on one line'],
      ['crowdedCode', 'Long code wraps at a few separator points at most'],
      ['narrowColumns', 'Columns keep their readable minimum width'],
    ] as const) {
      expect(() => assertTables({ ...baseline, [key]: wrapped[key] })).toThrow(message)
    }
  } finally {
    await squeezed.evaluate((element) => element.parentNode?.removeChild(element))
  }
  const uncontained = await page.addStyleTag({
    content:
      '.sl-markdown-content table { width: 200vw !important; max-width: none !important; overflow: visible !important; }',
  })
  try {
    const overflow = await tableLayout(page)
    expect(() => assertTables(overflow)).toThrow(
      'Documentation tables stay inside the page viewport',
    )
  } finally {
    await uncontained.evaluate((element) => element.parentNode?.removeChild(element))
  }
  assertTables(await tableLayout(page))
})

async function copyLayout(page: Page) {
  return page.locator('.expressive-code .frame:has(.copy button)').evaluateAll((frames) =>
    frames.map((frame) => {
      const button = frame.querySelector('.copy button')
      const pre = frame.querySelector('pre')
      if (!button || !pre) return { overlapsCode: true, overlapsText: true }
      const buttonRect = button.getBoundingClientRect()
      const preRect = pre.getBoundingClientRect()
      const intersects = (rect: DOMRect) =>
        rect.left < buttonRect.right &&
        rect.right > buttonRect.left &&
        rect.top < buttonRect.bottom &&
        rect.bottom > buttonRect.top
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
      let overlapsText = false
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (!(node.textContent ?? '').trim()) continue
        const range = document.createRange()
        range.selectNodeContents(node)
        overlapsText ||= [...range.getClientRects()].some(intersects)
      }
      return { overlapsCode: intersects(preRect), overlapsText }
    }),
  )
}

function assertCopy(layout: Awaited<ReturnType<typeof copyLayout>>) {
  expect(layout.length, 'The self-hosting code blocks were measured').toBeGreaterThan(0)
  expect(
    layout.filter((block) => block.overlapsCode || block.overlapsText),
    'Touch copy buttons clear both the code area and its text',
  ).toEqual([])
}

test.describe('touch copy controls', () => {
  test.use({ hasTouch: true })

  test('self-hosting copy buttons leave every code block readable', async ({
    page,
    siteOrigin,
  }, testInfo) => {
    if (testInfo.project.name === 'site-mobile') {
      await page.setViewportSize({ width: 320, height: 844 })
    }
    await open(page, siteOrigin, '/docs/self-hosting')
    assertCopy(await copyLayout(page))
    const regression = await page.addStyleTag({
      // Reintroduce upstream's overlay position, including on unwrapped dotenv code.
      content: `
        .expressive-code .frame > .copy {
          position: absolute !important;
          inset: 0 0 auto auto !important;
          padding: 0 !important;
          margin: 0 !important;
        }
      `,
    })
    try {
      const overlapped = await copyLayout(page)
      expect(() => assertCopy(overlapped)).toThrow(
        'Touch copy buttons clear both the code area and its text',
      )
    } finally {
      await regression.evaluate((element) => element.parentNode?.removeChild(element))
    }
    assertCopy(await copyLayout(page))
  })
})
