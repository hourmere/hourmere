import { interfaceLanguages, registeredLocales } from '@hourmere/core/language'
import { describe, expect, it } from 'vitest'
import { shared as englishShared } from './catalogues/en/common/shared.ts'
import { shared as chineseShared } from './catalogues/zh-CN/common/shared.ts'
import { type Catalog, catalogueCoverage, registerCatalogues } from './catalogues.ts'
import { type MessageKey, translate, translateMessage } from './translate.ts'

const teamMessages = {
  'Team name': '团队名称',
  'Team public address': '团队公开地址',
  'This address is kept for a safe retry. Check the existing team before starting another creation.':
    '为安全重试，已保留此地址。再次创建其他团队前，请先核对已有团队。',
  'Enter a team name on one line, up to 200 characters.': '请输入单行团队名称，最多 200 个字符。',
  'Choose a name and public address for your team.': '为团队选择名称和公开地址。',
  'Use a name your teammates will recognize, up to 200 characters.':
    '使用团队成员熟悉的名称，最多 200 个字符。',
  'Team addresses are separate from personal handles.': '团队地址与个人用户名互相独立。',
  'Team booking URL preview': '团队预约网址预览',
  'Each team event gets its own address at the end of this URL. Creating a team does not publish a booking page.':
    '每个团队活动都会在此网址末尾使用独立的活动地址。创建团队不会发布预约页面。',
  'A team with this address is in your teams. Open it to continue.':
    '你的团队列表中已有使用此地址的团队。打开该团队以继续。',
  'No team was found at this address. You can try creating it again.':
    '未找到使用此地址的团队。你可以再次尝试创建。',
  'Creation could not be confirmed. Checking your teams before retrying…':
    '无法确认创建结果。正在检查团队列表，以便安全重试…',
  'Could not check your teams. Check team status before trying again.':
    '无法检查团队列表。请先检查团队状态，再尝试创建。',
  'Open team': '打开团队',
  'Check team status': '检查团队状态',
  'Creating team…': '正在创建团队…',
  'Create team': '创建团队',
  'Your role': '你的角色',
  'Last confirmed role': '上次确认的角色',
  Owner: '所有者',
  Admin: '管理员',
  Member: '成员',
  'Loading your team role…': '正在加载你的团队角色…',
  'Could not load your team role.': '无法加载你的团队角色。',
}

const groups = {
  common: import.meta.glob<Catalog>('./catalogues/*/common.ts', { eager: true, import: 'common' }),
  admin: import.meta.glob<Catalog>('./catalogues/*/admin.ts', { eager: true, import: 'admin' }),
  widget: import.meta.glob<Catalog>('./catalogues/*/widget.ts', { eager: true, import: 'widget' }),
}

const areaModules = {
  common: import.meta.glob<Record<string, Catalog>>('./catalogues/*/common/*.ts', { eager: true }),
  admin: import.meta.glob<Record<string, Catalog>>('./catalogues/*/admin/*.ts', { eager: true }),
}

function localeAreas(group: keyof typeof areaModules, locale: string) {
  const directory = `./catalogues/${locale}/${group}/`
  return Object.fromEntries(
    Object.entries(areaModules[group])
      .filter(([path]) => path.startsWith(directory))
      .map(([path, exports]) => [path.slice(directory.length), exports]),
  )
}

describe('catalogue areas', () => {
  for (const group of ['common', 'admin'] as const) {
    const englishAreas = localeAreas(group, 'en')
    for (const { code } of registeredLocales) {
      it(`assembles ${code}/${group} with the same areas and unique keys`, () => {
        const areas = localeAreas(group, code)
        expect(Object.keys(englishAreas).length).toBeGreaterThan(1)
        expect(Object.keys(areas).sort()).toEqual(Object.keys(englishAreas).sort())

        const messages = new Map<string, string>()
        const duplicates = new Set<string>()
        for (const [filename, exports] of Object.entries(areas)) {
          const [catalogue] = Object.values(exports)
          const [english] = Object.values(englishAreas[filename] ?? {})
          expect(Object.keys(exports), filename).toHaveLength(1)
          if (!catalogue || !english) throw new Error(`Missing catalogue in ${filename}`)
          expect(
            Object.keys(catalogue).filter((key) => !Object.hasOwn(english, key)),
            filename,
          ).toEqual([])
          for (const [key, message] of Object.entries(catalogue)) {
            if (messages.has(key)) duplicates.add(key)
            messages.set(key, message)
          }
        }
        expect([...duplicates], `Duplicate keys for ${code}/${group}`).toEqual([])
        const assembled = groups[group][`./catalogues/${code}/${group}.ts`]
        expect(assembled).toEqual(Object.fromEntries(messages))

        // The four public-only languages share the same partial admin coverage.
        const reference =
          group === 'admin' && !interfaceLanguages('admin').includes(code) ? 'de' : 'en'
        const expected = groups[group][`./catalogues/${reference}/${group}.ts`] ?? {}
        expect([...messages.keys()].sort()).toEqual(Object.keys(expected).sort())
      })
    }
  }
})

