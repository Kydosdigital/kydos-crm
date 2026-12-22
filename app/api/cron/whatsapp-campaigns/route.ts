import {timingSafeEqual} from "node:crypto";
import {processWhatsAppQueue} from "@/lib/whatsappCampaignQueue";
export const maxDuration=60;
export async function GET(req:Request){
 const secret=process.env.CRON_SECRET,supplied=Buffer.from(req.headers.get("authorization")??""),expected=Buffer.from(`Bearer ${secret??""}`);
 if(!secret||supplied.length!==expected.length||!timingSafeEqual(supplied,expected))return new Response("Unauthorized",{status:401});
 try{return Response.json(await processWhatsAppQueue());}catch{return Response.json({error:"WhatsApp queue sweep failed; inspect logs."},{status:500});}
}
