import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import * as inputUtils from './threadComposerInputUtils'

const component = readFileSync(new URL('./ThreadComposer.vue', import.meta.url), 'utf8')
const script = component.match(/<script setup[^>]*>([\s\S]*?)<\/script>/u)?.[1] ?? ''
const syntax = ts.createSourceFile('ThreadComposer.ts', script, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
// 执行真实组件函数，而不是在测试中复制键盘或提交实现。
const functions = ['onInputKeydown', 'onSubmit'].map((name) => {
  const declaration = syntax.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)
  if (!declaration) throw new Error(`Missing composer function: ${name}`)
  return declaration.getText(syntax)
}).join(String.fromCharCode(10))
const executable = ts.transpileModule(functions, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText

type Mode = 'steer' | 'queue'
type HarnessOptions = {
  sendWithEnter?: boolean
  busy?: boolean
  mode?: Mode
  canSubmit?: boolean
  fileMenu?: boolean
  slashMenu?: boolean
}

// makeHarness 仅替换页面状态和副作用，键盘及 payload 仍执行真实组件代码。
function makeHarness(options: HarnessOptions = {}) {
  const mode = { value: options.mode ?? 'queue' as Mode }
  const draft = { value: 'shortcut draft' }
  const selectedImages = { value: [] as Array<{ url: string }> }
  const selectedSkills = { value: [] as Array<{ name: string; path: string }> }
  const fileAttachments = { value: [] as Array<{ label: string; path: string; fsPath: string }> }
  const emit = vi.fn()
  const applyFileMention = vi.fn()
  const applySlashCommand = vi.fn()
  const context = {
    ...inputUtils,
    props: { activeThreadId: 'shortcut-thread', sendWithEnter: options.sendWithEnter ?? true, isTurnInProgress: options.busy ?? true },
    activeInProgressMode: mode,
    draft,
    canSubmit: { value: options.canSubmit ?? true },
    selectedImages, selectedSkills, fileAttachments,
    composerInputHistory: { value: [] },
    composerInputHistoryIndex: { value: 0 },
    composerInputHistoryDraftSnapshot: { value: '' },
    isFileMentionOpen: { value: options.fileMenu ?? false },
    fileMentionSuggestions: { value: [{ label: 'report.txt', path: '/tmp/report.txt' }] },
    fileMentionHighlightedIndex: { value: 0 },
    isSlashCommandOpen: { value: options.slashMenu ?? false },
    slashCommandSuggestions: { value: [inputUtils.SLASH_COMMANDS[0]] },
    slashCommandHighlightedIndex: { value: 0 },
    isAttachMenuOpen: { value: false },
    inputRef: { value: null },
    isAndroid: false,
    isMobile: { value: false },
    emit, applyFileMention, applySlashCommand,
    closeFileMention: vi.fn(), closeSlashCommand: vi.fn(),
    queueComposerOverflowMeasurement: vi.fn(),
    persistComposerInputHistory: vi.fn(), resetComposerInputHistoryNavigation: vi.fn(),
    nextTick: vi.fn(),
  }
  const handlers = runInNewContext(`${executable}; ({ onInputKeydown, onSubmit })`, context) as {
    onInputKeydown: (event: KeyboardEvent) => void
    onSubmit: (mode: Mode) => void
  }
  return { ...handlers, mode, draft, selectedImages, selectedSkills, fileAttachments, emit, applyFileMention, applySlashCommand }
}

function keyEvent(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    isComposing: false, repeat: false, keyCode: 13, preventDefault: vi.fn(),
    ...overrides,
  } as unknown as KeyboardEvent
}

