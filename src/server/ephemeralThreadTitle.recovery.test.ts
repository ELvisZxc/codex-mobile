import { afterEach, describe, expect, it, vi } from 'vitest'
import { runEphemeralTitleSummary, type TitleRpcClient } from './threadTitle'
afterEach(()=>vi.useRealTimers())
const request={threadId:'visible',prompt:'MR !351 审查改动',model:'chosen',modelProvider:'fasthub'}

describe('ephemeral title lifecycle recovery',()=>{
  it('rejects approval immediately even if a startup RPC has not returned',async()=>{
    vi.useFakeTimers();let notify!:(n:{method:string;params:unknown})=>void
    let started!:()=>void;const stage=new Promise<void>((resolve)=>{started=resolve})
    const dispose=vi.fn();const unsubscribe=vi.fn()
    const client:TitleRpcClient={
      async rpc(method){if(method==='config/read')return {config:{}};started();return new Promise(()=>{})},
      onNotification(listener){notify=listener;return unsubscribe},dispose,
    }
    let outcome='pending'
    const result=runEphemeralTitleSummary(request,client,{cwd:'/tmp/title-fixture'}).then(()=>{outcome='resolved'},()=>{outcome='rejected'})
    await stage;notify({method:'server/request',params:{id:1,method:'item/commandExecution/requestApproval'}})
    for(let i=0;i<16;i++)await Promise.resolve()
    try{expect(outcome).toBe('rejected');expect(dispose).toHaveBeenCalledTimes(1);expect(unsubscribe).toHaveBeenCalledTimes(1)}
    finally{await vi.runAllTimersAsync();await result}
  })
  it('does not start a turn when a thread-start response arrives after timeout',async()=>{
    vi.useFakeTimers();let release!:(value:unknown)=>void;let started!:()=>void
    const stage=new Promise<void>((resolve)=>{started=resolve})
    const rpc=vi.fn(async(method:string):Promise<unknown>=>{
      if(method==='config/read')return {config:{}}
      if(method==='thread/start'){started();return new Promise((resolve)=>{release=resolve})}
      return {}
    })
    const client:TitleRpcClient={rpc,onNotification(){return()=>{}},dispose:vi.fn()}
    const result=runEphemeralTitleSummary(request,client,{cwd:'/tmp/title-fixture'})
    const rejected=expect(result).rejects.toThrow('timed out')
    await stage;await vi.advanceTimersByTimeAsync(45000);await rejected
    release({thread:{id:'late-ephemeral'}})
    for(let i=0;i<16;i++)await Promise.resolve()
    expect(rpc.mock.calls.some(([method])=>method==='turn/start')).toBe(false)
    expect(client.dispose).toHaveBeenCalledTimes(1)
  })
})
