import {processMetaPublishing} from "@/lib/meta-publish";
export const maxDuration=60;
export const dynamic="force-dynamic";
export async function GET(req:Request){
 const secret=process.env.CRON_SECRET;
 if(!secret||req.headers.get("authorization")!==`Bearer ${secret}`)return new Response("Unauthorized",{status:401});
 try{return Response.json(await processMetaPublishing());}
 catch{return Response.json({error:"Publication processing unavailable"},{status:503});}
}
