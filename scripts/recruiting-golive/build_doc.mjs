// Writes the exact import document runImport would send to psql (no database involved).
import { readFileSync, writeFileSync } from 'node:fs'
import { buildImportPlan } from '../lib/recruiting-import/plan.mjs'
import { parseOwnerMapping, readTrackerXlsx } from '../lib/recruiting-import/tracker.mjs'
const [csvPath, trackerPath, ownersPath, out] = process.argv.slice(2)
const plan = buildImportPlan({
  csvText: readFileSync(csvPath, 'utf8'), tracker: await readTrackerXlsx(trackerPath),
  owners: parseOwnerMapping(JSON.parse(readFileSync(ownersPath, 'utf8'))),
  cycle: { id: 'wise-2026-27', name: 'Winter semester 2026/27' }, csvTimeZone: 'UTC', actor: 121,
})
const document = { cycle: plan.cycle, actor: 121, applications: plan.applications.map(({ ref, email_normalized, columns, answers, department_ratings, pipeline, tracker_event, notes }) => ({ ref, email_normalized, columns, answers, department_ratings, pipeline, tracker_event, notes })) }
writeFileSync(out, JSON.stringify(document))
console.log('applications', document.applications.length, 'bytes', Buffer.byteLength(JSON.stringify(document)))
