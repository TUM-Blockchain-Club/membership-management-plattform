// Orchestrates one import run: read files → plan → database (or dry run) → optional CV upload →
// aggregate report. The report contains counts only, never names, emails or answers.
import { readFileSync } from 'node:fs'
import { CV_SQL_PATH, IMPORT_SQL_PATH, runPsqlJson } from './db.mjs'
import { cvObjectPath, findCvFile, indexCvDirectory, readCvFile } from './cvs.mjs'
import { buildImportPlan } from './plan.mjs'
import { parseOwnerMapping, readTrackerXlsx } from './tracker.mjs'

const count = (items, key) => {
  const counts = {}
  for (const item of items) {
    const value = typeof key === 'function' ? key(item) : item[key]
    const label = value === null || value === undefined ? 'none' : String(value)
    counts[label] = (counts[label] ?? 0) + 1
  }
  return counts
}

/**
 * @param {object} options  `{ csvPath, trackerPath?, ownersPath?, cycle: { id, name, opensAt?, closesAt?, screeningDueAt? },
 *   actor?, cvsDir?, dryRun?, databaseUrl?, csvTimeZone? }`
 * @param {object} [deps]  `{ uploadCv?: (path, bytes) => Promise<void> }` (required with cvsDir unless dry run)
 */
export async function runImport(options, deps = {}) {
  const csvText = readFileSync(options.csvPath, 'utf8')
  const tracker = options.trackerPath ? await readTrackerXlsx(options.trackerPath) : null
  const owners = options.ownersPath ? parseOwnerMapping(JSON.parse(readFileSync(options.ownersPath, 'utf8'))) : new Map()
  const actor = options.actor ?? null
  const plan = buildImportPlan({ csvText, tracker, owners, cycle: options.cycle, csvTimeZone: options.csvTimeZone ?? 'UTC', actor })
  const warnings = [...plan.warnings]
  if (tracker) for (const key of tracker.missingColumns) warnings.push({ code: `tracker_column_missing:${key}`, ref: null })

  // CV files (matched now so a dry run reports them too).
  const cvIndex = options.cvsDir ? indexCvDirectory(options.cvsDir) : null
  const cvFiles = new Map()
  if (cvIndex) {
    for (const application of plan.applications) {
      const path = findCvFile(cvIndex, { ref: application.ref, emailNormalized: application.email_normalized })
      if (!path) {
        warnings.push({ code: 'cv_file_not_found', ref: application.ref })
        continue
      }
      const file = readCvFile(path)
      if (!file.ok) warnings.push({ code: file.warning, ref: application.ref })
      else cvFiles.set(application.ref, file.bytes)
    }
  }

  const report = {
    dryRun: Boolean(options.dryRun),
    cycle: { ...plan.cycle, automation_enabled: false, dates_defaulted: plan.datesDefaulted },
    csvRows: plan.csvRows,
    trackerRows: tracker?.rows ?? null,
    planned: {
      applications: plan.applications.length,
      tracker_stage: count(plan.applications, 'tracker_stage'),
      tracker_decision: count(plan.applications, 'tracker_decision'),
      stage: count(plan.applications.filter((item) => !item.pipeline.outcome), (item) => item.pipeline.stage),
      outcome: count(plan.applications, (item) => item.pipeline.outcome ?? 'active'),
      owner_member_id: count(plan.applications, (item) => item.pipeline.owner_member_id),
      co_interviewers: plan.applications.filter((item) => item.pipeline.co_interviewer_member_ids.length > 0).length,
      notes: plan.applications.reduce((sum, item) => sum + item.notes.length, 0),
      cv_files_matched: cvFiles.size,
      raw_values_kept: count(plan.applications.flatMap((item) => Object.keys(item.answers).filter((key) => key.endsWith('_raw'))), (key) => key),
    },
    warnings: count(warnings, 'code'),
    warningRefs: warnings,
    database: null,
  }

  if (!options.databaseUrl) {
    if (!options.dryRun) throw new Error('No database: pass --database-url or set DATABASE_URL (or use --dry-run)')
    return report
  }

  const document = {
    cycle: plan.cycle,
    actor,
    applications: plan.applications.map(({ ref, email_normalized, columns, answers, department_ratings, pipeline, tracker_event, notes }) => ({
      ref, email_normalized, columns, answers, department_ratings, pipeline, tracker_event, notes,
    })),
  }
  const result = await runPsqlJson({
    databaseUrl: options.databaseUrl,
    scriptPath: IMPORT_SQL_PATH,
    payload: document,
    variables: { dry_run: options.dryRun ? 1 : 0 },
  })

  report.database = {
    cycle_created: result.cycle_created,
    actions: count(result.results, 'action'),
    pipeline_locked: result.results.filter((item) => item.pipeline_locked).length,
    notes_added: result.results.reduce((sum, item) => sum + item.notes_added, 0),
    events_added: result.results.reduce((sum, item) => sum + item.events_added, 0),
    dropped_member_ids: result.results.reduce((sum, item) => sum + item.dropped_member_ids, 0),
    after: result.database,
    rolledBack: Boolean(options.dryRun),
    cvs_uploaded: 0,
  }
  for (const item of result.results) {
    if (item.action === 'skipped_not_imported') warnings.push({ code: 'skipped_not_imported', ref: item.ref })
    if (item.pipeline_locked) warnings.push({ code: 'pipeline_changed_in_platform_kept', ref: item.ref })
    if (item.dropped_member_ids > 0) warnings.push({ code: 'member_id_not_found', ref: item.ref })
  }

  if (cvFiles.size > 0 && !options.dryRun) {
    if (!deps.uploadCv) throw new Error('CV upload needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY')
    const items = []
    for (const item of result.results) {
      const bytes = cvFiles.get(item.ref)
      if (!bytes || !item.application_id || item.action === 'skipped_not_imported') continue
      const path = cvObjectPath(plan.cycle.id, item.application_id)
      if (item.cv_status === 'ok' && item.cv_path === path) continue
      await deps.uploadCv(path, bytes)
      items.push({ application_id: item.application_id, cv_path: path })
    }
    if (items.length > 0) {
      const cvResult = await runPsqlJson({ databaseUrl: options.databaseUrl, scriptPath: CV_SQL_PATH, payload: { cycle_id: plan.cycle.id, actor, items } })
      report.database.cvs_uploaded = cvResult.updated
      const cvStatus = report.database.after.by_cv_status
      cvStatus.ok = (cvStatus.ok ?? 0) + cvResult.updated
      cvStatus.missing = Math.max(0, (cvStatus.missing ?? 0) - cvResult.updated)
      if (cvStatus.missing === 0) delete cvStatus.missing
    }
  }

  report.warnings = count(warnings, 'code')
  report.warningRefs = warnings
  return report
}

