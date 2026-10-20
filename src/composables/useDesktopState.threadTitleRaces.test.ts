import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDesktopState } from './useDesktopState'
const api=vi.hoisted(()=>({
  archiveThread:vi.fn(),forkThread:vi.fn(),getAccountRateLimits:vi.fn(),getAvailableCollaborationModes:vi.fn(),
  getAvailableModelIds:vi.fn(),getCurrentModelConfig:vi.fn(),getPendingServerRequests:vi.fn(),getSkillsList:vi.fn(),
  getThreadDetail:vi.fn(),getThreadGroupsPage:vi.fn(),getThreadQueueState:vi.fn(),getThreadTitleCache:vi.fn(),
  getWorkspaceRootsState:vi.fn(),generateThreadTitle:vi.fn(),interruptThreadTurn:vi.fn(),persistThreadTitle:vi.fn(),
  renameThread:vi.fn(),replyToServerRequest:vi.fn(),resumeThread:vi.fn(),revertThreadFileChanges:vi.fn(),
  rollbackThread:vi.fn(),setCodexSpeedMode:vi.fn(),setThreadQueueState:vi.fn(),setWorkspaceRootsState:vi.fn(),
  startThread:vi.fn(),startThreadTurn:vi.fn(),subscribeCodexNotifications:vi.fn(),
}))
vi.mock('../api/codexGateway',()=>({...api,getBackgroundThreadListLimit:()=>100,pickCodexRateLimitSnapshot:()=>null}))
afterEach(()=>vi.unstubAllGlobals())

