// The additive persistence acknowledgment API. Legacy setState remains synchronous;
// a widget can explicitly await a local durability barrier before confirming Save.
export const WIDGET_PERSISTENCE_SRC = `function persistenceRequest(method){
  return new Promise((resolve, reject) => {
    const reqId = ++reqSeq;
    const timer = setTimeout(() => {
      if (!pending.delete(reqId)) return;
      reject(new Error('Saving did not respond. Your changes are still pending; try again.'));
    }, 15000);
    pending.set(reqId, {
      resolve: result => { clearTimeout(timer); resolve(result); },
      reject: error => { clearTimeout(timer); reject(error); }
    });
    parent.postMessage({ __nexow:true, type:'persistence:request', reqId, method }, '*');
  });
}
const persistence = {
  flush: () => persistenceRequest('flush').then(result => {
    if (!result || result.durable !== true) throw new Error('Your changes have not been durably saved. Try again.');
    return result;
  }),
  status: () => persistenceRequest('status')
};`
