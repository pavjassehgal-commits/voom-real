export { uploadFingerprint, tusUploadOptions } from "../youtube/upload-client.ts";

export interface BrowserUpload {
  id:string;name:string;size:number;fingerprint:string;status:string;expiresAt:string;
}
export class BrowserUploadError extends Error { code?:string;constructor(message:string,code?:string){super(message);this.code=code;} }
export async function uploadRequest(draft:string,body:Record<string,unknown>) {
  const response=await fetch(`/api/posts/${draft}/tiktok-video-upload`,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok)throw new BrowserUploadError(data.error??"Upload could not be confirmed. Check its status before retrying.",data.code);
  return data;
}
export async function uploadStatus(draft:string,id?:string):Promise<{upload:BrowserUpload|null;maxBytes:number}> {
  const response=await fetch(`/api/posts/${draft}/tiktok-video-upload${id?`?uploadId=${id}`:""}`,{cache:"no-store"});
  const data=await response.json();if(!response.ok)throw new BrowserUploadError(data.error??"Upload status is unavailable.",data.code);
  // The server's effective limit; never fall back to a larger one.
  if(!Number.isSafeInteger(data.maxBytes) || data.maxBytes<1)throw new BrowserUploadError("Upload status is unavailable.");
  return {upload:data.upload,maxBytes:data.maxBytes};
}
