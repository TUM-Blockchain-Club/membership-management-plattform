import 'server-only'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Sandbox } from '@vercel/sandbox'
import { RECRUITING_LIMITS } from '@/lib/recruiting/constants'

const region = 'fra1'
const workerFile = (file: string) => readFile(join(process.cwd(), 'scripts/recruiting-cv', file))

// Only the tool installation is persistent. Bump the name when changing install.sh.
// Never write applicant data, application credentials or signed URLs to this machine.
async function toolSnapshot() {
  let created = false
  const base = await Sandbox.getOrCreate({
    name: 'recruiting-cv-tools-v1', image: 'vercel/sandbox/ubuntu', region,
    persistent: false, timeout: 180_000,
    onCreate: async () => { created = true },
  })
  if (base.currentSnapshotId) return base.currentSnapshotId
  // A concurrent cron must never change a running installation or use a partial snapshot.
  if (!created) throw new Error('CV tools are not ready')
  try {
    await base.writeFiles([{ path: 'install.sh', content: await workerFile('install.sh') }])
    const installation = await base.runCommand({ cmd: 'bash', args: ['install.sh'], sudo: true, timeoutMs: 150_000 })
    if (installation.exitCode !== 0) throw new Error('CV tool installation failed')
    return (await base.snapshot({ expiration: 0 })).snapshotId
  } catch (error) {
    await base.delete().catch(() => {})
    throw error
  }
}

const isPdfBytes = (bytes: Buffer) => bytes.subarray(0, 5).toString('latin1') === '%PDF-'

// Return null only for invalid files. Infrastructure failures must leave the source for retry.
export async function processCv(source: string, bytes: Buffer): Promise<Buffer | null> {
  const docx = source.endsWith('.docx')
  if (!bytes.length || bytes.length > RECRUITING_LIMITS.cvMaxBytes) return null
  const validHeader = docx
    ? bytes.subarray(0, 4).toString('hex') === '504b0304'
    : source.endsWith('.pdf') && isPdfBytes(bytes)
  if (!validHeader) return null
  const worker = await Sandbox.create({
    source: { type: 'snapshot', snapshotId: await toolSnapshot() },
    region, networkPolicy: 'deny-all', persistent: false, timeout: 45_000,
  })
  try {
    const file = docx ? 'input.docx' : 'input.pdf'
    await worker.writeFiles([
      { path: 'process.py', content: await workerFile('process.py') },
      { path: file, content: bytes },
    ])
    const run = await worker.runCommand({ cmd: '/opt/cv/bin/python', args: ['process.py', file], timeoutMs: 35_000 })
    if (run.exitCode === 2) return null
    if (run.exitCode !== 0) throw new Error('CV processing failed')
    const pdf = await worker.readFileToBuffer({ path: 'output.pdf' })
    if (!pdf || !isPdfBytes(pdf) || pdf.length > RECRUITING_LIMITS.cvMaxBytes) throw new Error('Invalid CV worker output')
    return pdf
  } finally {
    await worker.stop().catch(() => {}) // short VM timeout also applies after a function interruption
  }
}
