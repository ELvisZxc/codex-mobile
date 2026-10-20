export type ThreadTitleRequest = {
  threadId: string
  prompt: string
  model?: string
  modelProvider?: string
}

// extractThreadReference 从完整首问提取首个明确的 Issue/MR/PR，不把普通数字当编号。
export function extractThreadReference(question: string): string {
  const candidates: Array<{ index: number; prefix: string }> = []
  for (const match of question.matchAll(/https?:\/\/[^\s<>()]+/giu)) {
    try {
      const path = decodeURI(new URL(match[0]).pathname)
      const reference = path.match(/\/(issues|merge_requests|pull)\/([1-9]\d*)(?=\/|$|[，。；、）])/u)
      if (!reference) continue
      const label = reference[1] === 'issues' ? 'Issue #' : reference[1] === 'pull' ? 'PR #' : 'MR !'
      candidates.push({ index: match.index ?? 0, prefix: label + reference[2] })
    } catch {
      // 无效 URL 不参与编号推断，继续检查其他明确引用。
    }
  }
  for (const match of question.matchAll(/\b(issue|mr|pr)(?:编号|号)?\s*[#!:]?\s*([1-9]\d*)\b/giu)) {
    const kind = match[1]!.toLowerCase()
    const label = kind === 'issue' ? 'Issue #' : kind === 'pr' ? 'PR #' : 'MR !'
    candidates.push({ index: match.index ?? 0, prefix: label + match[2] })
  }
  candidates.sort((a, b) => a.index - b.index)
  return candidates[0]?.prefix ?? ''
}

// buildThreadTitle 组合确定性编号和模型摘要，清理外围格式并按 Unicode 字符限制摘要长度。
export function buildThreadTitle(question: string, summary: string): string {
  const cleaned = summary.replace(/[\u0000-\u001f\u007f]/gu, ' ')
    .replace(/^[\s"'“”‘’\x60]+|[\s"'“”‘’\x60]+$/gu, '')
    .replace(/\s+/gu, ' ').trim()
  const title = Array.from(cleaned).slice(0, 30).join('').trim()
  if (!title) return ''
  const reference = extractThreadReference(question)
  return reference ? `${reference} · ${title}` : title
}
