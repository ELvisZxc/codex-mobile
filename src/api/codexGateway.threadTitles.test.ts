import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateThreadTitle } from './codexGateway'
import { rpcCall } from './codexRpcClient'
vi.mock('./codexRpcClient',()=>({rpcCall:vi.fn(),fetchRpcMethodCatalog:vi.fn(),fetchRpcNotificationCatalog:vi.fn(),fetchPendingServerRequests:vi.fn(),respondServerRequest:vi.fn(),subscribeRpcNotifications:vi.fn()}))
beforeEach(()=>vi.resetAllMocks())
describe('thread title RPC gateway',()=>{
  it('forwards full question and captured identity without a 300 character cutoff',async()=>{
    vi.mocked(rpcCall).mockResolvedValue({title:'MR !351 · 审查验收改动'})
    const prompt='背景'.repeat(200)+' MR !351'
    const context={threadId:'new-thread',model:'custom/model',modelProvider:'fasthub'}
    expect(await generateThreadTitle(prompt,'/tmp/project',context)).toBe('MR !351 · 审查验收改动')
    expect(rpcCall).toHaveBeenCalledWith('generate-thread-title',{prompt,cwd:'/tmp/project',...context})
  })
  it('keeps failures best-effort instead of rejecting the normal send path',async()=>{
    vi.mocked(rpcCall).mockRejectedValue(new Error('Title endpoint unavailable'))
    expect(await generateThreadTitle('question',null,{threadId:'new-thread'})).toBe('')
  })
})
