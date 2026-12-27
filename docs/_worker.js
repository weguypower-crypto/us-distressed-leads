// Puram sync: pulls the pipeline's HOT rows from the public repo CSV into Appwrite.
// Runs with the project's server API key (APPWRITE_API_KEY), so it works with nobody signed in.
const ENDPOINT = 'https://nyc.cloud.appwrite.io/v1';
const PROJECT = '6b3098ee0034940b827e';
const DB = 'leads';
const CSV_PROBATE = 'https://raw.githubusercontent.com/weguypower-crypto/us-distressed-leads/main/data/leads.csv';
const CSV_BUSINESS = 'https://raw.githubusercontent.com/weguypower-crypto/us-distressed-leads/main/data/business_leads.csv';
const OWNER = 'owner';

function rowId(s){
  let h1 = 5381, h2 = 52711;
  for (let i = 0; i < s.length; i++){ const c = s.charCodeAt(i); h1 = ((h1 * 33) ^ c) >>> 0; h2 = ((h2 * 31) + c) >>> 0; }
  return 'l' + h1.toString(36) + h2.toString(36);
}

function parseCsv(text){
  const out = []; let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++){
    const c = text[i];
    if (q){ if (c === '"' && text[i+1] === '"'){ cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true;
    else if (c === ','){ row.push(cur); cur = ''; }
    else if (c === '\n'){ row.push(cur); out.push(row); row = []; cur = ''; }
    else if (c !== '\r') cur += c;
  }
  if (cur || row.length){ row.push(cur); out.push(row); }
  const head = out.shift().map(h => h.trim());
  return out.filter(r => r.length > 3).map(r => { const o = {}; head.forEach((h,i) => o[h] = (r[i] || '').trim()); return o; });
}

function json(obj, status){
  return new Response(JSON.stringify(obj), {status: status || 200, headers: {'content-type': 'application/json', 'cache-control': 'no-store'}});
}

async function run(env, url){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set on this Pages project'}, 500);

  const offset = Math.max(0, Number(url && url.searchParams.get('offset')) || 0);
  const limit = Math.min(30, Math.max(1, Number(url && url.searchParams.get('limit')) || 30));

  const base = ENDPOINT + '/tablesdb/' + DB + '/tables/leads/rows';
  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};
  const ownerPerms = ['read("user:' + OWNER + '")', 'update("user:' + OWNER + '")', 'delete("user:' + OWNER + '")'];

  const all = [];
  const csrf = CSV_PROBATE + '?t=' + Date.now();
  const res = await fetch(csrf, {cache:'no-store'});
  if (!res.ok) return json({ok:false, error:'probate CSV fetch failed: ' + res.status}, 502);
  for (const r of parseCsv(await res.text())){
    if ((r.verdict || '').toUpperCase() !== 'HOT') continue;
    all.push({
      leadKey: r.address + '|' + r.signal,
      address: r.address || '', city: r.city || '', state: r.state || '', zip: r.zip || '',
      owner: r.owner || '', ownerMailing: r.owner_mailing || '',
      signal: r.signal || '', source: r.source || '', sourceUrl: r.source_url || '',
      why: r.why || '', score: Number(r.score) || 0, verdict: r.verdict || '',
      amount: Number(r.amount) || 0, recordDate: r.date || '', phonesJson: '[]'
    });
  }
  const bres = await fetch(CSV_BUSINESS + '?t=' + Date.now(), {cache:'no-store'});
  if (!bres.ok) return json({ok:false, error:'business CSV fetch failed: ' + bres.status}, 502);
  for (const b of parseCsv(await bres.text())){
    if (!b.name) continue;
    const noSite = (b.has_website || '').toLowerCase() === 'no';
    const phones = b.phone ? JSON.stringify([{number: b.phone, addedBy: 'osm', addedAt: Date.now(), verified: false}]) : '[]';
    all.push({
      leadKey: b.name + '|osm_business',
      address: b.street ? (b.name + ', ' + b.street) : b.name,
      city: b.city || '', state: 'Kerala', zip: '',
      owner: '', ownerMailing: '',
      signal: b.category || 'business', source: 'osm_business', sourceUrl: b.source_url || '',
      why: noSite ? 'no website on file' : (b.website || ''),
      score: noSite ? 55 : 35, verdict: 'BUSINESS',
      amount: 0, recordDate: '', phonesJson: phones
    });
  }

  const slice = all.slice(offset, offset + limit);
  let created = 0, updated = 0, failed = 0, firstError = '', calls = 0;
  const BUDGET = 44;

  for (const src of slice){
    if (calls >= BUDGET){ failed++; continue; }
    const key2 = rowId(src.leadKey);
    calls++;
    const u = await fetch(base + '/' + key2, {method:'PATCH', headers, body: JSON.stringify({data: Object.assign({}, src, {updatedAt: Date.now()})})});
    if (u.ok){ updated++; continue; }
    if (u.status === 404){
      calls++;
      const c = await fetch(base, {method:'POST', headers, body: JSON.stringify({
        rowId: key2,
        data: Object.assign({}, src, {assigneeId:'', status:'new', note:'', convertedValue:0, updatedAt: Date.now()}),
        permissions: ownerPerms
      })});
      if (c.ok){ created++; continue; }
      failed++; if (!firstError) firstError = 'create ' + c.status + ' ' + (await c.text()).slice(0,200);
      continue;
    }
    failed++; if (!firstError) firstError = 'patch ' + u.status + ' ' + (await u.text()).slice(0,200);
  }

  let total = null;
  try{
    const lr = await fetch(base + '?limit=1', {headers});
    if (lr.ok) total = (await lr.json()).total;
  }catch(e){}

  const nextOffset = (offset + slice.length < all.length) ? (offset + slice.length) : null;
  return json({ok: failed === 0, created, updated, failed, total, firstError, sourceRows: all.length, offset, nextOffset, calls, at: new Date().toISOString()});
}

