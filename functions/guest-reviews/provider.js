'use strict';
const c = require('./core');
const BASE = 'https://graph.facebook.com/v21.0/';
async function api(path,body) {
  const token = process.env.META_WHATSAPP_ACCESS_TOKEN;
  if (!token) throw new Error('Operational WhatsApp token unavailable');
  let response;
  try { response = await fetch(BASE+path,{method:body?'POST':'GET',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(20000)}); }
  catch { const e=new Error('Provider outcome uncertain');e.uncertain=true;throw e; }
  const data=await response.json().catch(()=>({}));
  if (!response.ok) {
    const detail=String(data.error?.error_user_msg || data.error?.message || 'Request rejected').replaceAll(token,'[redacted]').slice(0,600);
    const e=new Error('WhatsApp request failed ('+(data.error?.code || response.status)+'): '+detail);
    e.code=data.error?.code || response.status;
    e.transient=response.status===429 || data.error?.is_transient===true;
    // 5xx may have accepted the send: never automatically replay.
    e.uncertain=response.status>=500;
    throw e;
  }
  return data;
}
const CLICK_BASE='https://asia-south1-hod-tickets.cloudfunctions.net/guestReviewLink?t=';
function templates() {
  return [
    {name:c.GUEST_TEMPLATE,language:'en',category:'UTILITY',components:[
      {type:'BODY',text:c.GUEST_BODY,example:{body_text:[['Guest','1 November']]}},
      {type:'BUTTONS',buttons:[
        {type:'URL',text:'Rate us on Google',url:CLICK_BASE+'{{1}}',example:[CLICK_BASE+'sample-review-token']},
        {type:'QUICK_REPLY',text:'Already reviewed'}]}]},
    {name:c.OWNER_TEMPLATE,language:'en',category:'UTILITY',components:[
      {type:'BODY',text:c.OWNER_BODY,example:{body_text:[['1 November','2 November, 2:00 AM','3 November, 12:00 noon','54','21','30','2','0','1']]}}]}
  ];
}
async function verify(settings,create=false) {
  if (!/^\d{5,30}$/.test(settings.wabaId || '')) throw new Error('Enter the WhatsApp Business Account ID');
  const phones=await api(settings.wabaId+'/phone_numbers?fields=id&limit=100');
  if (!phones.data?.some(p=>String(p.id)===String(process.env.META_WHATSAPP_PHONE_NUMBER_ID)))
    throw new Error('This Business Account does not contain the operational sender');
  const out={};
  for (const definition of templates()) {
    const key=definition.name===c.GUEST_TEMPLATE?'guest':'owner';
    try {
    let rows=await api(settings.wabaId+'/message_templates?name='+definition.name+'&limit=100');
    let row=rows.data?.find(t=>t.name===definition.name && t.language==='en');
    if (!row && create) {
      await api(settings.wabaId+'/message_templates',definition);
      rows=await api(settings.wabaId+'/message_templates?name='+definition.name+'&limit=100');
      row=rows.data?.find(t=>t.name===definition.name && t.language==='en');
    }
    const body=row?.components?.find(x=>x.type==='BODY')?.text;
    const buttons=row?.components?.find(x=>x.type==='BUTTONS')?.buttons || [];
    const matches=body===definition.components[0].text &&
      (definition.name!==c.GUEST_TEMPLATE || buttons.length===2 &&
       buttons[0].type==='URL' && buttons[0].url===CLICK_BASE+'{{1}}' && buttons[0].text==='Rate us on Google' &&
       buttons[1].type==='QUICK_REPLY' && buttons[1].text==='Already reviewed');
    out[key]={
      status:matches?row.status:row?'CONTENT_MISMATCH':'NOT_SUBMITTED',category:row?.category || 'UNKNOWN'};
    } catch(e) {
      out[key]={status:'CHECK_FAILED',category:'UNKNOWN'};
      out.error=[out.error,definition.name+': '+e.message].filter(Boolean).join('; ');
    }
  }
  return out;
}
function approved(r) {
  return ['guest','owner'].every(k=>r?.[k]?.status==='APPROVED' && r[k].category==='UTILITY');
}
async function send(to,name,params,token,requestId) {
  const components=[{type:'body',parameters:params.map(text=>({type:'text',text:String(text)}))}];
  if (token) components.push(
    {type:'button',sub_type:'url',index:'0',parameters:[{type:'text',text:token}]},
    {type:'button',sub_type:'quick_reply',index:'1',parameters:[{type:'payload',payload:'HOD_REVIEWED'}]});
  const result=await api(process.env.META_WHATSAPP_PHONE_NUMBER_ID+'/messages',{
    messaging_product:'whatsapp',to:c.phone(to),type:'template',
    ...(requestId?{biz_opaque_callback_data:'hodreview:'+requestId}:{}),
    template:{name,language:{code:'en'},components}});
  if (!result.messages?.[0]?.id) { const e=new Error('Provider acceptance uncertain');e.uncertain=true;throw e; }
  return result.messages[0].id;
}
module.exports={verify,approved,send,templates,CLICK_BASE};
