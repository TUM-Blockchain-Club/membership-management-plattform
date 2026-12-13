// RFC 4180 CSV parsing for the Tally export: quoted fields may contain commas, quotes ("") and
// newlines. Returns plain string arrays; no type guessing.

/** Parses CSV text into rows of strings. A leading byte order mark is removed. */
export function parseCsv(text) {
  const source = text.replace(/^﻿/, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  let fieldStarted = false

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
      continue
    }
    if (char === '"' && !fieldStarted) {
      quoted = true
      fieldStarted = true
    } else if (char === ',') {
      row.push(field)
      field = ''
      fieldStarted = false
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      fieldStarted = false
    } else {
      field += char
      fieldStarted = true
    }
  }
  if (quoted) throw new Error('CSV ends inside a quoted field')
  if (fieldStarted || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((csvRow) => csvRow.some((value) => value.trim() !== ''))
}

/** Parses CSV text into `{ headers, records }` where each record is an array aligned with headers. */
export function parseCsvTable(text) {
  const [headers = [], ...records] = parseCsv(text)
  for (const [index, record] of records.entries()) {
    if (record.length !== headers.length) {
      throw new Error(`CSV row ${index + 2} has ${record.length} fields, expected ${headers.length}`)
    }
  }
  return { headers, records }
}
