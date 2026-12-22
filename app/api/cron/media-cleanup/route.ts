import {mediaCleanup} from "@/lib/media-cleanup";

export const maxDuration=60;
export const dynamic="force-dynamic";

export async function GET(req:Request){
 const secret=process.env.CRON_SECRET;
 if(!secret||req.headers.get("authorization")!==`Bearer ${secret}`) return new Response("Unauthorized",{status:401});
 try{
  const result=await mediaCleanup();
  return Response.json(result);
 }catch{
  return Response.json({error:"Media cleanup unavailable"},{status:503});
 }
}
