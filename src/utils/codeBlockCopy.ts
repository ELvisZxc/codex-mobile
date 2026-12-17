export type CodeBlockCopyButtonText = {
  label: string
  ariaLabel: string
}

type CodeBlockCopyTranslator = (message: string) => string

// readCodeBlockCopyText 从已渲染的高亮代码中提取原始文本，避免复制到高亮标记。
export function readCodeBlockCopyText(button: Element | null): string {
  const codeBlock = button?.closest('.message-code-block')
  return codeBlock?.querySelector('.message-code-pre code')?.textContent ?? ''
}

// codeBlockCopyButtonText 统一普通消息和计划卡片中复制按钮的文案及已复制反馈。
export function codeBlockCopyButtonText(
  copied: boolean,
  translate: CodeBlockCopyTranslator,
): CodeBlockCopyButtonText {
  return copied
    ? { label: translate('Copied'), ariaLabel: translate('Code copied') }
    : { label: translate('Copy'), ariaLabel: translate('Copy code') }
}
