// Builds the importer's tracker .xlsx (sheet "Applicants") from the Sheets API values JSON.
import { readFileSync } from 'node:fs'
import ExcelJS from 'exceljs'
const [src, out] = process.argv.slice(2)
const { values } = JSON.parse(readFileSync(src, 'utf8'))
const [header, ...rest] = values
const rows = rest.filter((row) => (row[0] ?? '').trim() !== '')
const workbook = new ExcelJS.Workbook()
const sheet = workbook.addWorksheet('Applicants')
sheet.addRow(header)
for (const row of rows) sheet.addRow(header.map((_, i) => row[i] ?? null))
await workbook.xlsx.writeFile(out)
console.log(`${header.length} columns, ${rows.length} rows`)
