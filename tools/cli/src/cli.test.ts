import { execFileSync } from 'node:child_process'
import { constants, readFileSync } from 'node:fs'
import { mkdtemp, open, readFile, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { expectKilled, guardCopy } from '../../../scripts/source-copy-guard.ts'
import { HELP, runCli } from './cli.ts'
import * as client from './client.ts'
import { CliError, callTool, endpoint, MAX_INPUT_BYTES } from './client.ts'

// Synthetic sentinels only. Assertions compare presence, so failure output cannot print capabilities.
const KEY = 'hm_cli_test_sentinel'
const TOKEN = 'synthetic_management_capability_sentinel_12'
const env = { HOURMERE_URL: 'https://hourmere.example', HOURMERE_API_KEY: KEY }
const response = (structuredContent: unknown = { ok: true }) =>
  Response.json({ jsonrpc: '2.0', id: 1, result: { structuredContent } })
const directories: string[] = []
const servers: Server[] = []
afterEach(async () => {
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
  )
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})
async function dir() {
  const path = await mkdtemp(join(tmpdir(), 'hourmere-cli-test-'))
  directories.push(path)
  return path
}
async function run(
  argv: string[],
  input?: unknown,
  overrides: {
    env?: NodeJS.ProcessEnv
    fetch?: typeof fetch
    raw?: string
    runner?: typeof runCli
  } = {},
) {
  let stdout = ''
  let stderr = ''
  const fetcher = overrides.fetch ?? vi.fn<typeof fetch>(async () => response())
  const code = await (overrides.runner ?? runCli)({
    argv,
    env: overrides.env ?? env,
    stdin: (async function* () {
      if (overrides.raw !== undefined) yield overrides.raw
      else if (input !== undefined) yield JSON.stringify(input)
    })(),
    stdout: (text) => {
      stdout += text
    },
    stderr: (text) => {
      stderr += text
    },
    fetch: fetcher,
  })
  expect((stdout + stderr).includes(KEY)).toBe(false)
  expect((stdout + stderr).includes(TOKEN)).toBe(false)
  return { code, stdout, stderr, fetcher }
}

function sourceCopy(change?: readonly [string, string]): typeof runCli {
  let source = readFileSync('tools/cli/src/cli.ts', 'utf8')
  if (change) {
    expect(source.includes(change[0]), 'mutation must match source').toBe(true)
    source = source.replace(...change)
  }
  source = stripTypeScriptTypes(source.replace(/^import[\s\S]*?from '[^']+'\n/gm, '')).replace(
    /\bexport /g,
    '',
  )
  const bindings = { constants, open, unlink, ...client }
  return new Function(...Object.keys(bindings), `${source}; return runCli`)(
    ...Object.values(bindings),
  ) as typeof runCli
}