// Owner-only: assign a lead and grant the assignee read/update on that one row.
// Needs the key, because a browser session cannot grant another user's role.
async function assign(request, env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set'}, 500);
  const body = await request.json().catch(() => null);
  if (!body || !body.leadId || !body.assigneeId || !body.jwt) return json({ok:false, error:'leadId, assigneeId and jwt are required'}, 400);

  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};

  const acct = await fetch(ENDPOINT + '/account', {headers: {'X-Appwrite-Project': PROJECT, 'X-Appwrite-JWT': body.jwt}});
  if (!acct.ok) return json({ok:false, error:'caller session not valid'}, 401);
  const caller = await acct.json();

  const prof = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows/' + caller.$id, {headers});
  if (!prof.ok) return json({ok:false, error:'caller has no profile'}, 403);
  const profile = await prof.json();
  if (profile.role !== 'owner') return json({ok:false, error:'only the owner can assign leads'}, 403);

  const who = body.assigneeId;
  const perms = ['read("user:' + OWNER + '")', 'read("user:' + who + '")', 'update("user:' + OWNER + '")', 'update("user:' + who + '")', 'delete("user:' + OWNER + '")'];
  const r = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/leads/rows/' + body.leadId, {method:'PATCH', headers, body: JSON.stringify({
    data: {assigneeId: who, status: 'assigned', updatedAt: Date.now()},
    permissions: perms
  })});
  const t = await r.text();
  if (!r.ok) return json({ok:false, error:'assign failed ' + r.status + ' ' + t.slice(0,200)}, 502);
  const row = JSON.parse(t);
  return json({ok:true, leadId: body.leadId, assigneeId: who, permissions: row['$permissions']});
}


