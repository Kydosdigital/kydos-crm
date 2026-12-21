import { requireWorkspace, currentRole } from "@/lib/workspace";
import { supabaseServer } from "@/lib/supabase/server";
import { Page, PageHeader, Alert } from "@/components/ui";
import MediaUpload from "./upload";
import ManageMedia from "./manage";
import Link from "next/link";

export default async function MediaPage({searchParams}: {searchParams: Promise<{folder?:string;q?:string}>}) {
 const {ws}=await requireWorkspace();
 const role=await currentRole(ws.id);
 const db=await supabaseServer();
 const {folder,q}=await searchParams;
 const folders=await db.from("media_folders").select("id,name").eq("workspace_id",ws.id).order("name");
 let query=db.from("media_assets").select("id,name,mime_type,size_bytes,object_path,folder_id").eq("workspace_id",ws.id).order("created_at",{ascending:false}).limit(200);
 if(folder) query=query.eq("folder_id",folder);
 const assets=await query;
 const rows=await Promise.all((assets.data??[]).filter(a=>!q||a.name.toLowerCase().includes(q.toLowerCase())).map(async a=>({...a,url:(await db.storage.from("crm-media").createSignedUrl(a.object_path,300)).data?.signedUrl})));
 return <Page><PageHeader title="Media library" description="Manage reusable images, videos and documents for this workspace."/>
 <Link href="/calendar" className="link">Open Social Planner</Link>
 {(folders.error||assets.error)&&<Alert tone="danger">Media storage is not available. Check the database migration.</Alert>}
 {!folders.error&&!assets.error&&role!=="client"&&<MediaUpload workspace={ws.id} folders={folders.data??[]} />}
 <form className="flex flex-wrap gap-2"><input name="q" defaultValue={q} placeholder="Search files" aria-label="Search files" className="input"/><select name="folder" defaultValue={folder??""} className="select" aria-label="Folder"><option value="">All folders</option>{(folders.data??[]).map(f=><option key={f.id} value={f.id}>{f.name}</option>)}</select><button className="btn btn-secondary">Filter</button></form>
 <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-5">{rows.map(a=><article key={a.id} className="card overflow-hidden p-3"><div className="aspect-square overflow-hidden rounded bg-sunken flex items-center justify-center">{a.url&&a.mime_type.startsWith("image/")? /* eslint-disable-next-line @next/next/no-img-element */ <img src={a.url} alt={a.name} className="h-full w-full object-cover"/>:a.url&&a.mime_type.startsWith("video/")?<video src={a.url} controls preload="metadata" className="max-h-full max-w-full"/>:<span>{a.mime_type}</span>}</div><p className="truncate font-semibold mt-2" title={a.name}>{a.name}</p><p className="text-xs text-muted">{(a.size_bytes/1048576).toFixed(2)} MB</p>{a.url&&<a href={a.url} target="_blank" rel="noreferrer" className="link">Open file</a>}{role!=="client"&&<ManageMedia asset={a} workspace={ws.id} folders={folders.data??[]}/>}</article>)}</div>
 {!rows.length&&!assets.error&&<p className="text-muted">No media found.</p>}</Page>;
}
