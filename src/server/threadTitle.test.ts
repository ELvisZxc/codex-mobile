import { describe, expect, it, vi } from 'vitest'
import { createThreadTitleGenerator, parseThreadTitleRequest } from './threadTitle'

const request={threadId:'new-thread',prompt:'请检查 MR !351 登录问题',model:'custom/model',modelProvider:'fasthub'}

describe('issue-aware title generator contracts', () => {
  it('validates input before invoking downstream work', async () => {
    expect(parseThreadTitleRequest({prompt:'question'})).toBeNull()
    expect(parseThreadTitleRequest({threadId:'x',prompt:{text:'bad'}})).toBeNull()
    expect(parseThreadTitleRequest({...request,prompt:'  '})).toBeNull()
    expect(parseThreadTitleRequest(request)).toEqual(request)
    const summarize=vi.fn()
    expect(await createThreadTitleGenerator(summarize).generate({...request,prompt:''})).toBe('')
    expect(summarize).not.toHaveBeenCalled()
  })
  it('preserves the selected model/provider and formats a real summary', async () => {
    const summarize=vi.fn().mockResolvedValue('排查登录失败')
    const generate=createThreadTitleGenerator(summarize)
    expect(await generate.generate(request)).toBe('MR !351 · 排查登录失败')
    expect(summarize).toHaveBeenCalledWith(request)
  })
  it('extracts from the complete question while bounding model input', async () => {
    const summarize=vi.fn().mockResolvedValue('排查登录失败')
    const question='背景'.repeat(2200)+' Issue #456'
    expect(await createThreadTitleGenerator(summarize).generate({...request,prompt:question})).toBe('Issue #456 · 排查登录失败')
    expect(Array.from(summarize.mock.calls[0]![0].prompt)).toHaveLength(4000)
  })
  it('coalesces duplicate in-flight requests and reuses the successful result', async () => {
    let finish!:(s:string)=>void
    const summarize=vi.fn(()=>new Promise<string>((resolve)=>{finish=resolve}))
    const generate=createThreadTitleGenerator(summarize)
    const one=generate.generate(request);const two=generate.generate(request)
    await Promise.resolve();finish('排查登录失败')
    expect(await one).toBe(await two)
    expect(await generate.generate(request)).toBe('MR !351 · 排查登录失败')
    expect(summarize).toHaveBeenCalledTimes(1)
  })
  it('does not retain failed or empty results as successful titles', async () => {
    const summarize=vi.fn().mockRejectedValueOnce(new Error('Provider unavailable')).mockResolvedValueOnce('  ').mockResolvedValue('排查登录失败')
    const generate=createThreadTitleGenerator(summarize)
    expect(await generate.generate(request)).toBe('')
    expect(await generate.generate(request)).toBe('')
    expect(await generate.generate(request)).toBe('MR !351 · 排查登录失败')
    expect(summarize).toHaveBeenCalledTimes(3)
  })
  it('limits simultaneous workers without blocking ordinary conversations', async () => {
    const finish:Array<(s:string)=>void>=[]
    const summarize=vi.fn(()=>new Promise<string>((resolve)=>finish.push(resolve)))
    const generate=createThreadTitleGenerator(summarize)
    const first=generate.generate(request);const second=generate.generate({...request,threadId:'second'})
    expect(await generate.generate({...request,threadId:'third'})).toBe('')
    expect(summarize).toHaveBeenCalledTimes(2)
    finish.forEach((resolve)=>resolve('排查登录失败'));await Promise.all([first,second])
  })
  it('bounds retained successful jobs', async () => {
    const summarize=vi.fn().mockResolvedValue('排查登录失败');const generate=createThreadTitleGenerator(summarize)
    for(let i=0;i<130;i++)await generate.generate({...request,threadId:String(i)})
    await generate.generate({...request,threadId:'0'})
    expect(summarize).toHaveBeenCalledTimes(131)
  })
})
