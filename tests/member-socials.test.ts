import { test, expect } from '@playwright/test'
import { extractGitHubUsername, memberSocialLink } from '../lib/memberSocials'
import { safeGrantUrl } from '../lib/eventGrants'
test('member social links accept expected hosts and safe handles only', () => {
  expect(memberSocialLink('Telegram', '@tbc_member')).toBe('https://t.me/tbc_member')
  expect(memberSocialLink('Linkedin', 'www.linkedin.com/in/example')).toBe('https://www.linkedin.com/in/example')
  expect(memberSocialLink('Instagram', 'example')).toBe('https://www.instagram.com/example')
  expect(memberSocialLink('Twitter', 'https://x.com/example')).toBe('https://x.com/example')
  expect(memberSocialLink('Discord', '123456789012345678')).toBe('https://discord.com/users/123456789012345678')
  expect(memberSocialLink('Discord', 'member.username')).toBeNull()
  for (const bad of ['javascript:alert(1)', 'https://x.com.evil.invalid/member', 'https://user:password@x.com/member', 'data:text/html,hi']) expect(memberSocialLink('Twitter', bad)).toBeNull()
})
test('GitHub handles and URLs normalize cleanly and reject invalid inputs', () => {
  const maxLenHandle = 'a'.repeat(39)
  expect(extractGitHubUsername('octocat')).toBe('octocat')
  expect(extractGitHubUsername(' @octo-cat1 ')).toBe('octo-cat1')
  expect(extractGitHubUsername('a')).toBe('a')
  expect(extractGitHubUsername(maxLenHandle)).toBe(maxLenHandle)
  expect(extractGitHubUsername('github.com/octocat')).toBe('octocat')
  expect(extractGitHubUsername('www.github.com/octocat/')).toBe('octocat')
  expect(extractGitHubUsername('https://github.com/octocat')).toBe('octocat')
  expect(extractGitHubUsername('http://github.com/octocat/')).toBe('octocat')

  expect(memberSocialLink('GitHub', 'octocat')).toBe('https://github.com/octocat')
  expect(memberSocialLink('GitHub', '@octo-cat1')).toBe('https://github.com/octo-cat1')
  expect(memberSocialLink('GitHub', 'github.com/octocat/')).toBe('https://github.com/octocat')
  expect(memberSocialLink('GitHub', 'https://github.com/octocat')).toBe('https://github.com/octocat')
  expect(memberSocialLink('GitHub', 'http://www.github.com/octocat/')).toBe('https://github.com/octocat')

  const invalidInputs = [
    '',
    '   ',
    null,
    undefined,
    'javascript:alert(1)',
    'data:text/html,hi',
    'octo--cat',
    '-octocat',
    'octocat-',
    'octo_cat',
    'octo.cat',
    '@@octocat',
    'a'.repeat(40),
    'https://github.com/',
    'https://github.com/octocat/repo',
    'github.com/octocat/repo',
    'https://github.com/octocat?tab=repositories',
    'https://github.com/octocat#bio',
    'https://github.com.evil.invalid/octocat',
    'https://user:password@github.com/octocat',
    'https://gitlab.com/octocat',
  ]
  for (const bad of invalidInputs) {
    expect(extractGitHubUsername(bad)).toBeNull()
    expect(memberSocialLink('GitHub', bad)).toBeNull()
  }
})
test('grant links reject executable protocols and embedded credentials', () => {
  expect(safeGrantUrl('')).toBeNull()
  expect(safeGrantUrl(' https://example.invalid/grant ')).toBe('https://example.invalid/grant')
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'https://user:password@example.invalid', 1]) expect(() => safeGrantUrl(bad)).toThrow()
})
