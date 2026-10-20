import { afterEach, describe, expect, it, vi } from 'vitest'
import { runEphemeralTitleSummary, type TitleRpcClient } from './threadTitle'

type Notification={method:string;params:unknown}
const request={threadId:'visible-thread',prompt:'请检查 MR !351 登录问题',model:'custom/model',modelProvider:'fasthub'}
function fixture(mode:'success'|'failed'|'tool'|'pending'='success') {
  const listeners=new Set<(n:Notification)=>void>()
  const emit=(n:Notification)=>listeners.forEach((listener)=>listener(n))
  const rpc=vi.fn(async (method:string,_params:unknown):Promise<unknown>=>{
    if(method==='config/read')return {config:{mcp_servers:{fastctx:{enabled:true}}}}
    if(method==='thread/start')return {thread:{id:'ephemeral-title'}}
    if(method==='turn/start'){
      queueMicrotask(()=>{
        if(mode==='pending')return
        if(mode==='tool'){emit({method:'item/started',params:{threadId:'ephemeral-title',item:{type:'commandExecution'}}});return}
        emit({method:'item/completed',params:{threadId:'other-thread',item:{type:'agentMessage',text:'wrong'}}})
        emit({method:'item/completed',params:{threadId:'ephemeral-title',item:{type:'agentMessage',text:'{"title":"排查登录失败"}'}}})
        emit({method:'turn/completed',params:{threadId:'ephemeral-title',turn:{status:mode==='failed'?'failed':'completed'}}})
      })
      return {turn:{id:'summary-turn'}}
    }
    throw new Error('Unexpected fixture RPC')
  })
  const dispose=vi.fn()
  const client:TitleRpcClient={rpc,onNotification(listener){listeners.add(listener);return()=>{listeners.delete(listener)}},dispose}
  return {client,rpc,dispose,listeners}
}
afterEach(()=>vi.useRealTimers())

describe('ephemeral title summary contracts',()=>{
  it('uses an isolated ephemeral read-only thread with the selected provider',async()=>{
    const f=fixture()
    expect(await runEphemeralTitleSummary(request,f.client,{cwd:'/tmp/title-fixture'})).toBe('排查登录失败')
    const start=f.rpc.mock.calls.find(([m])=>m==='thread/start')![1] as Record<string,unknown>
    expect(start).toMatchObject({ephemeral:true,sandbox:'read-only',approvalPolicy:'never',cwd:'/tmp/title-fixture',model:request.model,modelProvider:request.modelProvider})
    const config=start.config as Record<string,unknown>
    expect(config['features.memories']).toBe(false);expect(config['features.hooks']).toBe(false)
    expect(config['features.shell_tool']).toBe(false);expect(config['features.unified_exec']).toBe(false)
    expect(config['project_doc_max_bytes']).toBe(0);expect(config['web_search']).toBe('disabled')
    expect(config['mcp_servers.fastctx.enabled']).toBe(false)
    const turn=f.rpc.mock.calls.find(([m])=>m==='turn/start')![1] as Record<string,unknown>
    expect(turn.threadId).toBe('ephemeral-title');expect(turn.threadId).not.toBe(request.threadId)
    expect(turn.outputSchema).toMatchObject({type:'object',required:['title'],additionalProperties:false})
    expect(f.dispose).toHaveBeenCalledTimes(1);expect(f.listeners.size).toBe(0)
  })
  it.each(['failed','tool'] as const)('rejects %s turns and always disposes the worker',async(mode)=>{
    const f=fixture(mode)
    await expect(runEphemeralTitleSummary(request,f.client,{cwd:'/tmp/title-fixture'})).rejects.toThrow()
    expect(f.dispose).toHaveBeenCalledTimes(1);expect(f.listeners.size).toBe(0)
  })
  it('bounds pending model time without wall-clock sleeps',async()=>{
    vi.useFakeTimers();const f=fixture('pending')
    const result=runEphemeralTitleSummary(request,f.client,{cwd:'/tmp/title-fixture',timeoutMs:45000})
    const rejected=expect(result).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(45000);await rejected
    expect(f.dispose).toHaveBeenCalledTimes(1);expect(f.listeners.size).toBe(0)
  })
  it('disposes on initial protocol failure as well',async()=>{
    const f=fixture();f.rpc.mockRejectedValueOnce(new Error('Initialize failed'))
    await expect(runEphemeralTitleSummary(request,f.client,{cwd:'/tmp/title-fixture'})).rejects.toThrow('Initialize failed')
    expect(f.dispose).toHaveBeenCalledTimes(1)
  })
})
