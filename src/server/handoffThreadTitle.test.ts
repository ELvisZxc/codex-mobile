import { afterEach, describe, expect, it, vi } from 'vitest'
import { createThreadTitleGenerator } from './threadTitle'

const sourceId = '01a15804-9259-7fb2-97b8-0665d34e51f5'
const otherId = '01a15853-f081-7240-a1e2-b37ac79cc186'
const request = { threadId: 'new-visible-thread', prompt: '接手/thread/' + sourceId + '，继续任务', model: 'custom/model', modelProvider: 'fasthub' }

// sourceFixture 遵循真实 thread/read 层级；工具结果不是用户或助手的任务描述。
function sourceFixture(messages: Array<{ type: string; text?: string; content?: unknown[]; aggregatedOutput?: string }> = [
  { type: 'userMessage', content: [{ type: 'text', text: '修复会话主模型切换后的上下文窗口' }] },
  { type: 'agentMessage', text: '历史 MR !379 已合入 main，仅供背景参考。' },
  { type: 'agentMessage', text: '当前任务已提交 MR !411，继续修复模型切换时同步上下文窗口。' },
], name = '') {
  return { thread: { id: sourceId, name, turns: [{ id: 'source-turn', status: 'completed', items: messages }] } }
}

// generatorFixture 通过追加参数驱动新行为，草稿可在未实现时执行而不依赖不存在的导出。
function generatorFixture(readThread: (id: string) => Promise<unknown> = vi.fn().mockResolvedValue(sourceFixture()), summarize = vi.fn().mockResolvedValue('模型切换时同步上下文窗口')) {
  const generator = Reflect.apply(createThreadTitleGenerator, undefined, [summarize, { readThread, sourceTimeoutMs: 5000 }]) as ReturnType<typeof createThreadTitleGenerator>
  return { generator, readThread, summarize }
}
afterEach(() => vi.useRealTimers())