describe('catalogue coverage and interpolation', () => {
  it('keeps the location editor notice in lazy admin catalogues', () => {
    const key =
      '{0} location options are configured. Manage them through REST, MCP or CLI. Saving other fields keeps these options.'
    for (const { code } of registeredLocales) {
      expect(groups.common[`./catalogues/${code}/common.ts`], code).not.toHaveProperty(key)
      expect(groups.admin[`./catalogues/${code}/admin.ts`]?.[key], code).toBeTruthy()
    }
  })

  it('uses the existing Chinese register for collected phone numbers', () => {
    expect(groups.common['./catalogues/zh-CN/common.ts']?.['Your phone number']).toBe(
      '你的电话号码',
    )
  })

  it('translates location choice and phone collection in every public locale', () => {
    const keys = [
      'Meeting location',
      'Your phone number',
      'Choose one of the available locations.',
      'Enter + and 7–15 digits in total, including the country code. Spaces, parentheses, dots and hyphens are allowed.',
    ]
    for (const { code } of registeredLocales) {
      const catalogue = groups.common[`./catalogues/${code}/common.ts`]
      for (const key of keys) {
        expect(catalogue?.[key], `${code}: ${key}`).toBeTruthy()
        if (code !== 'en') expect(catalogue?.[key]).not.toBe(key)
      }
    }
  })
  it('translates suggested-time statuses in every public locale', () => {
    const keys = [
      'We could not use the time details in this link. Please choose a time.',
      'This meeting length is no longer offered. Please choose a time again.',
      'Checking the suggested time…',
      'The suggested time is selected. Review the details and confirm your booking.',
      'We could not check this time. Please try again.',
    ]
    for (const { code } of registeredLocales) {
      const catalogue = groups.common[`./catalogues/${code}/common.ts`]
      for (const key of keys) {
        expect(catalogue?.[key], `${code}: ${key}`).toBeTypeOf('string')
        if (code !== 'en') expect(catalogue?.[key], `${code}: ${key}`).not.toBe(key)
      }
    }
  })

  it('uses the proofread waitlist page keys in every public locale', () => {
    const expired = 'These suggestions have expired. Check the currently available times.'
    const waiting =
      'If you are still on the waitlist, you can keep waiting until your original deadline. No time is reserved.'
    for (const { code } of registeredLocales) {
      const catalogue = groups.common[`./catalogues/${code}/common.ts`]
      expect(catalogue?.[expired], code).toBeTypeOf('string')
      expect(catalogue?.[waiting], code).toBeTypeOf('string')
      expect(Object.keys(catalogue ?? {})).not.toContain(
        'These suggestions have expired. Check the current available times.',
      )
      expect(Object.keys(catalogue ?? {})).not.toContain(
        'If you are still on the waitlist, you can keep waiting until its original expiry. No time is reserved.',
      )
    }
    expect(groups.common['./catalogues/en/common.ts']?.[expired]).toBe(expired)
    expect(groups.common['./catalogues/en/common.ts']?.[waiting]).toBe(waiting)
    expect(groups.common['./catalogues/de/common.ts']?.[waiting]).toBe(
      'Wenn Sie noch auf der Warteliste stehen, können Sie dort bis zum ursprünglichen Ablaufdatum bleiben. Es wird kein Termin reserviert.',
    )
    expect(groups.common['./catalogues/zh-CN/common.ts']?.[waiting]).toBe(
      '如果你仍在候补名单中，可以继续等待，直至原定截止时间。我们不会为你预留时段。',
    )
  })

  for (const [locale, name] of [
    ['de', 'German'],
    ['fr', 'French'],
    ['es', 'Spanish'],
    ['pt-BR', 'Brazilian Portuguese'],
  ] as const)
    for (const group of ['common', 'widget'] as const) {
      it(`requires complete ${name} public ${group} messages`, () => {
        const english = groups[group][`./catalogues/en/${group}.ts`] ?? {}
        const translated = groups[group][`./catalogues/${locale}/${group}.ts`] ?? {}
        expect(Object.keys(english).length).toBeGreaterThan(0)
        expect(catalogueCoverage(english, translated).missing).toEqual([])
        expect(Object.keys(translated).sort()).toEqual(Object.keys(english).sort())
      })

      it(`preserves every ${name} public ${group} placeholder exactly`, () => {
        const english = groups[group][`./catalogues/en/${group}.ts`] ?? {}
        const translated = groups[group][`./catalogues/${locale}/${group}.ts`] ?? {}
        expect(catalogueCoverage(english, translated).malformed).toEqual([])
      })
    }

  for (const group of ['common', 'widget'] as const)
    it(`opens every Spanish public ${group} question and exclamation`, () => {
      const spanish = groups[group][`./catalogues/es/${group}.ts`] ?? {}
      for (const [key, translation] of Object.entries(spanish))
        for (const sentence of translation.match(/[^.!?]*[?!]/gu) ?? [])
          expect(sentence, key).toMatch(sentence.endsWith('?') ? /¿[^¿]*\?$/u : /¡[^¡]*!$/u)
    })

  for (const group of ['common', 'widget'] as const)
    it(`keeps French non-breaking punctuation in every public ${group} message`, () => {
      const french = groups[group][`./catalogues/fr/${group}.ts`] ?? {}
      for (const [key, translation] of Object.entries(french)) {
        expect(translation, key).not.toMatch(/(?:^|[^\u00a0\u202f])[:;?!]/u)
        expect(translation, key).not.toMatch(/«[^\u00a0\u202f]|[^\u00a0\u202f]»/u)
      }
    })

  it('falls back per missing German message while preserving interpolation', () => {
    registerCatalogues({
      './catalogues/en/common/booking.ts': { 'german.fixture': 'English fallback for {name}' },
    })
    const key = 'german.fixture' as MessageKey
    expect(translate('de', key, { name: 'Ada' })).toBe('English fallback for Ada')
    expect(translateMessage('de', { key, values: { name: 'Ada' } })).toBe(
      'English fallback for Ada',
    )
    expect(translate('de', 'Your details')).toBe('Ihre Angaben')
  })

  it('discovers the reviewed team-context guidance in both common catalogues', () => {
    const key = 'Your team context changed. Reload before making changes.'
    const chinese = '你的团队上下文已改变。请重新加载后再进行修改。'
    expect(englishShared[key]).toBe(key)
    expect(chineseShared[key]).toBe(chinese)
    expect(translate('en', key)).toBe(key)
    expect(translate('zh-CN', key)).toBe(chinese)
    expect(translateMessage('zh-CN', key)).toBe(chinese)
  })

  it('preserves team creation and role copy in the English and Chinese catalogues', () => {
    const english = groups.admin['./catalogues/en/admin.ts']
    const chinese = groups.admin['./catalogues/zh-CN/admin.ts']
    for (const [key, translation] of Object.entries(teamMessages)) {
      expect(english?.[key], key).toBe(key)
      expect(chinese?.[key], key).toBe(translation)
    }
  })

  it('preserves the reviewed Chinese sign-in request copy', () => {
    expect(groups.admin['./catalogues/zh-CN/admin.ts']).toMatchObject({
      'We received your sign-in link request for': '我们已收到此邮箱的登录链接请求：',
      '. If this address can sign in, check your inbox for a link. It works once and expires in a few minutes.':
        '。如果此邮箱可以登录，请检查收件箱中的登录链接。链接仅可使用一次，几分钟后过期。',
    })
  })

  for (const { code } of registeredLocales)
    it(`reports ${code} coverage and validates every translated placeholder`, () => {
      for (const [group, modules] of Object.entries(groups)) {
        const english = modules[`./catalogues/en/${group}.ts`] ?? {}
        expect(Object.keys(english).length).toBeGreaterThan(0)
        const translated = modules[`./catalogues/${code}/${group}.ts`] ?? {}
        const coverage = catalogueCoverage(english, translated)
        console.info(`${code}/${group}: ${coverage.translated}/${coverage.total} messages`)
        expect(coverage.malformed, `${code}/${group}: malformed placeholders`).toEqual([])
        if (code === 'en' || code === 'zh-CN') expect(coverage.missing).toEqual([])
        else if (coverage.missing.length)
          console.warn(`${code}/${group}: ${coverage.missing.length} messages fall back to English`)
      }
    })

  it('allows partial translations while rejecting missing, added and malformed placeholders', () => {
    const english = { greeting: 'Hello {name}', count: '{count} times', absent: 'English fallback' }
    expect(catalogueCoverage(english, { greeting: 'Welcome {name}' })).toEqual({
      total: 3,
      translated: 1,
      missing: ['count', 'absent'],
      malformed: [],
    })
    for (const greeting of [
      'Hello',
      'Hello {other}',
      'Hello {name} {name}',
      'Hello {name',
      'Hello {name} }',
    ])
      expect(catalogueCoverage(english, { greeting }).malformed).toEqual(['greeting'])
  })
})
