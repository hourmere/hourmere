import { spawnSync } from 'node:child_process'

export function deploymentPasteSkipReason(env: NodeJS.ProcessEnv): string | undefined {
  const missing = ['zsh', 'python3'].filter(
    (tool) => spawnSync(tool, ['--version'], { env, timeout: 4000 }).status !== 0,
  )
  if (!missing.length) return undefined
  const reason = `Missing ${missing.join(' and ')} on PATH for the deployment paste tests`
  if (env.CI)
    throw new Error(`CI must install zsh and python3 for the deployment paste tests. ${reason}`)
  return reason
}

export function pasteIntoZshPty(input: string, cwd: string, env: NodeJS.ProcessEnv) {
  // Standard-library pty keeps stdin a terminal on macOS and Linux. Send literal
  // newlines without bracketed-paste framing, leaving zsh's options at defaults.
  const result = spawnSync(
    'python3',
    [
      '-c',
      String.raw`
import errno, os, pty, sys
from select import select

pending = memoryview(sys.stdin.buffer.read())
prompt = b"HOURMERE_PTY> "
pid, master = pty.fork()
if pid == 0:
    os.environ["PS1"] = prompt.decode()
    os.execl("/bin/sh", "/bin/sh", "-i")

# pty.spawn can discard buffered stdout when the master reaches EOF while
# stdout is still blocked. Capture the transcript independently of stdout.
transcript = bytearray()
ready = False
os.set_blocking(master, False)
try:
    while True:
        readable, writable, _ = select([master], [master] if ready and pending else [], [])
        if readable:
            try:
                chunk = os.read(master, 4096)
            except OSError as error:
                # Linux reports a closed slave as EIO, macOS can return EOF.
                if error.errno != errno.EIO:
                    raise
                break
            if not chunk:
                break
            transcript.extend(chunk)
            ready = ready or prompt in transcript
        if writable:
            try:
                pending = pending[os.write(master, pending):]
            except BlockingIOError:
                pass
finally:
    os.close(master)
    _, status = os.waitpid(pid, 0)

sys.stdout.buffer.write(transcript)
sys.exit(os.waitstatus_to_exitcode(status))
`,
    ],
    {
      cwd,
      env: { ...env, TERM: 'dumb', ZDOTDIR: cwd },
      input,
      encoding: 'utf8',
      timeout: 4000,
    },
  )
  return {
    status: result.status,
    stdout: result.stdout?.replaceAll('\r', '') ?? '',
    stderr: [result.stderr, result.error?.message].filter(Boolean).join('\n'),
  }
}
