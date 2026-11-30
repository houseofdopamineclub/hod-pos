"use strict";
const C=require("./core");
const DEFAULT_BODY="Hi {{1}}, *you’ve been selected to join HOD DJ Academy’s priority waitlist!*\n\nThank you for expressing your interest in learning to DJ with us.\n\nLearn DJing in *12 weeks* with experienced DJs and hands-on practice at *HOD, Koramangala, Bengaluru.*\n\n*Early-bird course fees start at ₹50,000.*\n\nClick “Join the waitlist” to register.\n\nReply STOP to stop HOD DJ Academy updates.";
const defaultDraft={label:"HOD DJ Academy invitation",category:"MARKETING",language:"en",body:DEFAULT_BODY,
 examples:["Alex"],button:{type:"ACADEMY",text:"Join the waitlist"},utilityConfirmed:false,securityRecommendation:true,expiryMinutes:10};
function invalid(message){throw Object.assign(new Error("template_invalid"),{detail:message});}
function variables(body){
 const ids=[...new Set([...body.matchAll(/\{\{(\d+)\}\}/g)].map(m=>Number(m[1])))].sort((a,b)=>a-b);
 if(body.replace(/\{\{\d+\}\}/g,"").match(/[{}]/) || ids.length>5 || ids.some((v,i)=>v!==i+1))invalid("Use consecutive variables {{1}} to {{5}}.");
 return ids;
}
function validate(d){
 if(!d || !["MARKETING","UTILITY","AUTHENTICATION"].includes(d.category))invalid("Choose a template category.");
 const label=String(d.label||"").trim();
 if(label.length<2 || label.length>80 || (d.language && d.language!=="en"))invalid("Enter a label of 2–80 characters. This editor currently supports English.");
 const base={label,category:d.category,language:"en"};
 if(d.category==="AUTHENTICATION"){
  const expiryMinutes=Number(d.expiryMinutes);
  if(!Number.isInteger(expiryMinutes)||expiryMinutes<1||expiryMinutes>90)invalid("Code expiry must be 1–90 minutes.");
  return {...base,body:"{{1}} is your verification code."+ (d.securityRecommendation!==false?" For your security, do not share this code.":""),
   examples:["123456"],button:{type:"OTP",text:"Copy code"},securityRecommendation:d.securityRecommendation!==false,expiryMinutes};
 }
 const body=String(d.body||"").trim(),examples=Array.isArray(d.examples)?d.examples.map(String):[];
 if(!body || body.length>1024 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body))invalid("Message must contain 1–1024 characters.");
 const ids=variables(body);
 if(examples.length!==ids.length || examples.some(x=>!x.trim()||x.length>60||/[\r\n{}]/.test(x)))invalid("Provide one short example for every variable.");
 const raw=d.button||{type:"NONE"},type=raw.type,text=String(raw.text||"").trim();
 if(!["NONE","ACADEMY","URL","PHONE"].includes(type))invalid("Unsupported button.");
 if(type!=="NONE"&&(!text||text.length>25||/[{}\r\n]/.test(text)))invalid("Button label must contain 1–25 characters.");
 let button={type,text:type==="NONE"?"":text};
 if(type==="URL"){
  let u;try{u=new URL(raw.url);}catch{invalid("Enter a valid HTTPS link.");}
  if(u.protocol!=="https:"||u.username||u.password||u.hash||/[{}]/.test(u.href)||u.href.length>2000)invalid("Use a static HTTPS link without credentials or variables.");
  button.url=u.href;
 }
 if(type==="PHONE"){const phone=C.phone(raw.phone);if(!phone)invalid("Enter a valid international phone number.");button.phone=phone;}
 if(type==="ACADEMY"){
  if(d.category!=="MARKETING"||ids.length>1)invalid("Academy invitations must be Marketing with at most the name variable {{1}}.");
  if(!/reply\s+stop/i.test(body)||!/academy/i.test(body))invalid("Keep the Academy STOP instruction.");
 }
 if(d.category==="UTILITY"){
  if(d.utilityConfirmed!==true)invalid("Confirm this is a specific non-promotional customer transaction or request.");
  if(/early.bird|waitlist|learn dj|offer|discount|sale\b|join.*academy|priority.*waitlist/i.test(body))invalid("Promotional wording belongs in Marketing, not Utility.");
 }
 return {...base,body,examples,button,utilityConfirmed:d.utilityConfirmed===true};
}
function payload(t){
 const components=t.category==="AUTHENTICATION"?[
  {type:"BODY",add_security_recommendation:t.securityRecommendation},
  {type:"FOOTER",code_expiration_minutes:t.expiryMinutes},
  {type:"BUTTONS",buttons:[{type:"OTP",otp_type:"COPY_CODE",text:"Copy code"}]},
 ]:[{type:"BODY",text:t.body,...(t.examples.length?{example:{body_text:[t.examples]}}:{})}];
 if(t.category!=="AUTHENTICATION"&&t.button.type!=="NONE"){
  const b=t.button;
  components.push({type:"BUTTONS",buttons:[b.type==="PHONE"?{type:"PHONE_NUMBER",text:b.text,phone_number:"+"+b.phone}:
   {type:"URL",text:b.text,url:b.type==="ACADEMY"?C.FORM_URL+"?t={{1}}":b.url,...(b.type==="ACADEMY"?{example:[C.FORM_URL+"?t="+"a".repeat(64)]}:{})}]});
 }
 return {name:t.name,language:t.language,category:t.category,components};
}
function matches(t,remote){
 const cs=remote.components||[],b=cs.find(c=>c.type==="BODY"),buttons=cs.find(c=>c.type==="BUTTONS")?.buttons||[];
 if(t.category==="AUTHENTICATION"){
  // Meta returns localized preset text rather than the create-time booleans.
  return remote.category==="AUTHENTICATION" && /\{\{1\}\}/.test(b?.text||"") &&
   buttons.length===1 && (buttons[0].otp_type==="COPY_CODE"||buttons[0].type==="URL") &&
   (!t.securityRecommendation||/do not share/i.test(b.text)) &&
   new RegExp("\\b"+t.expiryMinutes+"\\b").test(cs.find(c=>c.type==="FOOTER")?.text||"");
 }
 if(b?.text!==t.body)return false;
 const expected=payload(t).components.find(c=>c.type==="BUTTONS")?.buttons||[];
 return buttons.length===expected.length&&buttons.every((x,i)=>["type","text","url","phone_number"].every(k=>(x[k]||"")===(expected[i][k]||"")));
}
function sendTemplate(t,values,token){
 const components=[];
 if(values.length)components.push({type:"body",parameters:values.map(text=>({type:"text",text}))});
 if(t.category==="AUTHENTICATION")components.push({type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:values[0]}]});
 else if(t.button.type==="ACADEMY")components.push({type:"button",sub_type:"url",index:"0",parameters:[{type:"text",text:token}]});
 return {name:t.name,language:{code:t.language},components};
}
function legacy(){return {...defaultDraft,id:"legacy",name:C.TEMPLATE,body:C.BODY,status:"NOT_CHECKED",createdAtMs:0};}
function academyEligible(t){return t.status==="APPROVED"&&t.matches===true&&t.actualCategory==="MARKETING"&&t.category==="MARKETING"&&t.button.type==="ACADEMY"&&variables(t.body).length<=1;}
module.exports={defaultDraft,validate,payload,matches,sendTemplate,legacy,academyEligible,variables};
