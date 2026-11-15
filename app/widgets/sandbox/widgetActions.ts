// Host-initiated structured read/action protocol. Runs inside the sandbox closure.
export const WIDGET_ACTIONS_SRC = `
const widgetActions = new Map();
const widgetActionCalls = new Map();
let widgetReadout = null;
function boundedActionValue(value, cap){
  const text = JSON.stringify(value === undefined ? null : value);
  if (text.length > cap) throw new Error('Widget action data is too large');
  return JSON.parse(text);
}
const actions = Object.freeze({
  register(name, descriptor, handler){
    if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/.test(name) || typeof handler !== 'function') throw new Error('Invalid widget action');
    if (widgetActions.size >= 24 && !widgetActions.has(name)) throw new Error('Too many widget actions');
    const entry = { title: String(descriptor && descriptor.title || name).slice(0,120), description: String(descriptor && descriptor.description || '').slice(0,400), handler };
    widgetActions.set(name, entry);
    const remove = () => { if(widgetActions.get(name) === entry) widgetActions.delete(name); };
    cleanups.push(remove);
    return remove;
  },
  setReadout(read){
    if (typeof read !== 'function') throw new Error('Readout must be a function');
    widgetReadout = read;
    const remove = () => { if(widgetReadout === read) widgetReadout = null; };
    cleanups.push(remove);
    return remove;
  }
});
async function widgetActionRequest(m){
  const controller = new AbortController();
  widgetActionCalls.set(m.reqId, controller);
  try {
    let result;
    if (!m.action) {
      result = { observedAt: Date.now(), data: boundedActionValue(widgetReadout ? await widgetReadout() : widgetState, 10000), actions: Array.from(widgetActions, ([name, entry]) => ({name, title:entry.title, description:entry.description})) };
    } else {
      const entry = widgetActions.get(m.action);
      if (!entry) throw new Error('This widget does not expose that action. Add a compatible action interface before changing its data; do not rewrite defaults.');
      const input = boundedActionValue(m.input, 8000);
      if (controller.signal.aborted) return;
      result = await entry.handler(input, {signal: controller.signal});
    }
    if (!controller.signal.aborted) parent.postMessage({__nexow:true, type:'actions:result', reqId:m.reqId, result:boundedActionValue(result,16000)}, '*');
  } catch(err) {
    if (!controller.signal.aborted) parent.postMessage({__nexow:true, type:'actions:result', reqId:m.reqId, error:String(err && err.message || err).slice(0,600)}, '*');
  } finally { widgetActionCalls.delete(m.reqId); }
}
`