describe('automatic title native-write races',()=>{
  it.each([false,true])('serializes manual rename after an in-flight automatic write, automatic failure=%s',async(fails)=>{
    vi.resetAllMocks();const storage=new Map<string,string>()
    vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v)},removeItem:(k:string)=>{storage.delete(k)}},setTimeout:vi.fn(),clearTimeout:vi.fn()})
    const automatic='MR !351 · 审查验收改动';const manual='我的人工标题'
    let started!:()=>void;const nativeStarted=new Promise<void>((resolve)=>{started=resolve})
    let release!:()=>void;let reject!:(e:Error)=>void
    const nativeWrite=new Promise<void>((resolve,fail)=>{release=resolve;reject=fail})
    let nativeName='temporary'
    api.startThread.mockResolvedValue({threadId:'race-thread',model:'custom/model',modelProvider:'fasthub'})
    api.startThreadTurn.mockResolvedValue('turn');api.generateThreadTitle.mockResolvedValue(automatic)
    api.persistThreadTitle.mockResolvedValue(undefined)
    api.renameThread.mockImplementation(async(_id:string,name:string)=>{
      if(name===automatic){started();await nativeWrite}
      nativeName=name
    })
    const state=useDesktopState();await state.sendMessageToNewThread('MR !351 审查验收改动','/tmp/project')
    await nativeStarted
    const pendingManual=state.renameThreadById('race-thread',manual)
    expect(api.renameThread).toHaveBeenCalledTimes(1)
    if(fails)reject(new Error('Automatic write failed'));else release()
    await pendingManual
    for(let i=0;i<12;i++)await Promise.resolve()
    expect(nativeName).toBe(manual)
    expect(api.persistThreadTitle.mock.calls.at(-1)).toEqual(['race-thread',manual])
    expect(api.persistThreadTitle.mock.calls.some((row)=>row[1]===automatic)).toBe(false)
  })
  it('replaces first-line session metadata that arrives while the real summary is pending',async()=>{
    vi.resetAllMocks();const storage=new Map<string,string>()
    vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v)},removeItem:(k:string)=>{storage.delete(k)}},setTimeout:vi.fn(),clearTimeout:vi.fn()})
    const question='MR !351 请审查验收改动';const finalTitle='MR !351 · 审查验收改动'
    let finish!:(title:string)=>void
    api.startThread.mockResolvedValue({threadId:'metadata-thread',model:'chosen',modelProvider:'fasthub'})
    api.startThreadTurn.mockResolvedValue('turn');api.generateThreadTitle.mockImplementation(()=>new Promise<string>((resolve)=>{finish=resolve}))
    api.renameThread.mockResolvedValue(undefined);api.persistThreadTitle.mockResolvedValue(undefined)
    api.getThreadTitleCache.mockResolvedValue({titles:{'metadata-thread':question},order:['metadata-thread']})
    api.getThreadGroupsPage.mockResolvedValue({groups:[{projectName:'Project',threads:[{id:'metadata-thread',title:question,projectName:'Project',cwd:'/tmp/project',createdAtIso:'2026-10-20T00:00:00Z',updatedAtIso:'2026-10-20T00:00:00Z',preview:question,unread:false,inProgress:true}]}],nextCursor:null})
    api.getPendingServerRequests.mockResolvedValue([]);api.getThreadQueueState.mockResolvedValue({})
    api.getWorkspaceRootsState.mockRejectedValue(new Error('No roots'))
    api.getAvailableCollaborationModes.mockResolvedValue([{value:'default',label:'Default'}]);api.getSkillsList.mockResolvedValue([])
    api.getAccountRateLimits.mockResolvedValue(null);api.getAvailableModelIds.mockResolvedValue(['chosen'])
    api.getCurrentModelConfig.mockResolvedValue({model:'chosen',providerId:'fasthub',reasoningEffort:'none',speedMode:'standard'})
    const state=useDesktopState();await state.sendMessageToNewThread(question,'/tmp/project')
    await state.refreshAll({includeSelectedThreadMessages:false,awaitAncillaryRefreshes:true})
    finish(finalTitle);for(let i=0;i<20;i++)await Promise.resolve()
    expect(api.renameThread).toHaveBeenCalledWith('metadata-thread',finalTitle)
    expect(api.persistThreadTitle).toHaveBeenCalledWith('metadata-thread',finalTitle)
  })

  it.each(['automatic-before','automatic-after','manual-before','manual-after'])('persists once when native name notification order is %s',async(mode)=>{
    vi.resetAllMocks();const storage=new Map<string,string>()
    vi.stubGlobal('window',{localStorage:{getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>{storage.set(k,v)},removeItem:(k:string)=>{storage.delete(k)}},setTimeout:vi.fn(),clearTimeout:vi.fn()})
    let notify!:(n:{method:string;params:unknown})=>void
    api.subscribeCodexNotifications.mockImplementation((listener)=>{notify=listener;return vi.fn()})
    api.getPendingServerRequests.mockResolvedValue([])
    api.setThreadQueueState.mockResolvedValue(undefined)
    api.startThread.mockResolvedValue({threadId:'notify-thread',model:'chosen',modelProvider:'fasthub'})
    api.startThreadTurn.mockResolvedValue('turn');api.persistThreadTitle.mockResolvedValue(undefined)
    const name=mode.startsWith('manual')?'我的人工标题':'MR !351 · 审查验收改动'
    const frame={method:'thread/name/updated',params:{threadId:'notify-thread',threadName:name}}
    api.generateThreadTitle.mockResolvedValue(name)
    api.renameThread.mockImplementation(async()=>{if(mode.endsWith('before'))notify(frame)})
    const state=useDesktopState();state.startPolling()
    try{
      if(mode.startsWith('manual'))await state.renameThreadById('notify-thread',name)
      else await state.sendMessageToNewThread('MR !351 审查验收改动','/tmp/project')
      for(let i=0;i<20;i++)await Promise.resolve()
      if(mode.endsWith('after'))notify(frame)
      notify(frame)
      for(let i=0;i<12;i++)await Promise.resolve()
      expect(api.persistThreadTitle.mock.calls).toEqual([['notify-thread',name]])
      expect(api.renameThread).toHaveBeenCalledTimes(1)
    }finally{state.stopPolling()}
  })

})