describe('Ctrl+Enter one-shot Steer', () => {
  it.each([true, false])('forces one Steer with Enter-to-send=%s and leaves Queue unchanged', (sendWithEnter) => {
    const harness = makeHarness({ sendWithEnter })
    const event = keyEvent({ ctrlKey: true })
    harness.onInputKeydown(event)
    expect(harness.emit).toHaveBeenCalledTimes(1)
    expect(harness.emit).toHaveBeenLastCalledWith('submit', expect.objectContaining({ mode: 'steer' }))
    expect(event.preventDefault).toHaveBeenCalledTimes(1)
    expect(harness.mode.value).toBe('queue')
    harness.onInputKeydown(keyEvent(sendWithEnter ? {} : { metaKey: true }))
    expect(harness.emit).toHaveBeenCalledTimes(2)
    expect(harness.emit).toHaveBeenLastCalledWith('submit', expect.objectContaining({ mode: 'queue' }))
  })

  it('sends normally with Ctrl+Enter when no turn is running', () => {
    const harness = makeHarness({ busy: false })
    harness.onInputKeydown(keyEvent({ ctrlKey: true }))
    expect(harness.emit).toHaveBeenCalledWith('submit', expect.objectContaining({ mode: 'steer' }))
  })

  it('preserves ordinary Enter settings and the existing Cmd+Enter send mode', () => {
    const queue = makeHarness()
    queue.onInputKeydown(keyEvent())
    expect(queue.emit).toHaveBeenCalledWith('submit', expect.objectContaining({ mode: 'queue' }))
    const disabledEnter = makeHarness({ sendWithEnter: false })
    disabledEnter.onInputKeydown(keyEvent())
    expect(disabledEnter.emit).not.toHaveBeenCalled()
    disabledEnter.onInputKeydown(keyEvent({ metaKey: true }))
    expect(disabledEnter.emit).toHaveBeenCalledWith('submit', expect.objectContaining({ mode: 'queue' }))
    const steer = makeHarness({ mode: 'steer' })
    steer.onInputKeydown(keyEvent())
    expect(steer.emit).toHaveBeenCalledWith('submit', expect.objectContaining({ mode: 'steer' }))
  })

  it.each([
    { shiftKey: true }, { ctrlKey: true, shiftKey: true },
    { ctrlKey: true, altKey: true }, { isComposing: true },
    { ctrlKey: true, isComposing: true }, { keyCode: 229 },
    { ctrlKey: true, keyCode: 229 }, { repeat: true },
    { ctrlKey: true, repeat: true },
  ])('does not send for modifiers, IME or repeat: %j', (overrides) => {
    const harness = makeHarness()
    harness.onInputKeydown(keyEvent(overrides))
    expect(harness.emit).not.toHaveBeenCalled()
  })

  it('does not send Ctrl+Shift+Enter when Enter-to-send is disabled', () => {
    const harness = makeHarness({ sendWithEnter: false })
    harness.onInputKeydown(keyEvent({ ctrlKey: true, shiftKey: true }))
    expect(harness.emit).not.toHaveBeenCalled()
  })

  it.each(['file', 'slash'] as const)('gives Ctrl+Enter priority over the %s candidate menu', (menu) => {
    const harness = makeHarness({ fileMenu: menu === 'file', slashMenu: menu === 'slash' })
    harness.draft.value = menu === 'file' ? '@report' : '/model'
    harness.onInputKeydown(keyEvent({ ctrlKey: true }))
    expect(harness.emit).toHaveBeenCalledWith('submit', expect.objectContaining({ text: harness.draft.value, mode: 'steer' }))
    expect(harness.applyFileMention).not.toHaveBeenCalled()
    expect(harness.applySlashCommand).not.toHaveBeenCalled()
  })

  it.each(['file', 'slash'] as const)('keeps ordinary Enter confirming the %s candidate', (menu) => {
    const harness = makeHarness({ fileMenu: menu === 'file', slashMenu: menu === 'slash' })
    harness.onInputKeydown(keyEvent())
    expect(harness.emit).not.toHaveBeenCalled()
    expect(menu === 'file' ? harness.applyFileMention : harness.applySlashCommand).toHaveBeenCalledTimes(1)
  })

  it('does not repeat a Steer submission while the key is held', () => {
    const harness = makeHarness()
    harness.onInputKeydown(keyEvent({ ctrlKey: true }))
    harness.onInputKeydown(keyEvent({ ctrlKey: true, repeat: true }))
    expect(harness.emit).toHaveBeenCalledTimes(1)
    expect(harness.mode.value).toBe('queue')
  })

  it.each(['', 'disabled draft'])('rejects an empty or unavailable composer: %s', (text) => {
    const harness = makeHarness({ canSubmit: false })
    harness.draft.value = text
    harness.onInputKeydown(keyEvent({ ctrlKey: true }))
    expect(harness.emit).not.toHaveBeenCalled()
  })

  it('preserves text images files and skills in the one-shot payload', () => {
    const harness = makeHarness()
    harness.draft.value = '  retained text  '
    harness.selectedImages.value = [{ url: '/codex-local-image?path=%2Ftmp%2Fimage.png' }]
    harness.fileAttachments.value = [{ label: 'report.txt', path: '/tmp/report.txt', fsPath: '/tmp/report.txt' }]
    harness.selectedSkills.value = [{ name: 'review', path: '/tmp/review/SKILL.md' }]
    harness.onInputKeydown(keyEvent({ ctrlKey: true }))
    expect(harness.emit).toHaveBeenCalledWith('submit', {
      text: 'retained text', mode: 'steer',
      imageUrls: ['/codex-local-image?path=%2Ftmp%2Fimage.png'],
      fileAttachments: harness.fileAttachments.value,
      skills: harness.selectedSkills.value,
    })
  })
})
