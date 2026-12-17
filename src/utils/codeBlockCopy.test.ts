import { describe, expect, it } from 'vitest'
import { codeBlockCopyButtonText, readCodeBlockCopyText } from './codeBlockCopy'

const zhCN: Record<string, string> = {
  'Copy': '复制',
  'Copied': '已复制',
  'Copy code': '复制代码',
  'Code copied': '代码已复制',
}

function translate(message: string): string {
  return zhCN[message] ?? message
}

describe('codeBlockCopy', () => {
  it('reads raw code text from the rendered highlighted block', () => {
    const codeElement = { textContent: 'sudo \\n  echo ok' }
    const codeBlock = {
      querySelector: (selector: string) => (selector === '.message-code-pre code' ? codeElement : null),
    }
    const button = {
      closest: (selector: string) => (selector === '.message-code-block' ? codeBlock : null),
    } as unknown as Element

    expect(readCodeBlockCopyText(button)).toBe('sudo \\n  echo ok')
  })

  it('returns empty text when the button is not inside a code block', () => {
    expect(readCodeBlockCopyText(null)).toBe('')
    expect(readCodeBlockCopyText({ closest: () => null } as unknown as Element)).toBe('')
  })

  it('formats localized copy labels and copied feedback', () => {
    expect(codeBlockCopyButtonText(false, translate)).toEqual({ label: '复制', ariaLabel: '复制代码' })
    expect(codeBlockCopyButtonText(true, translate)).toEqual({ label: '已复制', ariaLabel: '代码已复制' })
  })
})
