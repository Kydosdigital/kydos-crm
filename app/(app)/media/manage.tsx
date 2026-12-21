"use client";
import {createBrowserClient} from "@supabase/ssr";
import {useRouter} from "next/navigation";
import {useState} from "react";
export default function ManageMedia({asset,workspace,folders}:{asset:{id:string;name:string;folder_id:string|null};workspace:string;folders:{id:string;name:string}[]}) {
 const router=useRouter();
 const [name,setName]=useState(asset.name),[folder,setFolder]=useState(asset.folder_id??""),[busy,setBusy]=useState(false),[message,setMessage]=useState("");
 async function save(){if(busy||!name.trim())return;setBusy(true);setMessage("");try{
 const db=createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!,process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
 const {data,error}=await db.from("media_assets").update({name:name.trim(),folder_id:folder||null}).eq("workspace_id",workspace).eq("id",asset.id).select("id").single();
 if(error||!data)throw new Error(error?.message??"File not found");
 setMessage("Saved");router.refresh();
 }catch(e){setMessage(String(e));}finally{setBusy(false);}}
 return <details className="mt-2"><summary className="cursor-pointer text-sm">Manage file</summary><div className="flex flex-col gap-2 mt-2"><input className="input" aria-label="File name" value={name} maxLength={255} onChange={e=>setName(e.target.value)}/><select className="select" aria-label="Move to folder" value={folder} onChange={e=>setFolder(e.target.value)}><option value="">Root library</option>{folders.map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select><button className="btn btn-secondary" disabled={busy||!name.trim()} onClick={save}>{busy?"Saving...":"Save changes"}</button><p role="status" className="text-xs">{message}</p></div></details>;
}
