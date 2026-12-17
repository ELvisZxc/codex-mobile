import { afterEach, describe, expect, it, vi } from 'vitest'
import { compactThread, getAvailableModelIds, getOlderThreadMessages, getThreadDetail, listDirectoryComposioConnectors, resumeThread, startThreadTurn } from './codexGateway'

function mockRpcFetch(): { requests: Array<{ method: string, params: Record<string, unknown> }> } {
  const requests: Array<{ method: string, params: Record<string, unknown> }> = []

  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string'
      ? JSON.parse(init.body) as { method: string, params: Record<string, unknown> }
      : { method: '', params: {} }

    requests.push(body)

    return new Response(JSON.stringify({
      result: {
        turn: {
          id: `turn-${requests.length}`,
        },
      },
    }), {
      status: 200,
      headers: {
        'Content-Type': 'application/json',
      },
    })
  }))

  return { requests }
}

describe('startThreadTurn collaboration mode payloads', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends default collaboration mode explicitly after a plan turn', async () => {
    const { requests } = mockRpcFetch()

    await startThreadTurn('thread-1', 'make a plan', [], 'gpt-5.4', 'medium', undefined, [], 'plan')
    await startThreadTurn('thread-1', 'implement it', [], 'gpt-5.4', 'medium', undefined, [], 'default')

    expect(requests).toHaveLength(2)
    expect(requests[0].method).toBe('turn/start')
    expect(requests[0].params.collaborationMode).toEqual({
      mode: 'plan',
      settings: {
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    })
    expect(requests[1].method).toBe('turn/start')
    expect(requests[1].params.collaborationMode).toEqual({
      mode: 'default',
      settings: {
        model: 'gpt-5.4',
        reasoning_effort: 'medium',
        developer_instructions: null,
      },
    })
  })
})

describe('compactThread', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses the app-server thread compact RPC contract', async () => {
    const { requests } = mockRpcFetch()

    await compactThread('thread-1')

    expect(requests).toEqual([{
      method: 'thread/compact/start',
      params: { threadId: 'thread-1' },
    }])
  })
})

describe('listDirectoryComposioConnectors', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends search queries as query params expected by the server', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({
        data: [],
        nextCursor: null,
        total: 0,
      }), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
        },
      })
    }))

    await listDirectoryComposioConnectors('instagram', '50', 25)

    expect(requests).toEqual(['/codex-api/composio/connectors?query=instagram&cursor=50&limit=25'])
  })
})

