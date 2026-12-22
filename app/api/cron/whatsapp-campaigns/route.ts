import {recordMarketingWorkerResult} from "@/lib/marketingWorkerHealth";
import {timingSafeEqual} from "node:crypto";
import {processWhatsAppQueue} from "@/lib/whatsappCampaignQueue";
export const maxDuration=60;
export async function GET(req:Request){
 const secret=process.env.CRON_SECRET,supplied=Buffer.from(req.headers.get("authorization")??""),expected=Buffer.from(`Bearer ${secret??""}`);
 if(!secret||supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return new Response("Unauthorized",{status:401});
 const startedAt=new Date().toISOString();
 try{const result=await processWhatsAppQueue();await recordMarketingWorkerResult("whatsapp_campaign",startedAt,result.enabled?"ok":"paused");return Response.json(result);}
 catch{await recordMarketingWorkerResult("whatsapp_campaign",startedAt,"failed");return Response.json({error:"Campaign queue sweep failed; inspect logs before retrying."},{status:500});}
}
