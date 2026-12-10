import { isUuid, toYearbookCsv, yearbookExportFileName, type YearbookExportFormat } from '@/lib/yearbook'
import {
  createYearbookZipStream,
  loadYearbookExport,
  requireYearbookAdmin,
  yearbookErrorResponse,
} from '@/lib/server/yearbook'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

function parseFormat(raw: string | null): YearbookExportFormat {
  if (raw === 'json' || raw === 'zip' || raw === 'photos') return raw
  return 'csv'
}

/**
 * Downloads the printable yearbook: participants' pages with messages from other
 * participants.
 *
 * Supported formats:
 * - `?format=zip`    Full designer dump (original-dimension photos + CSV + JSON + text sheets)
 * - `?format=photos` Original-dimension photos only, grouped into per-member folders
 * - `?format=csv`    Spreadsheet export (default; signed photo links valid for 7 days)
 * - `?format=json`   Structured JSON export (signed photo links valid for 7 days)
 */
export async function GET(request: Request, props: { params: Promise<{ editionId: string }> }) {
  try {
    const { editionId } = await props.params
    if (!isUuid(editionId)) return Response.json({ error: 'Yearbook not found.' }, { status: 404 })
    const { admin } = await requireYearbookAdmin()
    const format = parseFormat(new URL(request.url).searchParams.get('format'))

    if (format === 'zip' || format === 'photos') {
      const archive = await createYearbookZipStream(admin, editionId, format)
      if (!archive) return Response.json({ error: 'Yearbook not found.' }, { status: 404 })
      const fileName = yearbookExportFileName(archive.edition, format)
      return new Response(archive.stream, {
        headers: {
          'Cache-Control': 'private, no-store',
          'Content-Disposition': `attachment; filename="${fileName}"`,
          'Content-Type': 'application/zip',
          'X-Content-Type-Options': 'nosniff',
        },
      })
    }

    const data = await loadYearbookExport(admin, editionId)
    if (!data) return Response.json({ error: 'Yearbook not found.' }, { status: 404 })

    const fileName = yearbookExportFileName(data.edition, format)
    const headers = {
      'Cache-Control': 'private, no-store',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'X-Content-Type-Options': 'nosniff',
    }
    if (format === 'json') {
      return new Response(JSON.stringify(data, null, 2), {
        headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
      })
    }
    return new Response(toYearbookCsv(data.pages), {
      headers: { ...headers, 'Content-Type': 'text/csv; charset=utf-8' },
    })
  } catch (error) {
    return yearbookErrorResponse(error, 'Could not export the yearbook.')
  }
}
