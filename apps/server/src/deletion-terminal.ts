import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'

export interface Terminal {
  ask(prompt: string): Promise<string>
  show(value: object): void
}

export async function withDeletionTerminal(fn: (io: Terminal) => Promise<number>): Promise<number> {
  if (process.stdin.isTTY && process.stderr.isTTY && process.stdout.isTTY) {
    const rl = createInterface({
      input: process.stdin,
      output: new Writable({
        write(_chunk, _encoding, done) {
          done()
        },
      }),
      terminal: true,
      historySize: 0,
    })
    const abort = new AbortController()
    rl.on('SIGINT', () => abort.abort())
    rl.on('close', () => abort.abort())
    try {
      return await fn({
        async ask(prompt) {
          process.stderr.write(`${prompt} > `)
          const value = await rl.question('', { signal: abort.signal })
          process.stderr.write('\n')
          return value
        },
        show(value) {
          console.log(JSON.stringify(value))
        },
      })
    } finally {
      rl.close()
    }
  }
  return 1
}