// Owner-only staff admin: create a staff user + profile, or remove one.
// Server-side because creating a user needs the API key, and because a staff
// session must never be able to call this.
async function staff(request, env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set'}, 500);
  const body = await request.json().catch(() => null);
  if (!body || !body.jwt) return json({ok:false, error:'jwt is required'}, 400);

  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};

  const acct = await fetch(ENDPOINT + '/account', {headers: {'X-Appwrite-Project': PROJECT, 'X-Appwrite-JWT': body.jwt}});
  if (!acct.ok) return json({ok:false, error:'caller session not valid'}, 401);
  const caller = await acct.json();

  const prof = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows/' + caller.$id, {headers});
  if (!prof.ok) return json({ok:false, error:'caller has no profile'}, 403);
  if ((await prof.json()).role !== 'owner') return json({ok:false, error:'only the owner can manage staff'}, 403);

  if (request.method === 'DELETE'){
    if (!body.userId) return json({ok:false, error:'userId is required'}, 400);
    if (body.userId === caller.$id) return json({ok:false, error:'that is your own account'}, 400);
    await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows/' + body.userId, {method:'DELETE', headers});
    const d = await fetch(ENDPOINT + '/users/' + body.userId, {method:'DELETE', headers});
    return json({ok: d.ok || d.status === 404, userId: body.userId, removed: true});
  }

  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim().toLowerCase();
  const staffRole = String(body.staffRole || 'caller').trim();
  if (!name || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ok:false, error:'name and a valid email are required'}, 400);
  if (!['caller', 'listing', 'full'].includes(staffRole)) return json({ok:false, error:'staff type must be caller, listing or full'}, 400);

  const u = await fetch(ENDPOINT + '/users', {method:'POST', headers, body: JSON.stringify({userId: 'unique()', email, name})});
  const ut = await u.text();
  if (!u.ok){
    if (u.status === 409) return json({ok:false, error:'A user with that email already exists.'}, 409);
    return json({ok:false, error:'Could not create the sign-in account: ' + u.status + ' ' + ut.slice(0,200)}, 502);
  }
  const user = JSON.parse(ut);
  const referralCode = 'PURAM-' + Math.random().toString(36).slice(2, 7).toUpperCase();

  const row = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows', {method:'POST', headers, body: JSON.stringify({
    rowId: user.$id,
    data: {userId: user.$id, name, email, role: 'staff', staffRole, active: true, referralCode, referredBy: '', referralSince: 0, teamLeadOf: [], createdAt: Date.now()},
    permissions: ['read("user:' + user.$id + '")', 'read("user:' + OWNER + '")', 'update("user:' + OWNER + '")', 'delete("user:' + OWNER + '")']
  })});
  if (!row.ok){
    const rt = await row.text();
    await fetch(ENDPOINT + '/users/' + user.$id, {method:'DELETE', headers});
    return json({ok:false, error:'Sign-in account made but the profile failed: ' + row.status + ' ' + rt.slice(0,200)}, 502);
  }

  return json({ok:true, userId: user.$id, email, name, staffRole, referralCode});
}


// Staff actions on their own leads. Writes go through the key so ownership is
// checked here, not in the browser: a staff session cannot touch a lead that
// is not assigned to them, and cannot mark someone else's lead sold.
async function leadAction(request, env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set'}, 500);
  const body = await request.json().catch(() => null);
  if (!body || !body.jwt || !body.leadId) return json({ok:false, error:'jwt and leadId are required'}, 400);

  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};
  const acct = await fetch(ENDPOINT + '/account', {headers: {'X-Appwrite-Project': PROJECT, 'X-Appwrite-JWT': body.jwt}});
  if (!acct.ok) return json({ok:false, error:'session not valid'}, 401);
  const caller = await acct.json();

  const prof = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows/' + caller.$id, {headers});
  if (!prof.ok) return json({ok:false, error:'no profile'}, 403);
  const profile = await prof.json();

  const leadRes = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/leads/rows/' + body.leadId, {headers});
  if (!leadRes.ok) return json({ok:false, error:'lead not found'}, 404);
  const lead = await leadRes.json();

  const isOwner = profile.role === 'owner';
  if (!isOwner && lead.assigneeId !== caller.$id) return json({ok:false, error:'that lead is not assigned to you'}, 403);

  const patch = {updatedAt: Date.now()};
  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const action = String(body.action || '');

  if (action === 'status'){
    const ok = ['new', 'contacted', 'interested', 'not_now'];
    if (!ok.includes(body.status)) return json({ok:false, error:'status must be one of ' + ok.join(', ')}, 400);
    patch.status = body.status;
  } else if (action === 'note'){
    const note = String(body.note || '').trim().slice(0, 500);
    if (!note) return json({ok:false, error:'write a note first'}, 400);
    patch.note = (lead.note ? lead.note + '\n' : '') + stamp + ' - ' + note;
  } else if (action === 'call'){
    patch.note = (lead.note ? lead.note + '\n' : '') + stamp + ' - call logged';
    if (!lead.status || lead.status === 'new' || lead.status === 'assigned') patch.status = 'contacted';
  } else if (action === 'sold'){
    const amount = Number(body.amount);
    if (!(amount > 0)) return json({ok:false, error:'the sale value is needed to work out the commission'}, 400);
    patch.status = 'converted';
    patch.convertedValue = amount;
  } else {
    return json({ok:false, error:'unknown action'}, 400);
  }

  const r = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/leads/rows/' + body.leadId, {method:'PATCH', headers, body: JSON.stringify({data: patch})});
  const t = await r.text();
  if (!r.ok) return json({ok:false, error:'save failed ' + r.status + ' ' + t.slice(0,200)}, 502);
  const row = JSON.parse(t);
  return json({ok:true, leadId: row.$id, status: row.status, convertedValue: row.convertedValue, note: row.note, updatedAt: row.updatedAt});
}