function clientSourceCopy(change?: readonly [string, string]): typeof callTool {
  let source = readFileSync('tools/cli/src/client.ts', 'utf8')
  if (change) {
    expect(source.includes(change[0]), 'mutation must match source').toBe(true)
    source = source.replace(...change)
  }
  source = source.replace(
    /export const \{ version \} = JSON.parse\([\s\S]*?as \{ version: string \}/,
    '',
  )
  source = stripTypeScriptTypes(source.replace(/^import[\s\S]*?from '[^']+'\n/gm, '')).replace(
    /\bexport /g,
    '',
  )
  return guardCopy(
    new Function('version', `${source}; return callTool`)(client.version),
  ) as typeof callTool
}

describe('CLI transport and arguments', () => {
  const waitlistToken =
    '12345678-1234-4123-8123-123456789abc.synthetic_waitlist_capability_sentinel_123456'
  async function verifyWaitlistPrivacy(runner = runCli, privateFile = false) {
    const outputPath = privateFile ? join(await dir(), 'waitlist-result.json') : undefined
    const result = await run(
      ['book', '--input', '-', ...(outputPath ? ['--output', outputPath] : [])],
      { handle: 'host', slug: 'intro', waitlistToken, idempotencyKey: 'waitlist-test-key' },
      { runner, fetch: async () => response({ nested: { message: `echo ${waitlistToken}` } }) },
    )
    expect(result.code).toBe(0)
    const printed = outputPath ? await readFile(outputPath, 'utf8') : result.stdout
    expect(printed.includes(waitlistToken)).toBe(false)
    expect(JSON.parse(printed).nested.message).toBe('echo [redacted]')
  }
  it('accepts waitlist attribution only through JSON and redacts echoed capabilities', async () => {
    await verifyWaitlistPrivacy()
    await verifyWaitlistPrivacy(runCli, true)
    const result = await run(['book', '--waitlist-token', waitlistToken])
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(result.stderr.includes(waitlistToken)).toBe(false)
  })
  it.each([false, true])(
    'kills removed waitlist capability privacy in privateFile=%s',
    async (privateFile) => {
      const change: readonly [string, string] = privateFile
        ? ['[key, oneTimeToken, waitlistToken, slackUrl]', '[key, oneTimeToken, slackUrl]']
        : ['secrets.push(input.waitlistToken)', '']
      await verifyWaitlistPrivacy(sourceCopy(), privateFile)
      await expect(verifyWaitlistPrivacy(sourceCopy(change), privateFile)).rejects.toMatchObject({
        name: 'AssertionError',
      })
    },
  )
  const oneTimeToken = 'synthetic_one_time_capability_sentinel_1234'
  async function verifyOneTimePrivacy(runner = runCli, privateFile = false) {
    const outputPath = privateFile ? join(await dir(), 'one-time-result.json') : undefined
    const args = ['book', '--input', '-', ...(outputPath ? ['--output', outputPath] : [])]
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = JSON.parse(String(init?.body)).params.arguments
      expect(sent.oneTimeToken === oneTimeToken).toBe(true)
      return response({ replayed: true, nested: { note: `echo ${oneTimeToken}` } })
    })
    const result = await run(
      args,
      { oneTimeToken, idempotencyKey: 'one-time-test-key' },
      { runner, fetch: fetcher },
    )
    expect(result.code).toBe(0)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const printable = outputPath ? await readFile(outputPath, 'utf8') : result.stdout
    expect(printable.includes(oneTimeToken)).toBe(false)
    expect(JSON.parse(printable).nested.note).toBe('echo [redacted]')
  }
  async function verifyOneTimeRejection(runner = runCli, mixed = false) {
    for (const extra of mixed
      ? [{ handle: 'host' }, { teamSlug: 'team' }, { slug: 'event' }]
      : [{ oneTimeToken: 'bad' }, { oneTimeToken: 42 }]) {
      const result = await run(
        ['book', '--input', '-'],
        { oneTimeToken, idempotencyKey: 'one-time-test-key', ...extra },
        { runner },
      )
      expect(result.code).toBe(1)
      expect(result.fetcher).not.toHaveBeenCalled()
      expect(result.stderr.includes(oneTimeToken)).toBe(false)
    }
  }
  it('consumes one-time links through JSON input and redacts echoed capabilities', () =>
    verifyOneTimePrivacy())
  it('redacts a supplied one-time capability even from private output files', () =>
    verifyOneTimePrivacy(runCli, true))
  it('rejects malformed one-time capabilities before any request', () => verifyOneTimeRejection())
  it('rejects mixed one-time and public namespaces before any request', () =>
    verifyOneTimeRejection(runCli, true))
  it('rejects one-time capability command-line flags without echo', async () => {
    const result = await run(['book', '--one-time-token', oneTimeToken])
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(result.stderr.includes(oneTimeToken)).toBe(false)
  })
  async function verifyOneTimeCommand(runner = runCli) {
    const result = await run(['slots', '--input', '-'], { oneTimeToken }, { runner })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
  }
  it('restricts one-time capabilities to booking commands', () => verifyOneTimeCommand())
  it('exercises unchanged one-time CLI source copies', async () => {
    await verifyOneTimePrivacy(sourceCopy())
    await verifyOneTimePrivacy(sourceCopy(), true)
    await verifyOneTimeRejection(sourceCopy())
    await verifyOneTimeRejection(sourceCopy(), true)
  })
  it.each<[string, readonly [string, string], (runner: typeof runCli) => Promise<void>]>([
    ['booking command restriction', ["args.command !== 'book' ||", ''], verifyOneTimeCommand],
    ['stdout capability redaction', ['secrets.push(input.oneTimeToken)', ''], verifyOneTimePrivacy],
    [
      'private file capability redaction',
      ['[key, oneTimeToken, waitlistToken, slackUrl]', '[key, waitlistToken, slackUrl]'],
      (runner) => verifyOneTimePrivacy(runner, true),
    ],
    [
      'capability shape validation',
      ['!/^[A-Za-z0-9_-]{43}$/.test(input.oneTimeToken)', 'false'],
      (runner) => verifyOneTimeRejection(runner),
    ],
    [
      'exclusive namespace validation',
      ["['handle', 'teamSlug', 'slug'].some((field) => Object.hasOwn(input, field))", 'false'],
      (runner) => verifyOneTimeRejection(runner, true),
    ],
  ])('kills removed one-time %s with a real assertion failure', async (_name, change, verify) => {
    await expect(verify(sourceCopy(change))).rejects.toMatchObject({ name: 'AssertionError' })
  })

  const routeToken = 'r'.repeat(43)
  const routedBookingInput = {
    routeToken,
    idempotencyKey: 'routed-booking-test-key',
    start: '2026-11-20T10:00:00Z',
    invitee: { name: 'Invitee', email: 'invitee@example.com', timeZone: 'UTC' },
  }

  async function verifyRouteTokenPrivacy(runner = runCli) {
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      const sent = JSON.parse(String(init?.body)).params
      expect(sent.name).toBe('create_booking')
      expect(sent.arguments.routeToken === routeToken).toBe(true)
      expect(sent.arguments.idempotencyKey).toBe(routedBookingInput.idempotencyKey)
      return response({ replayed: true, nested: { [routeToken]: `echo ${routeToken}` } })
    })
    const args = ['book', '--input', '-']
    const result = await run(args, routedBookingInput, { runner, fetch: fetcher })
    expect(result.code).toBe(0)
    expect(result.stdout.includes(routeToken)).toBe(false)
    const redacted = { replayed: true, nested: { '[redacted]': 'echo [redacted]' } }
    expect(JSON.parse(result.stdout)).toEqual(redacted)

    const path = join(await dir(), 'routed-booking.json')
    const output = await run([...args, '--output', path], routedBookingInput, {
      runner,
      fetch: fetcher,
    })
    expect(output.code).toBe(0)
    expect(JSON.parse(output.stdout)).toEqual({ outputWritten: true })
    const saved = await readFile(path, 'utf8')
    expect(saved.includes(routeToken)).toBe(false)
    expect(JSON.parse(saved)).toEqual(redacted)
    expect(fetcher).toHaveBeenCalledTimes(2)

    const error = await run(args, routedBookingInput, {
      runner,
      fetch: async () => Response.json({ error: `echo_${routeToken}` }, { status: 400 }),
    })
    expect(error.code).toBe(1)
    expect(error.stderr.includes(routeToken)).toBe(false)
    expect(JSON.parse(error.stderr)).toEqual({
      error: 'echo_[redacted]',
      status: 400,
      outcomeMayBeUnknown: true,
    })
  }

  it('books with the route capability and redacts it from stdout, files and errors', () =>
    verifyRouteTokenPrivacy())

  it('kills removed routed booking token redaction with a real assertion failure', async () => {
    const copy = guardCopy(
      sourceCopy([
        "['book', 'routing-forms resolve', 'routing-forms slots'].includes(args.command)",
        "['routing-forms resolve', 'routing-forms slots'].includes(args.command)",
      ]),
    )
    await verifyRouteTokenPrivacy(sourceCopy())
    await expectKilled(copy, verifyRouteTokenPrivacy, {
      outcome: { actual: true, expected: false },
    })
  })

  async function verifyHandoffTokenPrivacy(runner = runCli) {
    const offerToken = `12345678-1234-4123-8123-123456789abc.${'h'.repeat(43)}`
    const offer = await run(
      ['booking-handoff', 'offer', '--input', '-', '--json'],
      { token: offerToken },
      {
        runner,
        fetch: async () => response({ token: offerToken, note: `Offer token: ${offerToken}` }),
      },
    )
    // Use an error-code-shaped input so the echoed value reaches the output redactor.
    const answerToken = 'synthetic_handoff_error_sentinel'
    const answer = await run(
      ['booking-handoff', 'answer', '--input', '-'],
      { token: answerToken, version: 1, decision: 'accept' },
      {
        runner,
        fetch: async () =>
          Response.json({
            jsonrpc: '2.0',
            id: 1,
            result: {
              isError: true,
              content: [{ type: 'text', text: JSON.stringify({ error: `echo_${answerToken}` }) }],
            },
          }),
      },
    )
    expect(offer.code).toBe(0)
    expect(answer.code).toBe(1)
    expect([
      (offer.stdout + offer.stderr).includes(offerToken),
      (answer.stdout + answer.stderr).includes(answerToken),
    ]).toEqual([false, false])
    expect(JSON.parse(offer.stdout)).toEqual({
      token: '[redacted]',
      note: 'Offer token: [redacted]',
    })
    expect(JSON.parse(answer.stderr)).toEqual({
      error: 'echo_[redacted]',
      outcomeMayBeUnknown: true,
    })
  }

  it('redacts handoff tokens in offer JSON, displayed text and answer errors', () =>
    verifyHandoffTokenPrivacy())

  it('detects removing handoff token redaction from a CLI source copy', async () => {
    const copy = guardCopy(
      sourceCopy([
        "    if (args.command.startsWith('booking-handoff ') && typeof input.token === 'string')\n" +
          '      secrets.push(input.token)\n',
        '',
      ]),
    )
    await verifyHandoffTokenPrivacy(sourceCopy())
    await expectKilled(copy, verifyHandoffTokenPrivacy, {
      outcome: { actual: [true, true], expected: [false, false] },
    })
  })

  it.each([
    { handle: 'host' },
    { teamSlug: 'team' },
    { slug: 'event' },
    { oneTimeToken },
    { waitlistToken },
    { expectedGroupSlotId: '019a0000-0000-7000-8000-000000000001' },
  ])('rejects routed booking combined with %j', async (extra) => {
    const result = await run(['book', '--input', '-'], { ...routedBookingInput, ...extra })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(JSON.parse(result.stderr)).toEqual({ error: 'invalid_request' })
  })

  it('documents private routed booking JSON and refuses the route token as a flag', async () => {
    expect(HELP).toContain('pass routeToken to book in private JSON')
    const result = await run(['book', '--route-token', routeToken])
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(result.stderr.includes(routeToken)).toBe(false)
  })

  it('refuses malformed routed booking credentials before sending them', async () => {
    const result = await run(['book', '--input', '-'], {
      ...routedBookingInput,
      routeToken: `https://example.test/route/continue#token=${routeToken}`,
    })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(result.stderr.includes(routeToken)).toBe(false)
    expect(JSON.parse(result.stderr)).toEqual({ error: 'invalid_request' })
  })

  async function verifyEventTypeWrite(runner: typeof runCli, update: boolean) {
    const command = update ? 'update-event' : 'create-event'
    const input = {
      ...(update
        ? { id: '12345678-1234-4123-8123-123456789abc' }
        : { slug: 'intro', title: 'Intro' }),
      durationMinutes: 30,
      allowedDurationsMinutes: [15, 30, 60],
      locations: [{ id: 'call', kind: 'phone', askInvitee: true, label: 'Call me' }],
    }
    const result = await run([command, '--input', '-'], input, { runner })
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params).toMatchObject({
      name: update ? 'update_event_type' : 'create_event_type',
      arguments: input,
    })
  }
  it.each([false, true])(
    'forwards all event type duration and location settings for update=%s',
    async (update) => {
      await verifyEventTypeWrite(runCli, update)
      await verifyEventTypeWrite(sourceCopy(), update)
    },
  )

  it('forwards the selected location and collected phone through book JSON', async () => {
    const input = {
      handle: 'ada',
      slug: 'intro',
      start: '2026-12-01T10:00:00Z',
      locationOptionId: 'call',
      inviteePhone: '+14155550123',
      idempotencyKey: 'choice-test',
    }
    const result = await run(['book', '--input', '-'], input)
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params.arguments).toEqual(input)
  })

  async function verifySlotLocation(runner = runCli) {
    const input = {
      teamSlug: 'team',
      slug: 'intro',
      from: '2026-12-01T10:00:00Z',
      to: '2026-12-01T12:00:00Z',
      locationOptionId: 'meet',
    }
    const result = await run(['slots', '--input', '-'], input, { runner })
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params).toMatchObject({
      name: 'find_available_slots',
      arguments: input,
    })
  }
  it('forwards the selected location to slot availability through JSON', async () => {
    await verifySlotLocation()
    await verifySlotLocation(sourceCopy())
    await expect(
      verifySlotLocation(
        sourceCopy([
          'const input = await readInput(args.input, options.stdin)',
          'const input = await readInput(args.input, options.stdin); delete input.locationOptionId',
        ]),
      ),
    ).rejects.toMatchObject({ name: 'AssertionError' })
  })

  const seriesPreviewInput = {
    slug: 'coaching',
    firstLocalStart: '2027-02-02T09:00:00-05:00',
    rule: { pattern: 'weekly', count: 2 },
    durationMinutes: 30,
  }

  it.each([{ handle: 'ada' }, { teamSlug: 'Public-Team' }])(
    'previews every occurrence using the MCP arguments for %j',
    async (target) => {
      const input = { ...target, ...seriesPreviewInput }
      const preview = {
        canBook: false,
        timeZone: 'America/New_York',
        eventRevision: '1',
        checkedAt: '2027-01-01T14:00:00Z',
        occurrences: [
          {
            ordinal: 1,
            localStart: '2027-02-02T09:00:00',
            start: '2027-02-02T14:00:00Z',
            end: '2027-02-02T14:30:00Z',
            offset: '-05:00',
            available: true,
          },
          {
            ordinal: 2,
            localStart: '2027-02-09T09:00:00',
            start: '2027-02-09T14:00:00Z',
            end: '2027-02-09T14:30:00Z',
            offset: '-05:00',
            available: false,
            reason: 'unavailable',
          },
        ],
      }
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        expect(JSON.parse(String(init?.body)).params).toMatchObject({
          name: 'preview_booking_series',
          arguments: input,
        })
        return response(preview)
      })
      const result = await run(['series', 'preview', '--input', '-'], input, { fetch: fetcher })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual(preview)
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it.each(['recurrence_not_supported', 'calendar_sync_unavailable'])(
    'reports the safe series preview error %s',
    async (error) => {
      const fetcher = vi.fn<typeof fetch>(async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ error, message: 'Private text' }) }],
          },
        }),
      )
      const result = await run(
        ['series', 'preview', '--input', '-'],
        { handle: 'ada', ...seriesPreviewInput },
        { fetch: fetcher },
      )
      expect(result.code).toBe(1)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr)).toMatchObject({ error })
      expect(result.stderr).not.toContain('Private text')
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  const seriesBookingInput = {
    ...seriesPreviewInput,
    invitee: { name: 'Series invitee', email: 'series@example.test', timeZone: 'America/New_York' },
    idempotencyKey: 'synthetic-series-request-key',
    expectedPreview: {
      canBook: true,
      timeZone: 'America/New_York',
      eventRevision: '1',
      checkedAt: '2027-01-01T14:00:00Z',
      rule: seriesPreviewInput.rule,
      durationMinutes: 30,
      occurrences: ['02', '09'].map((day, index) => ({
        ordinal: index + 1,
        localStart: `2027-02-${day}T09:00:00`,
        start: `2027-02-${day}T14:00:00Z`,
        end: `2027-02-${day}T14:30:00Z`,
        offset: '-05:00',
        available: true,
      })),
    },
  }

  it('lists series and passes the previous page cursor to MCP', async () => {
    const input = { limit: 1, after: '00000000-0000-4000-8000-000000000001' }
    const page = { data: [], nextAfter: null }
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).params).toMatchObject({
        name: 'list_booking_series',
        arguments: input,
      })
      return response(page)
    })
    const result = await run(['series', 'list', '--input', '-'], input, { fetch: fetcher })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(page)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('reads a hosted series by ID', async () => {
    const input = { seriesId: '00000000-0000-4000-8000-000000000001' }
    const detail = { ...input, access: 'host' }
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).params).toMatchObject({
        name: 'get_booking_series',
        arguments: input,
      })
      return response(detail)
    })
    const result = await run(['series', 'get', '--input', '-'], input, { fetch: fetcher })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(detail)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([false, true])(
    'keeps series capabilities out of CLI results (output file %s)',
    async (file) => {
      const input = { seriesManageToken: TOKEN }
      const detail = { access: 'guest', reflect: { value: `prefix ${TOKEN}` } }
      const path = file ? join(await dir(), 'series-detail.json') : undefined
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const { name, arguments: args } = JSON.parse(String(init?.body)).params
        expect(name).toBe('get_booking_series')
        expect(args.seriesManageToken === TOKEN).toBe(true)
        return response(detail)
      })
      const result = await run(
        ['series', 'get', '--input', '-', ...(path ? ['--output', path] : [])],
        input,
        { fetch: fetcher },
      )
      expect(result.code).toBe(0)
      if (path) expect((await stat(path)).mode & 0o777).toBe(0o600)
      const output = path ? await readFile(path, 'utf8') : result.stdout
      expect(output.includes(TOKEN)).toBe(false)
      expect(JSON.parse(output)).toEqual({
        access: 'guest',
        reflect: { value: 'prefix [redacted]' },
      })
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it('reports series_not_found from MCP without displaying server details', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [
            { type: 'text', text: JSON.stringify({ error: 'series_not_found', message: TOKEN }) },
          ],
        },
      }),
    )
    const result = await run(
      ['series', 'get', '--input', '-'],
      { seriesManageToken: TOKEN },
      { fetch: fetcher },
    )
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toMatchObject({ error: 'series_not_found' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['reschedule', false],
    ['reschedule', true],
    ['cancel', false],
    ['cancel', true],
  ] as const)(
    'passes a series occurrence %s over stdin and redacts its capability (output file %s)',
    async (command, file) => {
      const input = {
        ordinal: 2,
        expectedRevision: '7',
        ...(command === 'reschedule'
          ? { start: '2026-11-09T10:00:00Z' }
          : { reason: 'Unavailable' }),
        rescheduleRequestId: '00000000-0000-4000-8000-000000000001',
      }
      const path = file ? join(await dir(), 'series-answer.json') : undefined
      const fetcher = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://hourmere.example/mcp')
        const {
          name,
          arguments: { seriesManageToken, ...args },
        } = JSON.parse(String(init?.body)).params
        expect(name).toBe(`${command}_booking`)
        expect(seriesManageToken === TOKEN).toBe(true)
        expect(args).toEqual(input)
        const booking = { title: `echo ${TOKEN}` }
        return response(command === 'reschedule' ? { booking, manageToken: null } : booking)
      })
      const result = await run(
        [command, '--input', '-', ...(path ? ['--output', path] : [])],
        { ...input, seriesManageToken: TOKEN },
        { fetch: fetcher },
      )
      expect(result.code).toBe(0)
      const output = path ? await readFile(path, 'utf8') : result.stdout
      expect(output.includes(TOKEN)).toBe(false)
      const booking = { title: 'echo [redacted]' }
      expect(JSON.parse(output)).toEqual(
        command === 'reschedule' ? { booking, manageToken: null } : booking,
      )
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  const seriesCancelInput = { expectedRevision: '7', idempotencyKey: 'synthetic-cancel-key' }

  it('cancels a hosted series with the supplied revision and request key', async () => {
    const seriesId = '00000000-0000-4000-8000-000000000001'
    const input = { ...seriesCancelInput, seriesId, scope: 'all', reason: 'Scheduling change' }
    const cancelled = { seriesId, revision: '8', replayed: false, affected: [], unchanged: [] }
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).params).toMatchObject({
        name: 'cancel_booking_series',
        arguments: input,
      })
      return response(cancelled)
    })
    const result = await run(['series', 'cancel', '--input', '-'], input, { fetch: fetcher })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(cancelled)
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  async function verifySeriesCancelPrivacy(runner: typeof runCli, privateFile: boolean) {
    const input = { ...seriesCancelInput, scope: 'following', fromOrdinal: 2 }
    const path = privateFile ? join(await dir(), 'series-cancel.json') : undefined
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://hourmere.example/mcp')
      const {
        name,
        arguments: { seriesManageToken, ...args },
      } = JSON.parse(String(init?.body)).params
      expect(name).toBe('cancel_booking_series')
      expect(seriesManageToken === TOKEN).toBe(true)
      expect(args).toEqual(input)
      return response({ revision: '8', replayed: true, echo: `prefix ${TOKEN}` })
    })
    const result = await run(
      ['series', 'cancel', '--input', '-', ...(path ? ['--output', path] : [])],
      { ...input, seriesManageToken: TOKEN },
      { runner, fetch: fetcher },
    )
    expect(result.code).toBe(0)
    if (path) expect((await stat(path)).mode & 0o777).toBe(0o600)
    const output = path ? await readFile(path, 'utf8') : result.stdout
    expect(output.includes(TOKEN)).toBe(false)
    expect(JSON.parse(output)).toEqual({ revision: '8', replayed: true, echo: 'prefix [redacted]' })
    expect(fetcher).toHaveBeenCalledTimes(1)
  }

  it.each([false, true])('redacts a series cancellation capability (output file %s)', (file) =>
    verifySeriesCancelPrivacy(runCli, file),
  )

  it('detects removed cancellation capability redaction in a CLI source copy', async () => {
    const copy = guardCopy(
      sourceCopy([
        "['series get', 'series cancel', 'reschedule', 'cancel'].includes(args.command)",
        "['series get', 'reschedule', 'cancel'].includes(args.command)",
      ]),
    )
    for (const privateFile of [false, true]) {
      await verifySeriesCancelPrivacy(sourceCopy(), privateFile)
      await expectKilled(copy, (runner) => verifySeriesCancelPrivacy(runner, privateFile), {
        outcome: { actual: true, expected: false },
      })
    }
  })

  it('refuses a series cancellation capability supplied as a flag', async () => {
    const result = await run(
      ['series', 'cancel', '--series-manage-token', TOKEN],
      seriesCancelInput,
    )
    expect(JSON.parse(result.stderr)).toEqual({ error: 'invalid_options' })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
  })

  it.each([undefined, 'embedded space'])(
    'requires a valid series cancellation request key',
    async (idempotencyKey) => {
      const result = await run(['series', 'cancel', '--input', '-'], {
        ...seriesCancelInput,
        idempotencyKey,
        seriesManageToken: TOKEN,
        scope: 'all',
      })
      expect(JSON.parse(result.stderr)).toEqual({ error: 'idempotency_key_required' })
      expect(result.code).toBe(1)
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  it('returns the series cancellation cutoff error without repeating the write', async () => {
    const error = 'booking_cancel_deadline_passed'
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error, message: TOKEN }) }],
        },
      }),
    )
    const result = await run(
      ['series', 'cancel', '--input', '-'],
      { ...seriesCancelInput, seriesManageToken: TOKEN, scope: 'all' },
      { fetch: fetcher },
    )
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toEqual({ error, outcomeMayBeUnknown: true })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each([{ handle: 'ada' }, { teamSlug: 'Public-Team' }])(
    'books with the unchanged preview and key for %j and redacts the token on stdout',
    async (target) => {
      const input = { ...target, ...seriesBookingInput }
      const created = {
        seriesId: 'series-id',
        replayed: false,
        manageToken: TOKEN,
        occurrences: [],
      }
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const params = JSON.parse(String(init?.body)).params
        expect(params.name).toBe('create_booking_series')
        expect(params.arguments).toEqual(input)
        return response(created)
      })
      const result = await run(['series', 'book', '--input', '-'], input, { fetch: fetcher })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ ...created, manageToken: '[redacted]' })
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it('retains the initial series capability in a private output file', async () => {
    const path = join(await dir(), 'series.json')
    const result = await run(
      ['series', 'book', '--input', '-', '--output', path],
      { handle: 'ada', ...seriesBookingInput },
      { fetch: async () => response({ manageToken: TOKEN }) },
    )
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ outputWritten: true })
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(JSON.parse(await readFile(path, 'utf8')).manageToken === TOKEN).toBe(true)
  })

  it.each([
    'recurrence_not_supported',
    'invalid_recurrence',
    'series_changed',
    'series_unavailable',
    'idempotency_key_reused',
    'rate_limited',
    'series_check_unavailable',
  ])('reports series booking error %s safely without retrying', async (error) => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                error,
                message: `Private server detail ${TOKEN}`,
                ...(error === 'rate_limited' && { retryAfterSeconds: 20 }),
              }),
            },
          ],
        },
      }),
    )
    const result = await run(
      ['series', 'book', '--input', '-'],
      { handle: 'ada', ...seriesBookingInput },
      { fetch: fetcher },
    )
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(JSON.parse(result.stderr)).toEqual({
      error,
      ...(error === 'rate_limited' && { retryAfterSeconds: 20 }),
      outcomeMayBeUnknown: true,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it.each(['', ' '])(
    'rejects a missing or invalid series request key before contacting MCP',
    async (idempotencyKey) => {
      const result = await run(['series', 'book', '--input', '-'], {
        ...seriesBookingInput,
        handle: 'ada',
        idempotencyKey,
      })
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr)).toEqual({ error: 'idempotency_key_required' })
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  async function verifyRedirectFlags(runner = runCli) {
    for (const command of ['create-event', 'update-event']) {
      const redirect = {
        url: 'https://target.example/thanks?from=calendar#done',
        parameters: ['eventTypeSlug', 'start', 'inviteeName', 'inviteeEmail'],
        includeInviteePersonalData: true,
        allowEmbedParent: false,
      }
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        const sent = JSON.parse(String(init?.body)).params.arguments
        expect(sent.successRedirect).toEqual(redirect)
        return response({ id: 'event-id', successRedirect: sent.successRedirect })
      })
      const result = await run(
        [
          command,
          '--success-redirect-url',
          redirect.url,
          '--success-redirect-parameters',
          redirect.parameters.join(','),
          '--success-redirect-include-invitee-personal-data',
          'true',
          '--success-redirect-allow-embed-parent',
          'false',
        ],
        undefined,
        { runner, fetch: fetcher },
      )
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout).successRedirect).toEqual(redirect)
      expect(fetcher).toHaveBeenCalledTimes(1)
    }
  }

  async function verifyRedirectClear(runner = runCli) {
    const result = await run(['update-event', '--clear-success-redirect'], undefined, { runner })
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params.arguments).toEqual({ successRedirect: null })
  }

  async function verifyRedirectConflict(runner = runCli) {
    const result = await run(
      ['update-event', '--input', '-', '--success-redirect-url', 'https://new.example'],
      { successRedirect: { url: 'https://saved.example' } },
      { runner },
    )
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error).toBe('invalid_success_redirect_options')
    expect(result.fetcher).not.toHaveBeenCalled()
  }

  async function verifyRedirectRejection(runner: typeof runCli, argv: string[], input?: unknown) {
    const result = await run(argv, input, { runner })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
  }

  it('round-trips all after-booking flags through existing event-type write tools', () =>
    verifyRedirectFlags())
  it('clears the redirect explicitly without needing an input file', () => verifyRedirectClear())
  it('rejects conflicting JSON settings before making a write', () => verifyRedirectConflict())
  it('merges matching JSON and flags and supports an empty parameter list', async () => {
    const result = await run(
      [
        'update-event',
        '--input',
        '-',
        '--success-redirect-url',
        'https://target.example',
        '--success-redirect-parameters',
        '',
        '--success-redirect-include-invitee-personal-data',
        'false',
      ],
      {
        id: 'event-id',
        successRedirect: { url: 'https://target.example', allowEmbedParent: true },
      },
    )
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params.arguments).toEqual({
      id: 'event-id',
      successRedirect: {
        url: 'https://target.example',
        parameters: [],
        includeInviteePersonalData: false,
        allowEmbedParent: true,
      },
    })
  })
  it('round-trips JSON configuration, null and event reads without injecting untouched settings', async () => {
    for (const command of ['create-event', 'update-event', 'event']) {
      for (const input of [
        { id: 'event-id' },
        { successRedirect: null },
        {
          successRedirect: {
            url: 'https://target.example',
            parameters: ['hostName'],
            allowEmbedParent: true,
          },
        },
      ]) {
        const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
          expect(JSON.parse(String(init?.body)).params.arguments).toEqual(input)
          return response(input)
        })
        const result = await run([command, '--input', '-'], input, { fetch: fetcher })
        expect(result.code).toBe(0)
        expect(JSON.parse(result.stdout)).toEqual(input)
      }
    }
  })
  it('leaves URL and parameter policy validation to the service', async () => {
    const result = await run([
      'update-event',
      '--success-redirect-url',
      'http://localhost',
      '--success-redirect-parameters',
      'unknown,unknown',
    ])
    expect(result.code).toBe(0)
    const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
    expect(JSON.parse(String(init?.body)).params.arguments.successRedirect).toEqual({
      url: 'http://localhost',
      parameters: ['unknown', 'unknown'],
    })
  })
  it.each([
    ['event', '--success-redirect-url', 'https://target.example'],
    ['book', '--clear-success-redirect'],
    ['update-event', '--clear-success-redirect', 'false'],
    [
      'update-event',
      '--clear-success-redirect',
      '--success-redirect-url',
      'https://target.example',
    ],
    ['update-event', '--clear-success-redirect', '--clear-success-redirect'],
    [
      'update-event',
      '--success-redirect-url',
      'https://target.example',
      '--success-redirect-url',
      'https://target.example',
    ],
    ['update-event', '--success-redirect-allow-embed-parent', 'yes'],
    ['update-event', '--success-redirect-include-invitee-personal-data', '1'],
  ])('rejects invalid after-booking options %j', (...argv) => verifyRedirectRejection(runCli, argv))
  it.each([null, false, 'invalid'])('refuses redirect flags over JSON %j', (successRedirect) =>
    verifyRedirectRejection(
      runCli,
      ['update-event', '--input', '-', '--success-redirect-url', 'https://target.example'],
      { successRedirect },
    ),
  )
  it('refuses a clear flag that conflicts with JSON configuration', () =>
    verifyRedirectRejection(runCli, ['update-event', '--input', '-', '--clear-success-redirect'], {
      successRedirect: { url: 'https://target.example' },
    }))
  it('exercises unchanged after-booking source copies before mutation controls', async () => {
    await verifyRedirectFlags(sourceCopy())
    await verifyRedirectClear(sourceCopy())
    await verifyRedirectConflict(sourceCopy())
  })
  it.each<[string, readonly [string, string], (runner: typeof runCli) => Promise<void>]>([
    ['flag forwarding', ['input.successRedirect = redirect', ''], verifyRedirectFlags],
    ['explicit clearing', ['input.successRedirect = null', ''], verifyRedirectClear],
    [
      'JSON conflict guard',
      ['JSON.stringify(redirect[field]) !== JSON.stringify(value)', 'false'],
      verifyRedirectConflict,
    ],
    [
      'event command restriction',
      ["redirectFlag && !['create-event', 'update-event'].includes(command)", 'false'],
      (runner) =>
        verifyRedirectRejection(runner, [
          'event',
          '--success-redirect-url',
          'https://target.example',
        ]),
    ],
    [
      'clear and configuration exclusivity',
      ['options.clearSuccessRedirect && options.successRedirect', 'false'],
      (runner) =>
        verifyRedirectRejection(runner, [
          'update-event',
          '--clear-success-redirect',
          '--success-redirect-url',
          'https://target.example',
        ]),
    ],
    [
      'boolean syntax',
      ["if (value !== 'true' && value !== 'false') throw new CliError('invalid_options')", ''],
      (runner) =>
        verifyRedirectRejection(runner, [
          'update-event',
          '--success-redirect-allow-embed-parent',
          'yes',
        ]),
    ],
    [
      'JSON object guard',
      ["Object.hasOwn(input, 'successRedirect') && !isObject(input.successRedirect)", 'false'],
      (runner) =>
        verifyRedirectRejection(
          runner,
          ['update-event', '--input', '-', '--success-redirect-url', 'https://target.example'],
          { successRedirect: null },
        ),
    ],
    [
      'clear JSON conflict guard',
      ["Object.hasOwn(input, 'successRedirect') && input.successRedirect !== null", 'false'],
      (runner) =>
        verifyRedirectRejection(
          runner,
          ['update-event', '--input', '-', '--clear-success-redirect'],
          { successRedirect: { url: 'https://target.example' } },
        ),
    ],
  ])(
    'kills removed after-booking %s with a real assertion failure',
    async (_name, change, verify) => {
      await expect(verify(sourceCopy(change))).rejects.toMatchObject({ name: 'AssertionError' })
    },
  )

  const redirectFields = [
    'successRedirect',
    'successRedirect.url',
    'successRedirect.parameters',
    'successRedirect.includeInviteePersonalData',
    'successRedirect.allowEmbedParent',
  ]
  const redirectError = (field: string, error = 'invalid_success_redirect') =>
    Response.json({
      jsonrpc: '2.0',
      id: 1,
      result: {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error,
              field,
              message: 'untrusted server text https://private.example/?email=private@example.test',
            }),
          },
        ],
      },
    })
  async function verifyRedirectField(runner = runCli) {
    for (const field of redirectFields) {
      const result = await run(['update-event'], undefined, {
        runner,
        fetch: vi.fn<typeof fetch>(async () => redirectError(field)),
      })
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr)).toEqual({
        error: 'invalid_success_redirect',
        field,
        outcomeMayBeUnknown: true,
      })
      expect(result.stderr).not.toContain('private.example')
    }
  }
  it('reports only stable redirect error fields, with no arbitrary server messages', () =>
    verifyRedirectField())
  it('kills removed stable error field forwarding', async () => {
    await expect(
      verifyRedirectField(sourceCopy(['error.field !== undefined', 'false'])),
    ).rejects.toMatchObject({ name: 'AssertionError' })
  })
  async function verifyFieldFilter(caller = callTool) {
    for (const [field, error, expected] of [
      ['successRedirect.url', 'invalid_request', 'successRedirect.url'],
      ['successRedirect.parameters', 'invalid_success_redirect', 'successRedirect.parameters'],
      ['https://private.example', 'invalid_success_redirect', undefined],
      ['successRedirect.url', 'insufficient_scope', undefined],
    ] as const) {
      await expect(
        caller({
          url: new URL('https://hourmere.example/mcp'),
          key: KEY,
          tool: 'update_event_type',
          input: {},
          fetch: vi.fn<typeof fetch>(async () => redirectError(field, error)),
        }),
      ).rejects.toMatchObject({ field: expected })
    }
  }
  it('filters redirect fields by error code and a fixed safe field list', async () => {
    await verifyFieldFilter()
    await verifyFieldFilter(clientSourceCopy())
  })
  it.each([
    ["if (!['invalid_request', 'invalid_success_redirect'].includes(code)) return undefined", ''],
    ['    ].includes(value)', '    ].includes(value) || true'],
  ] as const)('kills removed client redirect field filter %j', async (before, after) => {
    const copy = clientSourceCopy([before, after])
    await expectKilled(copy, (caller) => verifyFieldFilter(caller))
  })
  it.each([false, true])(
    'detects a retargeted event type write alias for update=%s',
    async (update) => {
      const command = update ? 'update-event' : 'create-event'
      const tool = update ? 'update_event_type' : 'create_event_type'
      await expect(
        verifyEventTypeWrite(
          sourceCopy([`'${command}': '${tool}'`, `'${command}': 'get_event_type'`]),
          update,
        ),
      ).rejects.toMatchObject({ name: 'AssertionError' })
    },
  )

  async function verifyDurationForwarding(runner = runCli) {
    for (const command of ['slots', 'book', 'reschedule']) {
      const input = { idempotencyKey: 'duration-test-key' }
      const result = await run([command, '--input', '-', '--duration-minutes', '60'], input, {
        runner,
      })
      expect(result.code).toBe(0)
      const init = (result.fetcher as ReturnType<typeof vi.fn<typeof fetch>>).mock.calls[0]?.[1]
      expect(JSON.parse(String(init?.body)).params.arguments).toEqual({
        ...input,
        durationMinutes: 60,
      })
    }
  }

  async function verifyDurationRejection(
    runner: typeof runCli,
    command: string,
    value: string,
    input: Record<string, unknown> = {},
    error?: string,
  ) {
    const result = await run([command, '--input', '-', '--duration-minutes', value], input, {
      runner,
    })
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
    if (error) expect(JSON.parse(result.stderr).error).toBe(error)
  }

  async function verifyInvalidDurationRequest(runner = runCli, value = '1441') {
    for (const command of ['slots', 'book', 'reschedule']) {
      await verifyDurationRejection(runner, command, value, {}, 'invalid_request')
    }
  }

  it('forwards the duration option on slots, booking and rescheduling', async () => {
    await verifyDurationForwarding()
  })

  it.each(['0', '1441', '1.5', '30min', '1e2', 'Infinity', 'NaN', ' 30', '999999999999999999'])(
    'reports invalid_request for duration option %s before a request',
    async (value) => {
      await verifyInvalidDurationRequest(runCli, value)
    },
  )

  it.each(['slots', 'book', 'reschedule'])(
    'preserves invalid_duration from the server for a disallowed %s length',
    async (command) => {
      const fetcher = vi.fn<typeof fetch>(async () =>
        Response.json({
          jsonrpc: '2.0',
          id: 1,
          result: {
            isError: true,
            content: [{ type: 'text', text: JSON.stringify({ error: 'invalid_duration' }) }],
          },
        }),
      )
      const result = await run(
        [command, '--input', '-', '--duration-minutes', '60'],
        { idempotencyKey: 'duration-test-key' },
        { fetch: fetcher },
      )
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr).error).toBe('invalid_duration')
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it('allows a matching JSON selection and refuses a conflicting option', async () => {
    const accepted = await run(['slots', '--input', '-', '--duration-minutes', '30'], {
      durationMinutes: 30,
    })
    expect(accepted.code).toBe(0)
    for (const durationMinutes of [15, '30', null]) {
      await verifyDurationRejection(runCli, 'slots', '30', { durationMinutes })
    }
  })

  it('restricts duration options to the three booking commands and refuses duplicates', async () => {
    await verifyDurationRejection(runCli, 'cancel', '30')
    const result = await run(['slots', '--duration-minutes', '30', '--duration-minutes', '30'])
    expect(result.code).toBe(1)
    expect(result.fetcher).not.toHaveBeenCalled()
  })

  it('exercises an unchanged CLI source copy before its negative controls', async () => {
    const runner = sourceCopy()
    await verifyDurationForwarding(runner)
    await verifyInvalidDurationRequest(runner)
    await verifyDurationRejection(runner, 'slots', '1441')
    await verifyDurationRejection(runner, 'cancel', '30')
    await verifyDurationRejection(runner, 'slots', '30', { durationMinutes: 15 })
  })

  it.each<[string, readonly [string, string], (runner: typeof runCli) => Promise<void>]>([
    [
      'duration option forwarding',
      ['      input.durationMinutes = args.durationMinutes', ''],
      verifyDurationForwarding,
    ],
    [
      'invalid duration request error code',
      ["throw new CliError('invalid_request')", "throw new CliError('invalid_duration')"],
      verifyInvalidDurationRequest,
    ],
    [
      'duration lower bound',
      ['durationMinutes < 1', 'durationMinutes < 0'],
      (runner) => verifyDurationRejection(runner, 'slots', '0'),
    ],
    [
      'duration upper bound',
      ['durationMinutes > 1440', 'durationMinutes > 9999'],
      (runner) => verifyDurationRejection(runner, 'slots', '1441'),
    ],
    [
      'whole-minute duration syntax',
      ['!/^[0-9]+$/.test(value)', 'false'],
      (runner) => verifyDurationRejection(runner, 'slots', '1.5'),
    ],
    [
      'duration command restriction',
      ["!['slots', 'book', 'reschedule'].includes(command)", 'false'],
      (runner) => verifyDurationRejection(runner, 'cancel', '30'),
    ],
    [
      'conflicting JSON selection guard',
      [
        "Object.hasOwn(input, 'durationMinutes') && input.durationMinutes !== args.durationMinutes",
        'false',
      ],
      (runner) => verifyDurationRejection(runner, 'slots', '30', { durationMinutes: 15 }),
    ],
  ])('detects removal of %s with a real assertion failure', async (_name, change, verify) => {
    await expect(verify(sourceCopy(change))).rejects.toMatchObject({ name: 'AssertionError' })
  })

  it('runs the actual Node entrypoint without credentials', () => {
    const stdout = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./index.ts', import.meta.url)), '--help'],
      { encoding: 'utf8', env: { PATH: process.env.PATH } },
    )
    expect(stdout).toContain('Commands: whoami')
    expect(stdout.includes(KEY)).toBe(false)
  })
  it('reads entitlements for the bound organization without passing a target', async () => {
    const policy = {
      plan: 'pro',
      features: { webhooks: true },
      limits: { 'team.members': 1 },
      revision: 2,
    }
    const result = await run(['entitlements'], undefined, {
      fetch: async (_, init) => {
        const { params } = JSON.parse(String(init?.body))
        expect(params.name).toBe('get_organization_entitlements')
        expect(params.arguments).toEqual({})
        return response(policy)
      },
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(policy)
  })
  it.each([
    ['whoami', 'whoami'],
    ['profile', 'get_profile'],
    ['update-profile', 'update_profile'],
    ['catalog', 'list_event_types'],
    ['team-home', 'get_public_team'],
    ['event', 'get_event_type'],
    ['create-event', 'create_event_type'],
    ['duplicate-event', 'duplicate_event_type'],
    ['update-event', 'update_event_type'],
    ['set-event-notifications', 'set_event_type_notifications'],
    ['schedules', 'list_schedules'],
    ['schedule', 'get_schedule'],
    ['schedule-availability', 'get_schedule_availability'],
    ['save-availability', 'save_schedule_availability'],
    ['slots', 'find_available_slots'],
    ['book', 'create_booking'],
    ['list', 'list_bookings'],
    ['reschedule', 'reschedule_booking'],
    ['request-reschedule', 'request_reschedule'],
    ['cancel', 'cancel_booking'],
    ['group-attendees', 'get_group_occurrence_attendees'],
    ['cancel-group', 'cancel_group_occurrence'],
    ['retry-meeting', 'retry_conference'],
    ['retry-calendar-copy', 'retry_calendar_copy'],
    ['set-no-show', 'set_attendee_no_show'],
  ])(
    'maps %s to the existing %s tool and sends one authenticated request',
    async (command, tool) => {
      const input =
        command === 'book'
          ? { idempotencyKey: 'random-test-key' }
          : command === 'team-home'
            ? { handle: 'Public-Team' }
            : command === 'duplicate-event'
              ? { id: '019a0000-0000-7000-8000-000000000001' }
              : { limit: 7 }
      const fetcher = vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://hourmere.example/mcp')
        expect(init?.redirect).toBe('error')
        expect(init?.credentials).toBe('omit')
        expect(init?.signal).toBeInstanceOf(AbortSignal)
        const headers = new Headers(init?.headers)
        expect(headers.get('authorization') === `Bearer ${KEY}`).toBe(true)
        expect(headers.has('cookie')).toBe(false)
        expect(headers.has('origin')).toBe(false)
        expect(headers.get('Mcp-Method')).toBe('tools/call')
        expect(headers.get('Mcp-Name')).toBe(tool)
        expect(headers.get('MCP-Protocol-Version')).toBe('2026-07-28')
        const body = JSON.parse(String(init?.body))
        expect(body.id).toBe(1)
        expect(body.method).toBe('tools/call')
        expect(body.params.name).toBe(tool)
        expect(body.params.arguments).toEqual(input)
        expect(body.params._meta['io.modelcontextprotocol/protocolVersion']).toBe('2026-07-28')
        return response({ data: [], nextAfter: null })
      })
      const result = await run([command, '--input', '-'], input, { fetch: fetcher })
      expect(result.code).toBe(0)
      expect(JSON.parse(result.stdout)).toEqual({ data: [], nextAfter: null })
      expect(fetcher).toHaveBeenCalledTimes(1)
    },
  )

  it('reads one booking and preserves its optional routing snapshot as JSON', async () => {
    const bookingId = '019a0000-0000-7000-8000-000000000001'
    const questionId = '019a0000-0000-7000-8000-000000000002'
    const routing = {
      formId: '019a0000-0000-7000-8000-000000000003',
      versionId: '019a0000-0000-7000-8000-000000000004',
      versionNumber: 7,
      matchedRuleId: 'fallback',
      resolvedRuleId: 'fallback',
      questions: [{ id: questionId, type: 'short_text', label: 'Company', required: true }],
      answers: { [questionId]: 'Original answer' },
    }
    for (const booking of [{ id: bookingId }, { id: bookingId, routing }]) {
      const fetcher = vi.fn<typeof fetch>(async () => response(booking))
      const result = await run(['booking', '--input', '-'], { bookingId }, { fetch: fetcher })
      expect(result.code).toBe(0)
      expect(result.stderr).toBe('')
      expect(JSON.parse(result.stdout)).toEqual(booking)
      expect(fetcher).toHaveBeenCalledTimes(1)
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).params).toMatchObject({
        name: 'get_booking',
        arguments: { bookingId },
      })
    }
  })

  it('forwards workflow history pagination and prints the history page as JSON', async () => {
    const id = '019a0000-0000-7000-8000-000000000001'
    const input = { id, cursor: 'opaque-cursor', limit: 5 }
    const page = {
      data: [
        {
          workflowId: id,
          revision: 1,
          trigger: 'after_end',
          dueAt: '2026-11-19T19:00:00.000Z',
          finishedAt: '2026-11-19T19:01:00.000Z',
          outcome: 'skipped',
          reason: 'workflow_disabled',
          sent: 0,
          rejected: 0,
          deliveryUnknown: 0,
          skipped: 1,
        },
      ],
      nextCursor: 'opaque-next-cursor',
    }
    const fetcher = vi.fn<typeof fetch>(async () => response(page))
    const result = await run(['workflows', 'runs', '--input', '-'], input, { fetch: fetcher })

    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(page)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).params).toMatchObject({
      name: 'list_workflow_runs',
      arguments: input,
    })
  })

  it('reports hard-off workflow history the same way as workflow definitions', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [{ type: 'text', text: '{"error":"workflows_disabled"}' }],
        },
      }),
    )
    for (const command of ['get', 'runs']) {
      const result = await run(['workflows', command, '--input', '-'], {}, { fetch: fetcher })
      expect(result.code).toBe(1)
      expect(result.stdout).toBe('')
      expect(JSON.parse(result.stderr)).toEqual({
        error: 'workflows_disabled',
        outcomeMayBeUnknown: true,
      })
    }
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['stdin', false],
    ['a file', true],
  ] as const)('forwards a workflow preview body from %s', async (_source, file) => {
    const input = {
      owner: { kind: 'personal', id: '019a0000-0000-7000-8000-000000000001' },
      name: 'Follow up',
      scope: { type: 'all_event_types' },
      trigger: { type: 'after_end', offsetMinutes: 10 },
      actions: [{ type: 'email', recipients: ['booker'] }],
      example: { locale: 'zh-CN' },
    }
    const path = file ? join(await dir(), 'workflow-preview.json') : '-'
    if (file) await writeFile(path, JSON.stringify(input))

    const preview = {
      synthetic: true,
      match: 'matched',
      emails: [],
      estimates: { emailRecipientClasses: 1, webhookDeliveriesPerMatch: 0 },
    }
    const fetcher = vi.fn<typeof fetch>(async () => response(preview))
    const result = await run(['workflows', 'preview', '--input', path], file ? undefined : input, {
      fetch: fetcher,
    })

    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual(preview)
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body)).params).toMatchObject({
      name: 'preview_workflow',
      arguments: input,
    })
  })

  it.each([[], ['--help']].map((argv) => ({ argv })))(
    'shows help without credentials or network',
    async ({ argv }) => {
      const result = await run(argv, undefined, { env: {} })
      expect(result.code).toBe(0)
      expect(result.stdout).toContain('Commands:')
      expect(result.stdout).toContain('workflows runs (id')
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  it('shows the package version without credentials, stdin or network', async () => {
    const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
    const result = await run(['--version'], undefined, { env: {} })
    expect(result.code).toBe(0)
    expect(result.stdout).toBe(`${manifest.version}\n`)
    expect(result.stderr).toBe('')
    expect(result.fetcher).not.toHaveBeenCalled()
  })

  it.each(
    [
      ['__proto__'],
      ['constructor'],
      ['toString'],
      ['unknown'],
      ['--help', 'whoami'],
      ['whoami', '--key', 'secret'],
      ['whoami', '--url'],
      ['whoami', '--input', '--output'],
      ['whoami', '--url', 'https://one.example', '--url', 'https://two.example'],
      ['whoami', 'unexpected'],
    ].map((argv) => ({ argv })),
  )('rejects invalid argv without echo or request', async ({ argv }) => {
    const result = await run(argv)
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.fetcher).not.toHaveBeenCalled()
    expect(result.stderr).not.toContain('secret')
  })

  it.each([
    '',
    'http://hourmere.example',
    'file:///tmp/x',
    'https://user:pass@hourmere.example',
    'https://hourmere.example/api',
    'https://hourmere.example/?key=secret',
    'https://hourmere.example/#secret',
    'http://localhost.evil.example',
  ])('refuses unsafe configured URLs without echo: %s', async (url) => {
    const result = await run(['whoami'], undefined, { env: { ...env, HOURMERE_URL: url } })
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error).toBe('invalid_url')
    expect(result.fetcher).not.toHaveBeenCalled()
  })

  it.each([
    'http://localhost:4187',
    'http://127.0.0.1:4187',
    'http://[::1]:4187',
    'https://hourmere.example/',
  ])('accepts %s', (url) => {
    expect(endpoint(url).pathname).toBe('/mcp')
  })

  it.each(['', 'not-a-key', 'hm_space key', 'hm_bad\nheader'])(
    'rejects malformed credentials',
    async (key) => {
      const result = await run(['whoami'], undefined, { env: { ...env, HOURMERE_API_KEY: key } })
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr).error).toBe('invalid_api_key')
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  it.each(['[]', 'null', '"text"', '{invalid', ' '.repeat(MAX_INPUT_BYTES + 1)])(
    'rejects malformed or oversized stdin without echo',
    async (raw) => {
      const result = await run(['book', '--input', '-'], undefined, { raw })
      expect(result.code).toBe(1)
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  it('requires a caller-retained idempotency key before booking', async () => {
    for (const input of [{}, { idempotencyKey: '' }, { idempotencyKey: 'bad\nkey' }]) {
      const result = await run(['book', '--input', '-'], input)
      expect(JSON.parse(result.stderr).error).toBe('idempotency_key_required')
      expect(result.fetcher).not.toHaveBeenCalled()
    }
  })

  it.each(['error', '', 'x'.repeat(44), 42])(
    'rejects malformed management tokens locally',
    async (manageToken) => {
      const result = await run(['cancel', '--input', '-'], { manageToken })
      expect(result.code).toBe(1)
      expect(JSON.parse(result.stderr).error).toBe('invalid_manage_token')
      expect(result.fetcher).not.toHaveBeenCalled()
    },
  )

  it('reads JSON files, but refuses missing files, symlinks, directories and oversized files', async () => {
    const root = await dir()
    const path = join(root, 'input.json')
    await writeFile(path, '{"after":"opaque-cursor"}')
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).params.arguments).toEqual({ after: 'opaque-cursor' })
      return response()
    })
    expect((await run(['catalog', '--input', path], undefined, { fetch: fetcher })).code).toBe(0)
    await symlink(path, join(root, 'link'))
    await writeFile(join(root, 'large'), 'x'.repeat(MAX_INPUT_BYTES + 1))
    for (const input of [root, join(root, 'absent'), join(root, 'link'), join(root, 'large')]) {
      const result = await run(['catalog', '--input', input])
      expect(result.code).toBe(1)
      expect(result.fetcher).not.toHaveBeenCalled()
    }
  })

  it('redacts returned and supplied management capabilities throughout stdout', async () => {
    const result = await run(
      ['reschedule', '--input', '-'],
      { manageToken: TOKEN, start: '2026-11-02T08:00:00Z' },
      {
        fetch: async () =>
          response({ manageToken: TOKEN, booking: { note: `prefix ${TOKEN} ${KEY}` } }),
      },
    )
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout).manageToken).toBe('[redacted]')
  })

  it('redacts a newly returned booking capability at the top level and inside nested text', async () => {
    const returnedToken = 'returned_management_capability_only_here_x'
    const result = await run(
      ['book', '--input', '-'],
      { idempotencyKey: 'random-test-key' },
      {
        fetch: async () =>
          response({
            manageToken: returnedToken,
            booking: { note: `nested ${returnedToken}` },
          }),
      },
    )
    expect(result.code).toBe(0)
    expect(result.stdout.includes(returnedToken)).toBe(false)
    expect(JSON.parse(result.stdout)).toEqual({
      manageToken: '[redacted]',
      booking: { note: 'nested [redacted]' },
    })
  })

  it('creates a private, exclusive capability file and gives stdout only a receipt', async () => {
    const path = join(await dir(), 'booking.json')
    const result = await run(
      ['book', '--input', '-', '--output', path],
      { idempotencyKey: 'random-test-key' },
      {
        fetch: async () => response({ manageToken: TOKEN, reflectedKey: KEY }),
      },
    )
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ outputWritten: true })
    const saved = JSON.parse(await readFile(path, 'utf8'))
    expect(saved.manageToken === TOKEN).toBe(true)
    expect(saved.reflectedKey.includes(KEY)).toBe(false)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    const again = await run(['book', '--input', '-', '--output', path], {
      idempotencyKey: 'random-test-key',
    })
    expect(again.code).toBe(1)
    expect(again.fetcher).not.toHaveBeenCalled()
    expect(JSON.parse(await readFile(path, 'utf8')).manageToken === TOKEN).toBe(true)
  })

  it('reports known tool errors without server text or secrets and never retries', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: 'slot_taken', message: `${TOKEN} ${KEY}` }),
            },
          ],
        },
      }),
    )
    const result = await run(
      ['book', '--input', '-'],
      { idempotencyKey: 'random-test-key' },
      { fetch: fetcher },
    )
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error).toBe('slot_taken')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('redacts server error codes that happen to repeat credentials', async () => {
    const result = await run(['whoami'], undefined, {
      fetch: async () => Response.json({ error: KEY }, { status: 401 }),
    })
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error).toBe('[redacted]')
  })

  it.each([
    { name: 'empty', value: '' },
    { name: 'uppercase', value: 'Unsafe_code' },
    { name: 'digit-prefixed', value: '1unsafe_code' },
    { name: 'punctuated', value: 'unsafe-code' },
    { name: 'control-bearing', value: 'unsafe\u001b[31mcode' },
    { name: 'overlong', value: 'x'.repeat(81) },
    { name: 'non-string', value: 42 },
  ])('replaces $name server error codes with a safe fallback', async ({ value }) => {
    for (const kind of ['http', 'tool'] as const) {
      const result = await run(['whoami'], undefined, {
        fetch: async () =>
          kind === 'http'
            ? Response.json({ error: value }, { status: 400 })
            : Response.json({
                jsonrpc: '2.0',
                id: 1,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: JSON.stringify({ error: value }) }],
                },
              }),
      })
      expect(result.code).toBe(kind === 'http' ? 3 : 1)
      expect(JSON.parse(result.stderr).error).toBe(`${kind}_error`)
    }
  })

  it('keeps rate-limit guidance machine-readable', async () => {
    const result = await run(['list'], undefined, {
      fetch: async () =>
        Response.json(
          { error: 'rate_limited', message: KEY },
          { status: 429, headers: { 'retry-after': '17' } },
        ),
    })
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: 'rate_limited',
      status: 429,
      retryAfterSeconds: 17,
    })
  })

  it('preserves HTTP status for proxy errors without printing HTML', async () => {
    const result = await run(['whoami'], undefined, {
      fetch: async () =>
        new Response(`<p>${KEY}</p>`, { status: 502, headers: { 'content-type': 'text/html' } }),
    })
    expect(result.code).toBe(3)
    expect(JSON.parse(result.stderr)).toMatchObject({ error: 'http_error', status: 502 })
  })

  it('suppresses network exception details and does not retry mutations', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => {
      throw new Error(`${TOKEN} ${KEY}`)
    })
    const result = await run(
      ['reschedule', '--input', '-'],
      { manageToken: TOKEN },
      { fetch: fetcher },
    )
    expect(result.code).toBe(3)
    expect(JSON.parse(result.stderr)).toMatchObject({
      error: 'request_failed',
      outcomeMayBeUnknown: true,
    })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('parses JSON and CRLF/multiline SSE with notifications', async () => {
    const body =
      ': ping\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","method":"notifications/message"}\r\n\r\nevent: message\r\ndata: {"jsonrpc":"2.0","id":1,\r\ndata: "result":{"structuredContent":{"ok":true}}}\r\n\r\n'
    const result = await run(['whoami'], undefined, {
      fetch: async () =>
        new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } }),
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ ok: true })
  })

  it.each([
    { jsonrpc: '2.0', id: 2, result: { structuredContent: {} } },
    { jsonrpc: '1.0', id: 1, result: { structuredContent: {} } },
    { jsonrpc: '2.0', id: 1, error: { message: 'unsafe' } },
    { jsonrpc: '2.0', id: 1, result: { content: [] } },
    { jsonrpc: '2.0', id: 1, result: { isError: 'yes', structuredContent: {} } },
  ])('refuses malformed protocol envelopes', async (body) => {
    const result = await run(['whoami'], undefined, { fetch: async () => Response.json(body) })
    expect(result.code).toBe(1)
    expect(JSON.parse(result.stderr).error).toBe('invalid_response')
  })

  it('bounds response reads, including a stream without Content-Length', async () => {
    const result = await run(['whoami'], undefined, {
      fetch: async () =>
        new Response('x'.repeat(8 * 1024 * 1024 + 1), {
          headers: { 'content-type': 'application/json' },
        }),
    })
    expect(JSON.parse(result.stderr).error).toBe('response_too_large')
  })

  it('refuses a real HTTP redirect before a key reaches another listener', async () => {
    let forwarded = false
    const target = createServer((_req, res) => {
      forwarded = true
      res.end('{}')
    })
    const redirect = createServer((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${targetAddress}/mcp` })
      res.end()
    })
    servers.push(target, redirect)
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve))
    const targetAddress = (target.address() as { port: number }).port
    await new Promise<void>((resolve) => redirect.listen(0, '127.0.0.1', resolve))
    const port = (redirect.address() as { port: number }).port
    await expect(
      callTool({ url: endpoint(`http://127.0.0.1:${port}`), key: KEY, tool: 'whoami', input: {} }),
    ).rejects.toBeInstanceOf(CliError)
    expect(forwarded).toBe(false)
  })
})
