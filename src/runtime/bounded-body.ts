import {copyBytes} from "../proxy/byte-stream";

/** One bounded UTF-8 read of a request body. The caller names its own rejection. */
export async function readBoundedText(request:Pick<Request,"body">,options:{maxBytes:number;timeoutMs?:number;reject:()=>Error}):Promise<string> {
  const reader=request.body?.getReader();if(!reader)throw options.reject();
  const chunks:Uint8Array[]=[];let size=0;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const timeout=options.timeoutMs===undefined?null
    :new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(options.reject()),options.timeoutMs);});
  try {
    for(;;){
      const chunk=await (timeout?Promise.race([reader.read(),timeout]):reader.read());
      if(chunk.done)break;size+=chunk.value.byteLength;if(size>options.maxBytes)throw options.reject();chunks.push(chunk.value);
    }
    return new TextDecoder("utf-8",{fatal:true}).decode(copyBytes(chunks,size));
  // One side of a cloned body finishes cancelling only when the other side does, so this does not wait.
  } catch {void reader.cancel().catch(()=>undefined);throw options.reject();} finally {if(timer!==undefined)clearTimeout(timer);reader.releaseLock();}
}