// Scoring for the hiring campaign. The institution is a signal that adds a few
// points; it never removes anyone. Nothing here rejects an applicant - the
// owner decides, and the score is only a ranking aid with a visible reason.
const ROLE_SKILLS = {
  'sales-consultant': ['sales', 'commission', 'field', 'client', 'b2b', 'marketing', 'tamil', 'hindi', 'english'],
  'app-promoter': ['promoter', 'marketing', 'social', 'sales', 'campus', 'whatsapp'],
  'listing-expert': ['listing', 'marketplace', 'posting', 'content', 'seo'],
  'vc-fundraising': ['fund', 'investor', 'fundrais', 'vc', 'pitch', 'finance', 'event'],
  'attendance-executive': ['attendance', 'admin', 'excel', 'sheet', 'monitor', 'hr'],
  'ai-tools-expert': ['ai', 'chatgpt', 'claude', 'gemini', 'grok', 'manus', 'automation', 'n8n', 'prompt', 'langchain', 'python'],
  'cybersecurity': ['security', 'cyber', 'pentest', 'soc', 'grc', 'risk', 'python', 'network'],
  'hr-executive': ['hr', 'recruit', 'hiring', 'interview', 'payroll', 'n8n'],
  'meeting-expert': ['meet', 'zoom', 'team', 'manage', 'schedule'],
  'ai-video-expert': ['video', 'edit', 'capcut', 'premiere', 'youtube', 'reels', 'content'],
  'social-media': ['social', 'instagram', 'content', 'reels', 'posting', 'automation']
};

function scoreApplication(a){
  const role = a.role || 'sales-consultant';
  const keys = ROLE_SKILLS[role] || [];
  const hay = ((a.experience || '') + ' ' + (a.why || '') + ' ' + (a.portfolio || '') + ' ' + (a.commitment || '')).toLowerCase();
  const hits = keys.filter(k => hay.indexOf(k) >= 0);

  const skills = Math.min(30, hits.length * 7);
  let communication = 0;
  const whyLen = (a.why || '').trim().length;
  if (whyLen >= 40) communication += 8; else if (whyLen >= 12) communication += 4;
  if (a.video) communication += 7;
  if ((a.commitment || '').trim().length >= 3) communication += 5;

  let portfolio = 0;
  const link = (a.portfolio || '').trim();
  if (link && /^https?:\/\//i.test(link)) portfolio = /github|behance|dribbble|notion|drive\.google|youtube|linkedin/i.test(link) ? 20 : 14;
  else if (link) portfolio = 8;

  const college = (a.college || '').trim();
  const institution = (!college || /^none$/i.test(college)) ? 0 : (/\b(university|college|institute|iit|nit|calicut|kerala|anna|mg)\b/i.test(college) ? 15 : 10);

  const expText = (a.experience || '').toLowerCase();
  let experience = 3;
  const yrs = expText.match(/(\d+)\s*(?:\+)?\s*(?:year|yr)/);
  if (/fresher|no experience|none/.test(expText)) experience = 2;
  else if (yrs) { const n = Number(yrs[1]); experience = n >= 3 ? 15 : n >= 1 ? 10 : 5; }
  else if (expText.length > 3) experience = 7;

  const total = Math.max(0, Math.min(100, Math.round(skills + communication + portfolio + institution + experience)));
  const bits = [];
  if (hits.length) bits.push('matches ' + hits.slice(0, 3).join(', '));
  else bits.push('no clear skill match in what they wrote');
  bits.push(yrs ? yrs[1] + ' yrs stated' : (/fresher/.test(expText) ? 'fresher' : 'experience not stated'));
  if (portfolio >= 14) bits.push('portfolio link');
  if (a.video) bits.push('video intro');
  if (institution > 0) bits.push('college named');
  const band = total >= 70 ? 'strong' : total >= 45 ? 'maybe' : 'thin';
  return {score: total, band, reason: band + ': ' + bits.join(' · '), parts: {skills, communication, portfolio, institution, experience}};
}

async function applyForJob(request, env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set'}, 500);
  const b = await request.json().catch(() => null);
  if (!b) return json({ok:false, error:'bad request'}, 400);
  if (b.trap) return json({ok:true, skipped:true});

  const name = String(b.name || '').trim().slice(0, 80);
  const email = String(b.email || '').trim().toLowerCase().slice(0, 120);
  const phone = String(b.phone || '').trim().slice(0, 20);
  const city = String(b.city || '').trim().slice(0, 60);
  if (!name || !email || !phone || !city) return json({ok:false, error:'name, email, WhatsApp and city are needed'}, 400);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json({ok:false, error:'that email does not look right'}, 400);

  const answers = {
    role: String(b.role || '').slice(0, 40), city, portfolio: String(b.portfolio || '').slice(0, 200),
    college: String(b.college || '').slice(0, 120), experience: String(b.experience || '').slice(0, 80),
    commitment: String(b.commitment || '').slice(0, 60), video: String(b.video || '').slice(0, 200),
    why: String(b.why || '').slice(0, 400)
  };
  const sc = scoreApplication(answers);
  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};

  const row = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/candidates/rows', {method:'POST', headers, body: JSON.stringify({
    rowId: 'unique()',
    data: {
      name, email, phone, jobId: answers.role, source: 'apply_page',
      answersJson: JSON.stringify(Object.assign({}, answers, {score: sc.score, band: sc.band, reason: sc.reason, parts: sc.parts})),
      spamScore: 0, status: 'new', note: '', createdAt: Date.now()
    },
    permissions: ['read("user:' + OWNER + '")', 'update("user:' + OWNER + '")', 'delete("user:' + OWNER + '")']
  })});
  if (!row.ok) return json({ok:false, error:'could not save: ' + row.status + ' ' + (await row.text()).slice(0,160)}, 502);
  return json({ok:true});
}