describe('getAvailableModelIds', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses provider models without waiting for model/list when provider models are required', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      if (String(input) === '/codex-api/provider-models') {
        return new Response(JSON.stringify({
          data: ['big-pickle', 'deepseek-v4-flash-free'],
          exclusive: true,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected request ${String(input)}`)
    }))

    await expect(getAvailableModelIds({
      includeProviderModels: true,
      requireProviderModels: true,
    })).resolves.toEqual(['big-pickle', 'deepseek-v4-flash-free'])
    expect(requests).toEqual(['/codex-api/provider-models'])
  })

  it('requests models for an explicit thread provider', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      if (String(input) === '/codex-api/provider-models?provider=opencode-zen') {
        return new Response(JSON.stringify({
          data: ['big-pickle', 'ring-2.6-1t-free'],
          exclusive: true,
        }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      throw new Error(`unexpected request ${String(input)}`)
    }))

    await expect(getAvailableModelIds({
      includeProviderModels: true,
      requireProviderModels: true,
      providerId: 'opencode-zen',
    })).resolves.toEqual(['big-pickle', 'ring-2.6-1t-free'])
    expect(requests).toEqual(['/codex-api/provider-models?provider=opencode-zen'])
  })

  it('falls back to model/list when provider models are optional and unavailable', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(input))
      if (String(input) === '/codex-api/provider-models') {
        return new Response(JSON.stringify({ data: [] }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      }

      const body = typeof init?.body === 'string'
        ? JSON.parse(init.body) as { method: string }
        : { method: '' }
      expect(body.method).toBe('model/list')
      return new Response(JSON.stringify({
        result: {
          data: [
            { id: 'gpt-5.5' },
            { model: 'gpt-5.4-mini' },
          ],
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(getAvailableModelIds({
      includeProviderModels: true,
    })).resolves.toEqual(['gpt-5.5', 'gpt-5.4-mini'])
    expect(requests).toEqual(['/codex-api/provider-models', '/codex-api/rpc'])
  })
})

describe('getThreadDetail', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('reads modelProvider from the latest paginated thread result', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({
        result: {
          thread: {
            id: 'legacy-thread',
            modelProvider: 'opencode_zen',
            turns: [
              {
                id: 'turn-2',
                status: 'completed',
                items: [
                  { id: 'message-2', type: 'agentMessage', text: 'latest reply' },
                ],
              },
            ],
          },
        },
        startTurnIndex: 2,
        hasMoreOlder: true,
        nextCursor: 'older-cursor',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(getThreadDetail('legacy-thread')).resolves.toMatchObject({
      modelProvider: 'opencode_zen',
      hasMoreOlder: true,
      nextCursor: 'older-cursor',
      messages: [
        expect.objectContaining({
          id: 'message-2',
          turnId: 'turn-2',
          turnIndex: 2,
          text: 'latest reply',
        }),
      ],
    })
    expect(requests).toEqual(['/codex-api/thread-turn-page?threadId=legacy-thread&limit=10'])
  })
})

describe('getOlderThreadMessages', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses the opaque cursor and returns the page start index', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({
        result: {
          thread: {
            id: 'thread-page',
            turns: [
              {
                id: 'turn-0',
                status: 'completed',
                items: [
                  { id: 'message-0', type: 'agentMessage', text: 'older reply' },
                ],
              },
            ],
          },
        },
        startTurnIndex: 4,
        hasMoreOlder: false,
        nextCursor: null,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(getOlderThreadMessages('thread-page', 'older-cursor', 5)).resolves.toMatchObject({
      hasMoreOlder: false,
      nextCursor: null,
      startTurnIndex: 4,
      messages: [
        expect.objectContaining({
          id: 'message-0',
          turnId: 'turn-0',
          turnIndex: 4,
        }),
      ],
    })
    expect(requests).toEqual([
      '/codex-api/thread-turn-page?threadId=thread-page&limit=10&cursor=older-cursor&beforeStartTurnIndex=5',
    ])
  })
})

describe('resumeThread', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('resumes with the latest turn page instead of hydrating full history', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({
        result: {
          model: 'gpt-test',
          modelProvider: 'fasthub',
          thread: {
            id: 'resume-page-thread',
            model: 'gpt-test',
            modelProvider: 'fasthub',
            status: { type: 'idle' },
            turns: [
              {
                id: 'turn-7',
                status: 'completed',
                items: [
                  { id: 'resume-message', type: 'agentMessage', text: 'resumed latest reply' },
                ],
              },
            ],
          },
        },
        startTurnIndex: 6,
        hasMoreOlder: true,
        nextCursor: 'resume-older-cursor',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    await expect(resumeThread('resume-page-thread')).resolves.toMatchObject({
      model: 'gpt-test',
      modelProvider: 'fasthub',
      hasMoreOlder: true,
      nextCursor: 'resume-older-cursor',
      messages: [
        expect.objectContaining({
          id: 'resume-message',
          turnId: 'turn-7',
          turnIndex: 6,
        }),
      ],
    })
    expect(requests).toEqual([
      '/codex-api/thread-turn-page?threadId=resume-page-thread&limit=10&resume=1',
    ])
  })

  it('coalesces repeated resume failures for the same thread', async () => {
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response(JSON.stringify({ error: 'no rollout found for thread id missing-thread' }), {
        status: 502,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const results = await Promise.allSettled([
      resumeThread('missing-thread'),
      resumeThread('missing-thread'),
    ])

    expect(results.every((result) => result.status === 'rejected')).toBe(true)
    expect(requests).toEqual([
      '/codex-api/thread-turn-page?threadId=missing-thread&limit=10&resume=1',
    ])
  })

  it('evicts a stalled resume so later resume attempts are not pinned forever', async () => {
    vi.useFakeTimers()
    const requests: string[] = []
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Promise<Response>(() => undefined)
    }))

    const first = resumeThread('stalled-thread')
    void resumeThread('stalled-thread')
    expect(requests).toHaveLength(1)

    await vi.advanceTimersByTimeAsync(30_000)

    const retried = resumeThread('stalled-thread')
    expect(retried).not.toBe(first)
    expect(requests).toEqual([
      '/codex-api/thread-turn-page?threadId=stalled-thread&limit=10&resume=1',
      '/codex-api/thread-turn-page?threadId=stalled-thread&limit=10&resume=1',
    ])
  })
})