/** Human-readable summary (aggregates only). With `showRefs`, lists Tally submission ids per warning. */
export function formatReport(report, { showRefs = false } = {}) {
  const lines = []
  const table = (title, counts) => {
    lines.push(`  ${title}`)
    const entries = Object.entries(counts ?? {}).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    if (entries.length === 0) lines.push('    (none)')
    for (const [key, value] of entries) lines.push(`    ${key.padEnd(44)} ${String(value).padStart(4)}`)
  }
  lines.push(`Recruiting import ${report.dryRun ? '(DRY RUN, nothing written)' : ''}`.trim())
  lines.push(`  cycle ${report.cycle.id} "${report.cycle.name}" automation_enabled=false`)
  for (const key of ['opens_at', 'closes_at', 'screening_due_at']) {
    lines.push(`    ${key.padEnd(17)} ${report.cycle[key]}${report.cycle.dates_defaulted[key] ? ' (default)' : ''}`)
  }
  lines.push(`  CSV rows ${report.csvRows}, tracker rows ${report.trackerRows ?? '-'}, applications planned ${report.planned.applications}`)
  table('Tracker stage (sheet)', report.planned.tracker_stage)
  table('Tracker decision', report.planned.tracker_decision)
  table('Stage (active applications)', report.planned.stage)
  table('Outcome', report.planned.outcome)
  table('Owner member id', report.planned.owner_member_id)
  lines.push(`  Applications with co-interviewers ${report.planned.co_interviewers}; tracker notes ${report.planned.notes}; CV files matched ${report.planned.cv_files_matched}`)
  table('Raw originals kept (answers.<key>_raw)', report.planned.raw_values_kept)
  if (report.database) {
    lines.push(`Database${report.database.rolledBack ? ' (transaction rolled back)' : ''}: cycle ${report.database.cycle_created ? 'created' : 'existed'}`)
    table('Applications', report.database.actions)
    lines.push(`  notes added ${report.database.notes_added}, events added ${report.database.events_added}, CVs uploaded ${report.database.cvs_uploaded}, pipeline kept (changed in platform) ${report.database.pipeline_locked}`)
    const after = report.database.after
    lines.push(`  In the cycle now: ${after.applications} applications, ${after.notes} notes, ${after.messages} messages, automation_enabled=${after.automation_enabled}`)
    table('Stage (active)', after.by_stage)
    table('Outcome', after.by_outcome)
    table('Owner member id', after.by_owner)
    table('CV status', after.by_cv_status)
  }
  table('Warnings', report.warnings)
  if (showRefs) {
    lines.push('  Warning rows (Tally submission ids)')
    for (const warning of report.warningRefs.filter((item) => item.ref)) lines.push(`    ${warning.code}: ${warning.ref}`)
  }
  return lines.join('\n')
}
