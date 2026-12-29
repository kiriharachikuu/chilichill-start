interface Widget {
  render(node:HTMLElement,options:Record<string,unknown>):string;
  remove(id:string):void;
}
let loading:Promise<Widget>|undefined;
function load(){
  return loading??=new Promise<Widget>((resolve,reject)=>{
    const script=document.createElement('script');
    const timeout=setTimeout(fail,15000);
    function fail(){clearTimeout(timeout);script.remove();loading=undefined;reject()}
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.onerror=fail;
    script.onload=()=>{
      clearTimeout(timeout);
      const widget=(window as Window & {turnstile?:Widget}).turnstile;
      if(widget)resolve(widget);else fail();
    };
    document.head.append(script);
  });
}
export async function challenge(sitekey:string,action:string,signal?:AbortSignal|null){
  const widget=await load();
  if(signal?.aborted)throw new Error('cancelled');
  const dialog=document.createElement('dialog');
  dialog.className='m-auto rounded-2xl p-5 backdrop:bg-black/50';
  dialog.setAttribute('aria-label','人机验证');
  const node=document.createElement('div');
  const cancel=document.createElement('button');
  cancel.textContent='取消验证';
  dialog.append(node,cancel);
  document.body.append(dialog);
  let id:string|undefined;
  let timer:number|undefined;
  const close=()=>dialog.close();
  try{
    dialog.showModal();
    return await new Promise<string>((resolve,reject)=>{
      cancel.onclick=close;
      dialog.onclose=()=>reject();
      signal?.addEventListener('abort',close);
      timer=window.setTimeout(close,180000);
      id=widget.render(node,{sitekey,action,theme:'auto',size:innerWidth<380?'compact':'normal',callback:resolve,'error-callback':close,'expired-callback':close,'timeout-callback':close});
    });
  }finally{
    clearTimeout(timer);
    signal?.removeEventListener('abort',close);
    if(id)widget.remove(id);
    dialog.remove();
  }
}
