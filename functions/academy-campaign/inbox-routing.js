"use strict";
const SCOPES=new Set(["club","academy","review"]);
function workspace(value){if(value==null)return "club";if(!["club","academy"].includes(value))throw Object.assign(Error("invalid_input"),{status:400});return value;}
function intent(text){
 const value=String(text||"").replace(/[’‘]/g,"'");
 // Admissions language wins over generic booking words ("book my course").
 if(/\b(academy|acad[ae]my|dj\s*(course|classes|training|lessons)|learn\s*(to\s*)?dj|learn\s+djing|course|batch|waitlist|admission[s]?|instalments?|installments?)\b/i.test(value))return "academy";
 if(/\b(guest\s*list|table\s*(booking|reservation)|book\s*(a\s*)?table|wallet|club\s*(booking|event)|ticket[s]?)\b/i.test(value))return "club";
 // Natural venue enquiries, including the observed "BOOK A EVENT FOR TOMORROE".
 // Do not fuzzily correct names or use "booking" alone: that can mean admissions.
 if(/\b(?:book(?:ing)?|reserve|reservation|attend|entry)\b.{0,60}\b(?:events?|tables?|club|party|parties|tickets?)\b/i.test(value)
   || /\b(?:events?|party|club)\b.{0,40}\b(?:booking|reservation|entry|tickets?)\b/i.test(value)
   || /\b(?:what|which|any)\b.{0,30}\bevents?\b/i.test(value)
   || /\b(?:who(?:'s|\s+is)?\s+(?:playing|performing)|line[\s-]?up)\b/i.test(value)
   || /\bwhat(?:'s|\s+is)\s+(?:on|happening|playing)\b.{0,30}\b(?:today|tonight|tomorrow|tomorroe|weekend)\b/i.test(value))return "club";
 return "";
}
function messageWorkspace(m,summary={}){
 if(SCOPES.has(m?.workspace))return m.workspace;
 if(m?.academyCampaignId||m?.academyLeadId||/\bHOD DJ Academy\b/i.test(m?.text||""))return "academy";
 if(m?.senderType==="bot")return "club";
 return intent(m?.text)||(summary.academyCampaignId?"review":"club");
}
function routeInbound(inbound,summary={},contextMessage,now=Date.now()){
 if(inbound.flowResponse)return {workspace:"club",reason:"booking_flow"};
 // The customer's explicit new topic overrides an old quoted invitation or ad.
 const direct=intent(inbound.text);
 if(direct)return {workspace:direct,reason:"explicit_topic"};
 if(contextMessage)return {workspace:messageWorkspace(contextMessage,summary),reason:"reply_context"};
 const explicit=intent(inbound.adReferral?.text);
 if(explicit)return {workspace:explicit,reason:"explicit_topic"};
 const active=summary.activeWorkspace,age=now-Number(summary.activeWorkspaceAtMs||0);
 if(["club","academy"].includes(active)&&age>=0&&age<86400000)return {workspace:active,reason:"recent_context"};
 return {workspace:summary.academyCampaignId?"review":"club",reason:summary.academyCampaignId?"needs_routing":"club_default"};
}
function activity(summary,m,scope){
 const all={...(summary.workspaceActivity||{})};
 if(!summary.workspaceActivity&&summary.lastActivityAtMs){
  const oldScope=messageWorkspace({text:summary.lastMessageText,direction:summary.lastMessageDirection},summary);
  all[oldScope]={lastActivityAtMs:summary.lastActivityAtMs,lastMessageText:summary.lastMessageText||"",lastMessageDirection:summary.lastMessageDirection||"",
    lastInboundAtMs:summary.lastMessageDirection==="inbound"?summary.lastActivityAtMs:0};
 }
 const old=all[scope]||{},at=Number(m.createdAtMs||0);
 if(at>=Number(old.lastActivityAtMs||0))all[scope]={lastActivityAtMs:at,lastMessageText:String(m.text||"").slice(0,240),
  lastMessageDirection:m.direction||"",lastMessageId:m.id||"",lastInboundAtMs:m.direction==="inbound"?at:Number(old.lastInboundAtMs||0)};
 return all;
}
function matchesScope(scope,value){return value===scope||(scope==="academy"&&value==="review");}
function replyWindow(summary,now=Date.now()){
 const at=Number(summary.lastInboundMetaTimestampMs||0),end=at+86400000;
 return {replyWindowOpen:at>0&&at<=now&&end>now,replyWindowClosesAtMs:at>0?end:0};
}
function scopedSummary(summary,scope,now=Date.now()){
 const map=summary.workspaceActivity||{},candidates=Object.entries(map).filter(([s])=>matchesScope(scope,s));
 let chosen=candidates.sort((a,b)=>Number(b[1].lastActivityAtMs||0)-Number(a[1].lastActivityAtMs||0))[0];
 if(!chosen&&!summary.workspaceActivity){
  const inferred=messageWorkspace({text:summary.lastMessageText,direction:summary.lastMessageDirection},summary);
  if(matchesScope(scope,inferred))chosen=[inferred,summary];
 }
 if(!chosen)return null;
 const latest=chosen[1],read=Number(summary.workspaceReadAt?.[scope]||0);
 return {...summary,...latest,workspace:scope,needsRouting:chosen[0]==="review",
  unreadCount:Number(latest.lastInboundAtMs||0)>read?1:0,...replyWindow(summary,now)};
}
module.exports={workspace,intent,messageWorkspace,routeInbound,activity,matchesScope,replyWindow,scopedSummary};
