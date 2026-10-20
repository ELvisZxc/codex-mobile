import { describe, expect, it } from 'vitest'
import { buildThreadTitle, extractThreadReference } from './threadTitle'

describe('issue-aware thread title formatting', () => {
  it.each([
    ['排查 Issue #123 登录失败', 'Issue #123'],
    ['审查 MR !351 的改动', 'MR !351'],
    ['看看 PR #88', 'PR #88'],
    ['https://git.example/team/app/-/issues/42', 'Issue #42'],
    ['https://git.example/team/app/-/merge_requests/351/diffs', 'MR !351'],
    ['https://github.com/team/app/issues/7', 'Issue #7'],
    ['https://github.com/team/app/pull/9', 'PR #9'],
  ])('extracts explicit reference from %s', (question, reference) => {
    expect(extractThreadReference(question)).toBe(reference)
  })
  it('uses the first explicit reference and ignores unrelated numbers', () => {
    expect(extractThreadReference('版本 1.7.3，端口 5910，IP 127.0.0.1，MR !351，Issue #2')).toBe('MR !351')
    expect(extractThreadReference('2026 年发布 1.7.3，HTTP 500，端口 5910')).toBe('')
  })
  it('extracts a reference beyond the old 300 character cutoff', () => {
    expect(buildThreadTitle('背景'.repeat(400)+' Issue #456', '排查登录失败')).toBe('Issue #456 · 排查登录失败')
  })
  it('combines an MR with a real summary instead of the original question', () => {
    expect(buildThreadTitle('请审查 MR !351 的所有验收改动', '一体机验收改动审查')).toBe('MR !351 · 一体机验收改动审查')
  })
  it('does not invent a prefix or write an empty summary', () => {
    expect(buildThreadTitle('增加自动命名功能', '增加对话自动命名')).toBe('增加对话自动命名')
    expect(buildThreadTitle('Issue #123', '   ')).toBe('')
  })
  it('normalizes quotes and whitespace without splitting Unicode characters', () => {
    expect(buildThreadTitle('Issue #1', '  "修复登录失败"  ')).toBe('Issue #1 · 修复登录失败')
    const title=buildThreadTitle('没有编号', '😀'.repeat(35))
    expect(Array.from(title)).toHaveLength(30)
    expect(title).not.toContain('�')
  })
})