async function candidateDecision(request, env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set'}, 500);
  const b = await request.json().catch(() => null);
  if (!b || !b.jwt || !b.candidateId || !b.status) return json({ok:false, error:'jwt, candidateId and status are required'}, 400);
  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};
  const acct = await fetch(ENDPOINT + '/account', {headers: {'X-Appwrite-Project': PROJECT, 'X-Appwrite-JWT': b.jwt}});
  if (!acct.ok) return json({ok:false, error:'session not valid'}, 401);
  const caller = await acct.json();
  const prof = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/profiles/rows/' + caller.$id, {headers});
  if (!prof.ok || (await prof.json()).role !== 'owner') return json({ok:false, error:'only the owner decides on candidates'}, 403);
  const allowed = ['new', 'shortlisted', 'hired', 'rejected'];
  if (!allowed.includes(b.status)) return json({ok:false, error:'status must be one of ' + allowed.join(', ')}, 400);
  const r = await fetch(ENDPOINT + '/tablesdb/' + DB + '/tables/candidates/rows/' + b.candidateId, {method:'PATCH', headers, body: JSON.stringify({data: {status: b.status, note: String(b.note || '').slice(0,300)}})});
  if (!r.ok) return json({ok:false, error:'save failed ' + r.status + ' ' + (await r.text()).slice(0,160)}, 502);
  return json({ok:true, candidateId: b.candidateId, status: b.status});
}

export default {
  async fetch(request, env){
    const url = new URL(request.url);
    if (url.pathname === '/api/apply'){
      if (request.method !== 'POST') return json({ok:false, error:'use POST'}, 405);
      try{ return await applyForJob(request, env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    if (url.pathname === '/api/candidate'){
      if (request.method !== 'POST') return json({ok:false, error:'use POST'}, 405);
      try{ return await candidateDecision(request, env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    if (url.pathname === '/api/lead'){
      if (request.method !== 'POST') return json({ok:false, error:'use POST'}, 405);
      try{ return await leadAction(request, env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    if (url.pathname === '/api/staff'){
      if (request.method !== 'POST' && request.method !== 'DELETE') return json({ok:false, error:'use POST or DELETE'}, 405);
      try{ return await staff(request, env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    if (url.pathname === '/api/assign'){
      if (request.method !== 'POST') return json({ok:false, error:'use POST'}, 405);
      try{ return await assign(request, env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    if (url.pathname === '/api/sync'){
      if (request.method !== 'GET' && request.method !== 'POST') return json({ok:false, error:'use GET or POST'}, 405);
      const guard = env && env.SYNC_TOKEN;
      const given = request.headers.get('x-sync-token') || url.searchParams.get('token') || '';
      if (!guard || given !== guard) return json({ok:false, error:'not allowed'}, 401);
      try{ return await run(env, url); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
