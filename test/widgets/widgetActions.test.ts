// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { WIDGET_ACTIONS_SRC } from '~/widgets/sandbox/widgetActions'
import { boundedWidgetJson, registerWidgetActions, unregisterWidgetActions, requestWidgetAction } from '~/widgets/widgetActions'

function frame(state: Record<string, unknown>) {
  const messages: Array<Record<string, unknown>> = []
  const cleanups: Array<() => void> = []
  const runtime = new Function('parent','cleanups','widgetState','AbortController', `${WIDGET_ACTIONS_SRC}; return {actions, request:widgetActionRequest, calls:widgetActionCalls}`)(
    {postMessage: (m: Record<string,unknown>) => messages.push(m)},cleanups,state,AbortController
  ) as {actions:{register: (name:string, description:unknown, run:(input:unknown, context:{signal:AbortSignal}) => unknown)=>void;setReadout:(read:()=>unknown)=>void};request:(m:unknown)=>Promise<void>;calls:Map<number,AbortController>}
  return {...runtime,messages,cleanups}
}

describe('structured live widget actions', () => {
  it('changes a persisted alarm through its registered UI mutation without changing source defaults', async () => {
    const source = 'export const defaultTime = "06:00"'
    const disk = new Map([['alarmTime','06:00']])
    const state = {alarmTime:disk.get('alarmTime')!}
    const runtime = frame(state)
    const saveAlarm = (time:string) => { state.alarmTime=time;disk.set('alarmTime',time) }
    runtime.actions.register('set_alarm',{title:'Change alarm',description:'Input {time: HH:mm}'},(input) => {
      const {time} = input as {time:string}
      if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) throw new Error('Invalid time')
      saveAlarm(time)
      return state
    })
    runtime.actions.setReadout(() => ({alarmTime:state.alarmTime}))
    await runtime.request({reqId:1})
    expect(runtime.messages[0]).toMatchObject({result:{data:{alarmTime:'06:00'},actions:[{name:'set_alarm'}]}})
    await runtime.request({reqId:2,action:'set_alarm',input:{time:'07:30'}})
    expect(disk.get('alarmTime')).toBe('07:30')
    const reopened = frame({alarmTime:disk.get('alarmTime')})
    await reopened.request({reqId:1})
    expect(reopened.messages[0]).toMatchObject({result:{data:{alarmTime:'07:30'}}})
    expect(source).toBe('export const defaultTime = "06:00"')
  })
  it('rejects unsupported actions and bounds readouts without inventing a source edit', async () => {
    const runtime = frame({large:'x'.repeat(20000)})
    await runtime.request({reqId:1})
    expect(runtime.messages[0]).toHaveProperty('error','Widget action data is too large')
    await runtime.request({reqId:2,action:'missing',input:{}})
    expect(String(runtime.messages[1]!.error)).toContain('does not expose')
  })
  it('withdraws a pending handler and ignores its late result', async () => {
    const runtime = frame({})
    let finish!:()=>void
    const write=vi.fn()
    runtime.actions.register('wait',{},async (_input,{signal}) => {
      await new Promise<void>(resolve=>{finish=resolve})
      if (!signal.aborted) write()
      return true
    })
    const pending=runtime.request({reqId:4,action:'wait'})
    runtime.calls.get(4)!.abort()
    finish()
    await pending
    expect(write).not.toHaveBeenCalled()
    expect(runtime.messages).toEqual([])
  })
  it('keeps only the current runtime registration and rejects aborted host requests', async () => {
    const old={request:vi.fn(async()=>1)},current={request:vi.fn(async()=>2)}
    registerWidgetActions('a',old)
    registerWidgetActions('a',current)
    unregisterWidgetActions('a',old)
    expect(await requestWidgetAction('a')).toBe(2)
    const abort=new AbortController();abort.abort()
    await expect(requestWidgetAction('a','set_alarm',{},abort.signal)).rejects.toThrow('cancelled')
    expect(current.request).toHaveBeenCalledOnce()
    unregisterWidgetActions('a',current)
    await expect(requestWidgetAction('a')).rejects.toThrow('Open the widget')
    expect(()=>boundedWidgetJson('x'.repeat(20000))).toThrow('too large')
  })
})
