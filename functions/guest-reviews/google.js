'use strict';
const crypto = require('node:crypto');
const google = require('../google-business/google');
const core = require('./core');
async function readCounts(db,night,now,startOverride) {
  const auth = (await db.doc('private_google_business/auth').get()).data() || {};
  const settings = (await db.doc('private_google_business/settings').get()).data() || {};
  const loc = settings.location;
  if (!auth.token || !/^accounts\/\d+\/locations\/\d+$/.test(loc?.name || '')) throw new Error('Google Business connection or selected location unavailable');
  const secret = process.env.YOUTUBE_CLIENT_SECRET;
  const [iv,data,tag] = auth.token.split('.').map(s=>Buffer.from(s,'base64url'));
  const decipher = crypto.createDecipheriv('aes-256-gcm',crypto.createHash('sha256').update('hod-gbp-v1:'+secret).digest(),iv);
  decipher.setAuthTag(tag);
  const refresh = Buffer.concat([decipher.update(data),decipher.final()]).toString('utf8');
  const token = await google.tokenRequest({grant_type:'refresh_token',refresh_token:refresh,client_id:process.env.YOUTUBE_CLIENT_ID,client_secret:secret});
  const get = google.reader(token.access_token);
  const start = startOverride || core.visitEnd(night), reviews = []; let page = '';
  for (let i=0;i<100;i++) {
    const url = new URL(`https://mybusiness.googleapis.com/v4/${loc.name}/reviews`);
    url.searchParams.set('pageSize','50'); url.searchParams.set('orderBy','updateTime desc');
    if (page) url.searchParams.set('pageToken',page);
    const data = await get(url.href);
    const rows = data.reviews || [];
    reviews.push(...rows);
    if (!data.nextPageToken || (rows.length && rows.every(r=>Date.parse(r.updateTime || r.createTime)<start)))
      return core.countReviews(reviews,start,now);
    page = data.nextPageToken;
  }
  throw new Error('Google review pagination exceeded safe limit; no incomplete count reported');
}
module.exports={readCounts};
