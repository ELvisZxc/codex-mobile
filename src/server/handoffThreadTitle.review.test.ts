import { describe, expect, it, vi } from 'vitest'
import { createThreadTitleGenerator, runEphemeralTitleSummary, type TitleRpcClient } from './threadTitle'

const sourceId = '01a15804-9259-7fb2-97b8-0665d34e51f5'
const request = { threadId: 'review-thread', prompt: '接手/thread/' + sourceId + '，继续工作' }

// source 返回最小但真实的来源结构，审查用例不修改冻结契约。
function source(text: string) {
  return { thread: { id: sourceId, name: '', turns: [{ id: 'source-turn', items: [{ type: 'agentMessage', text }] }] } }
}

describe('handoff title review regressions', () => {
  it('recognizes a MR number formatted separately with Markdown emphasis', async () => {
    const summarize = vi.fn().mockResolvedValue('修复窗口同步')
    const generator = createThreadTitleGenerator(summarize, { readThread: async () => source('当前任务是 MR **!411**，修复模型切换后的窗口同步。') })
    expect(await generator.generate(request)).toBe('MR !411 · 修复窗口同步')
  })
  it('keeps a task about conversation history instead of treating its topic as old background', async () => {
    const summarize = vi.fn().mockResolvedValue('修复历史记录刷新')
    const generator = createThreadTitleGenerator(summarize, { readThread: async () => source('当前任务 MR !411：修复历史记录刷新。') })
    expect(await generator.generate(request)).toBe('MR !411 · 修复历史记录刷新')
  })
  it.each(['MR !411 · 修复窗口同步', 'MR **!411**：修复窗口同步'])('strips a duplicated leading reference from summary %s', async (summary) => {
    const generator = createThreadTitleGenerator(async () => summary, { readThread: async () => source('当前任务 MR !411：修复窗口同步。') })
    expect(await generator.generate(request)).toBe('MR !411 · 修复窗口同步')
  })
})


describe('handoff title protocol instructions', () => {
  it.each([true, false])('uses concrete-task instructions only for inherited context: %s', async (inherited) => {
    let listener: ((value: { method: string; params: unknown }) => void) | undefined
    let instructions = ''
    // 此客户端只模拟既有临时摘要协议，验证实际传入的模型指令而不是源码文本。
    const client: TitleRpcClient = {
      async rpc(method, params) {
        if (method === 'config/read') return { config: { mcp_servers: {} } }
        if (method === 'thread/start') {
          instructions = String((params as Record<string, unknown>).baseInstructions)
          return { thread: { id: 'ephemeral-review' } }
        }
        queueMicrotask(() => {
          listener?.({ method: 'item/completed', params: { threadId: 'ephemeral-review', item: { type: 'agentMessage', text: '{"title":"修复窗口同步"}' } } })
          listener?.({ method: 'turn/completed', params: { threadId: 'ephemeral-review', turn: { status: 'completed' } } })
        })
        return { turn: { id: 'summary' } }
      },
      onNotification(callback) { listener = callback; return () => { listener = undefined } },
      dispose() { listener = undefined },
    }
    const prompt = inherited ? 'Task continued from the referenced conversation (newest messages first):\n当前任务是窗口同步。' : '请检查普通窗口问题'
    expect(await runEphemeralTitleSummary({ ...request, prompt }, client, { cwd: '/tmp' })).toBe('修复窗口同步')
    expect(instructions.includes('concrete underlying feature or bug')).toBe(inherited)
  })
})
