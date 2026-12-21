"use client";
import {createBrowserClient} from "@supabase/ssr";
import {useRouter} from "next/navigation";
import {useState,useRef} from "react";
const allowed=["image/jpeg","image/png","image/webp","image/gif","video/mp4","video/quicktime","application/pdf"];
export default function MediaUpload({workspace,folders}:{workspace:string;folders:{id:string;name:string}[]}) {
 const router=useRouter();const [busy,setBusy]=useState(false);const [message,setMessage]=useState("");const [folder,setFolder]=useState("");const [name,setName]=useState("");const input=useRef<HTMLInputElement>(null);const lock=useRef(false);
 const db=()=>createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
 async function upload(files:File[]) {
 if(lock.current||!files.length)return;lock.current=true;setBusy(true);setMessage("");
 const errors:string[]=[];let count=0;
 try {const client=db();for(const file of files){
 if(!allowed.includes(file.type)||file.size<1||file.size>52428800||file.name.length>255){errors.push(file.name+": unsupported format or size");continue;}
 const id=crypto.randomUUID();const path=workspace+"/"+id;
 const {error:meta}=await client.from("media_assets").insert({id,workspace_id:workspace,folder_id:folder||null,name:file.name,object_path:path,mime_type:file.type,size_bytes:file.size});
 if(meta){errors.push(file.name+": "+meta.message);continue;}
 const {error}=await client.storage.from("crm-media").upload(path,file,{contentType:file.type,upsert:false});
 // Confirm availability against the database view, even when the upload
 // response is ambiguous (the object might have been committed).
 const {data:ready,error:verification}=await client.from("ready_media_assets").select("id").eq("workspace_id",workspace).eq("id",id).maybeSingle();
 if(ready&&!verification){count++;}else{errors.push(file.name+": "+(error?.message??verification?.message??"Upload could not be verified")+" (not available in the library; record retained for reconciliation)");}
 }}catch(e){errors.push(String(e));}finally{lock.current=false;setBusy(false);setMessage(count+" uploaded. "+errors.join("; "));router.refresh();if(input.current)input.current.value="";}
 }
 async function createFolder(){if(lock.current||!name.trim())return;lock.current=true;setBusy(true);try{const {error}=await db().from("media_folders").insert({workspace_id:workspace,name:name.trim()});setMessage(error?error.message:"Folder created");if(!error){setName("");router.refresh();}}catch(e){setMessage(String(e));}finally{lock.current=false;setBusy(false);}}
 return <section className="card p-4 flex flex-col gap-3"><div className="flex flex-wrap gap-2"><input className="input" value={name} onChange={e=>setName(e.target.value)} placeholder="New folder name" aria-label="New folder name" maxLength={200}/><button className="btn btn-secondary" disabled={busy||!name.trim()} onClick={createFolder}>Create folder</button></div><label>Upload destination<select className="select" value={folder} onChange={e=>setFolder(e.target.value)} disabled={busy}><option value="">Root library</option>{folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select></label><div className="rounded-lg border-2 border-dashed border-line p-8 text-center" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();void upload(Array.from(e.dataTransfer.files));}}><p>Drop images, videos or PDFs here</p><p className="text-xs text-muted">Up to 50 MB per file</p><input ref={input} type="file" multiple accept={allowed.join(",")} className="hidden" onChange={e=>void upload(Array.from(e.target.files??[]))}/><button className="btn btn-primary mt-3" disabled={busy} onClick={()=>input.current?.click()}>{busy?"Working...":"Choose files"}</button></div><p role="status" className="text-sm">{message}</p></section>;
}
