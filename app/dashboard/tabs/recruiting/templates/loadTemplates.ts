import 'server-only'

// Loads the seven email templates plus the names of whoever edited them last. Shared by the
// /recruiting/templates page and GET /api/recruiting/templates.
import { RECRUITING_TEMPLATE_KEYS, type RecruitingTemplateKey } from '@/lib/recruiting/constants'
import type { RecruitingEmailTemplateRow } from '@/lib/recruiting/types'
import { RecruitingDbError, RecruitingSetupError, type RecruitingDbClient } from '@/lib/server/recruiting/db'

export type RecruitingTemplatesData = {
  templates: RecruitingEmailTemplateRow[]
  /** `members_main.id` → name, for "last edited by". */
  editors: Record<number, string>
}

const MISSING_CODES = new Set(['PGRST202', 'PGRST205', '42P01', '42883'])

export async function loadRecruitingTemplates(db: RecruitingDbClient): Promise<RecruitingTemplatesData> {
  const { data, error } = await db.from('recruiting_email_templates').select('key, subject, body_md, updated_by, updated_at')
  if (error) {
    if (MISSING_CODES.has(error.code ?? '')) throw new RecruitingSetupError(`recruiting_email_templates: apply supabase/recruiting.sql (${error.code})`)
    throw new RecruitingDbError(`loadRecruitingTemplates failed: ${error.message}`, error.code)
  }
  const order = (key: RecruitingTemplateKey) => RECRUITING_TEMPLATE_KEYS.indexOf(key)
  const templates = ((data ?? []) as RecruitingEmailTemplateRow[])
    .filter((row) => order(row.key) !== -1)
    .sort((a, b) => order(a.key) - order(b.key))

  const editorIds = [...new Set(templates.map((row) => row.updated_by).filter((id): id is number => typeof id === 'number'))]
  const editors: Record<number, string> = {}
  if (editorIds.length > 0) {
    const members = await db.from('members_main').select('id, Name').in('id', editorIds)
    if (members.error) console.error('[recruiting] could not read template editors', members.error.message)
    for (const row of (members.data ?? []) as { id: number; Name: string | null }[]) editors[row.id] = row.Name?.trim() || 'Member'
  }
  return { templates, editors }
}
