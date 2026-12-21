import "server-only";
import {createHmac,createHash,timingSafeEqual} from "node:crypto";

export function verifyMetaSignedRequest(value:string,secret:string,now=Date.now()){
 if(!secret||value.length>16384)throw new Error("Invalid signed request");
 const parts=value.split(".");
 if(parts.length!==2||parts.some(p=>!p||!/^[A-Za-z0-9_-]+$/.test(p)))throw new Error("Invalid signed request");
 const [sig,payload]=parts;
 const provided=Buffer.from(sig,"base64url");
 const expected=createHmac("sha256",secret).update(payload).digest();
 if(provided.length!==expected.length||!timingSafeEqual(provided,expected))throw new Error("Invalid signature");
 const data=JSON.parse(Buffer.from(payload,"base64url").toString("utf8"));
 const issued=Number(data.issued_at)*1000;
 if(data.algorithm!=="HMAC-SHA256"||typeof data.user_id!=="string"||!/^\d+$/.test(data.user_id)||!Number.isFinite(issued)||issued>now+300000||issued<now-86400000*7)throw new Error("Invalid callback claims");
 return {userId:data.user_id as string,issuedAt:new Date(issued).toISOString(),hash:createHash("sha256").update(value).digest("hex")};
}