describe('handoff title contracts', () => {
  it.each([
    '接手/thread/' + sourceId + '，继续任务',
    '接手thread/' + sourceId + '，继续任务',
    'thread/' + sourceId,
    'threads/' + sourceId,
    '/threads/' + sourceId,
    'THREAD/' + sourceId.toUpperCase(),
    '请检查 /thread/' + sourceId + ' 的链接格式',
    'codex://threads/' + sourceId,
    '接手 codex://threads/' + sourceId + '，继续工作',
    '继承 https://codex.example/#/thread/' + sourceId + ' 的任务',
    'Take over /thread/' + sourceId + ' and continue the task',
  ])('summarizes the inherited task for %s', async (prompt) => {
    const f = generatorFixture()
    expect(await f.generator.generate({ ...request, prompt })).toBe('MR !411 · 模型切换时同步上下文窗口')
    expect(f.readThread).toHaveBeenCalledExactlyOnceWith(sourceId)
    expect(f.summarize).toHaveBeenCalledWith(expect.objectContaining({ model: request.model, modelProvider: request.modelProvider }))
    expect(f.summarize.mock.calls[0]![0].prompt).toContain('当前任务已提交 MR !411')
  })
  it.each([
    '请检查 thread 的作用',
    '接手 mythread/' + sourceId,
    '接手 other-threads/' + sourceId,
    '接手thread/' + sourceId + 'bad',
    '接手 /thread/not-a-real-thread，继续工作',
    'thread/' + sourceId + ' 和 threads/' + otherId,
    '接手/thread/' + sourceId + ' 和 /thread/' + otherId + '，继续任务',
  ])('does not read history for invalid or ambiguous input: %s', async (prompt) => {
    const f = generatorFixture()
    expect(await f.generator.generate({ ...request, prompt })).toBe('模型切换时同步上下文窗口')
    expect(f.readThread).not.toHaveBeenCalled()
    expect(f.summarize).toHaveBeenCalledWith({ ...request, prompt })
  })
  it.each([
    { id: '01a15d6c-a9eb-7fc3-97a3-643ebbb5d6af', reference: 'MR !410', task: '客户端凭据自动续期与 helper 超时验证' },
    { id: '01a15d28-0177-79a2-946c-c973906a1206', reference: 'MR !411', task: '模型切换时同步上下文窗口' },
  ])('inherits the actual bare-thread handoff task for $reference', async ({ id, reference, task }) => {
    const readThread = vi.fn().mockResolvedValue({ thread: {
      id, name: reference + ' · ' + task,
      turns: [{ id: 'source-turn', status: 'completed', items: [{ type: 'agentMessage', text: '继续验证当前功能。' }] }],
    } })
    const summarize = vi.fn().mockResolvedValue(task)
    const f = generatorFixture(readThread, summarize)
    const prompt = '接手thread/' + id + '，继续任务。注意：本线程必须遵守以下 SSE 断流规避规则，适用于所有后续轮次。'
    expect(await f.generator.generate({ ...request, prompt })).toBe(reference + ' · ' + task)
    expect(readThread).toHaveBeenCalledExactlyOnceWith(id)
    expect(summarize.mock.calls[0]![0].prompt).toContain('Source task title: ' + reference)
    expect(summarize.mock.calls[0]![0].prompt).not.toContain('SSE 断流规避规则')
  })
  it('does not read itself and accepts duplicated references to the same source', async () => {
    const f = generatorFixture()
    await f.generator.generate({ ...request, threadId: sourceId })
    expect(f.readThread).not.toHaveBeenCalled()
    expect(await f.generator.generate({ ...request, prompt: request.prompt + '；来源 codex://threads/' + sourceId })).toBe('MR !411 · 模型切换时同步上下文窗口')
    expect(f.readThread).toHaveBeenCalledExactlyOnceWith(sourceId)
  })
  it('preserves the new first question explicit reference over the source reference', async () => {
    const f = generatorFixture()
    expect(await f.generator.generate({ ...request, prompt: request.prompt + '，本次处理 MR !512' })).toBe('MR !512 · 模型切换时同步上下文窗口')
    expect(f.readThread).toHaveBeenCalledTimes(1)
  })
  it('chooses the latest task instead of an earlier historical MR', async () => {
    const f = generatorFixture()
    expect(await f.generator.generate(request)).toBe('MR !411 · 模型切换时同步上下文窗口')
  })
  it('excludes tool, reasoning, quoted, code and merged-background references', async () => {
    const fence = String.fromCharCode(96).repeat(3)
    const f = generatorFixture(vi.fn().mockResolvedValue(sourceFixture([
      { type: 'agentMessage', text: '当前任务是 MR !411，修复模型切换窗口。' },
      { type: 'commandExecution', aggregatedOutput: 'MR !999' },
      { type: 'reasoning', text: 'MR !998' },
      { type: 'agentMessage', text: '> 历史 MR !997\n' + fence + 'text\nMR !996\n' + fence + '\n历史 MR !995 已合入 main，作为背景参考。' },
    ])))
    expect(await f.generator.generate(request)).toBe('MR !411 · 模型切换时同步上下文窗口')
    const prompt = f.summarize.mock.calls[0]![0].prompt
    for (const excluded of ['!999', '!998', '!997', '!996']) expect(prompt).not.toContain(excluded)
  })
  it('does not guess a reference from a message containing different MRs', async () => {
    const f = generatorFixture(vi.fn().mockResolvedValue(sourceFixture([
      { type: 'agentMessage', text: 'MR !411 与 MR !410 都需要比较，尚未确定继续哪一个。' },
    ])))
    expect(await f.generator.generate(request)).toBe('模型切换时同步上下文窗口')
  })
  it('uses a source title reference if recent task text contains no reference', async () => {
    const f = generatorFixture(vi.fn().mockResolvedValue(sourceFixture([
      { type: 'agentMessage', text: '继续处理上下文窗口的同步逻辑。' },
    ], 'MR !411 · 模型上下文窗口同步')))
    expect(await f.generator.generate(request)).toBe('MR !411 · 模型切换时同步上下文窗口')
  })
  it('summarizes inherited work even when it has no issue or MR reference', async () => {
    const f = generatorFixture(vi.fn().mockResolvedValue(sourceFixture([
      { type: 'agentMessage', text: '当前在修复上下文窗口同步，尚未创建合并请求。' },
    ])))
    expect(await f.generator.generate(request)).toBe('模型切换时同步上下文窗口')
    expect(f.summarize.mock.calls[0]![0].prompt).toContain('上下文窗口同步')
  })
  it.each([
    () => Promise.reject(new Error('Source unavailable')),
    () => Promise.resolve({ thread: { id: otherId, name: 'MR !999', turns: [] } }),
    () => Promise.resolve({ thread: { id: sourceId, name: '', turns: [] } }),
    () => Promise.resolve({ malformed: true }),
  ])('falls back when source data is unavailable or unverified', async (read) => {
    const f = generatorFixture(vi.fn(read))
    expect(await f.generator.generate(request)).toBe('模型切换时同步上下文窗口')
    expect(f.summarize).toHaveBeenCalledExactlyOnceWith(request)
  })
  it('bounds source lookup time and ignores late source responses', async () => {
    vi.useFakeTimers()
    let resolveSource!: (value: unknown) => void
    const f = generatorFixture(vi.fn(() => new Promise((resolve) => { resolveSource = resolve })))
    const result = f.generator.generate(request)
    await vi.advanceTimersByTimeAsync(5000)
    expect(await result).toBe('模型切换时同步上下文窗口')
    expect(f.readThread).toHaveBeenCalledTimes(1)
    expect(f.summarize).toHaveBeenCalledExactlyOnceWith(request)
    resolveSource(sourceFixture())
    await Promise.resolve()
    expect(f.summarize).toHaveBeenCalledTimes(1)
  })
  it('coalesces source reads and summaries and caches the successful title', async () => {
    let resolveSource!: (value: unknown) => void
    const f = generatorFixture(vi.fn(() => new Promise((resolve) => { resolveSource = resolve })))
    const one = f.generator.generate(request)
    const two = f.generator.generate(request)
    await Promise.resolve()
    expect(f.readThread).toHaveBeenCalledExactlyOnceWith(sourceId)
    resolveSource(sourceFixture())
    expect(await one).toBe('MR !411 · 模型切换时同步上下文窗口')
    expect(await two).toBe(await one)
    expect(await f.generator.generate(request)).toBe(await one)
    expect(f.readThread).toHaveBeenCalledTimes(1)
    expect(f.summarize).toHaveBeenCalledTimes(1)
  })
  it('bounds source reads under the existing two-job concurrency limit', async () => {
    vi.useFakeTimers()
    const f = generatorFixture(vi.fn(() => new Promise(() => undefined)))
    const one = f.generator.generate(request)
    const two = f.generator.generate({ ...request, threadId: 'second' })
    expect(await f.generator.generate({ ...request, threadId: 'third' })).toBe('')
    expect(f.readThread).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5000)
    await Promise.all([one, two])
  })
  it('keeps recent task context and caps model input at 4000 Unicode characters', async () => {
    const old = Array.from({ length: 20 }, (_, i) => ({ type: 'agentMessage', text: '旧步骤' + i + '：' + '背景'.repeat(3000) }))
    const f = generatorFixture(vi.fn().mockResolvedValue(sourceFixture([
      ...old,
      { type: 'agentMessage', text: '当前任务是 MR !411：切换模型时同步上下文窗口。' },
    ])))
    expect(await f.generator.generate(request)).toBe('MR !411 · 模型切换时同步上下文窗口')
    const prompt = f.summarize.mock.calls[0]![0].prompt
    expect(Array.from(prompt).length).toBeLessThanOrEqual(4000)
    expect(prompt).toContain('当前任务是 MR !411')
    expect(prompt).not.toContain('旧步骤0：')
  })
})
