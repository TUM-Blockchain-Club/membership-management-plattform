// CSV export of the visible rows and columns, built in the browser.
import { formatColumn, getColumn } from './columns'
import type { RecruitingRow, RecruitingViewContext } from './rowModel'

/** Escapes a CSV cell and neutralises spreadsheet formulas (=, +, -, @, tab, CR), like the yearbook export. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return ''
  let text = String(value)
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function buildCsv(rows: RecruitingRow[], columnIds: string[], context: RecruitingViewContext): string {
  const columns = columnIds.map((id) => getColumn(id)).filter((column) => column !== undefined)
  const lines = [columns.map((column) => csvCell(column.label)).join(',')]
  for (const row of rows) lines.push(columns.map((column) => csvCell(formatColumn(column, row, context))).join(','))
  // CRLF and a BOM so Excel opens UTF-8 names correctly.
  return `﻿${lines.join('\r\n')}\r\n`
}

export function downloadCsv(filename: string, csv: string) {
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
