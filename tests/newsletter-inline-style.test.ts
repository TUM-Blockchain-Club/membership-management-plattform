import { test, expect } from '@playwright/test'
import { parseInlineStyle } from '../app/dashboard/tabs/newsletter/components/parseInlineStyle'

test('inline email styles keep shorthands, colours and email-only properties as written', () => {
  expect(parseInlineStyle('padding:13px 26px;color:#050509;text-decoration:none;mso-line-height-rule:exactly;')).toEqual({
    padding: '13px 26px',
    color: '#050509',
    'text-decoration': 'none',
    'mso-line-height-rule': 'exactly',
  })
})

test('inline email styles keep fallbacks, URLs and quoted semicolons', () => {
  expect(parseInlineStyle('background:#000; background:linear-gradient(#000, #111)')).toEqual({
    background: ['#000', 'linear-gradient(#000, #111)'],
  })
  expect(parseInlineStyle('background-image:url(data:image/png;base64,AA==);font-family:"A;B",Arial')).toEqual({
    'background-image': 'url(data:image/png;base64,AA==)',
    'font-family': '"A;B",Arial',
  })
  expect(parseInlineStyle('/* note: x; */ color: red !important; broken; :x; width:')).toEqual({ color: 'red !important' })
  expect(parseInlineStyle('')).toEqual({})
})
