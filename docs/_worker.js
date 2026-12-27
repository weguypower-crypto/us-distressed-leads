// Puram sync: pulls the pipeline's HOT rows from the public repo CSV into Appwrite.
// Runs with the project's server API key (APPWRITE_API_KEY), so it works with nobody signed in.
const ENDPOINT = 'https://nyc.cloud.appwrite.io/v1';
const PROJECT = '6b3098ee0034940b827e';
const DB = 'leads';
const CSV = 'https://raw.githubusercontent.com/weguypower-crypto/us-distressed-leads/main/data/leads.csv';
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

async function run(env){
  const key = env && env.APPWRITE_API_KEY;
  if (!key) return json({ok:false, error:'APPWRITE_API_KEY is not set on this Pages project'}, 500);

  const res = await fetch(CSV + '?t=' + Date.now(), {cache:'no-store'});
  if (!res.ok) return json({ok:false, error:'CSV fetch failed: ' + res.status}, 502);
  const rows = parseCsv(await res.text());
  const hot = rows.filter(r => (r.verdict || '').toUpperCase() === 'HOT').slice(0, 40);
  if (!hot.length) return json({ok:true, created:0, updated:0, failed:0, note:'no HOT rows in the CSV'});

  const base = ENDPOINT + '/tablesdb/' + DB + '/tables/leads/rows';
  const headers = {'X-Appwrite-Project': PROJECT, 'X-Appwrite-Key': key, 'content-type': 'application/json'};
  const ownerPerms = ['read("user:' + OWNER + '")', 'update("user:' + OWNER + '")', 'delete("user:' + OWNER + '")'];

  let created = 0, updated = 0, failed = 0, skipped = 0, firstError = '', calls = 0;
  const BUDGET = 40; // free plan caps subrequests per invocation; leave room for the CSV and the final count
  for (const r of hot){
    if (calls >= BUDGET){ skipped++; continue; }
    const key2 = rowId(r.address + '|' + r.signal);
    const src = {
      leadKey: r.address + '|' + r.signal,
      address: r.address || '', city: r.city || '', state: r.state || '', zip: r.zip || '',
      owner: r.owner || '', ownerMailing: r.owner_mailing || '',
      signal: r.signal || '', source: r.source || '', sourceUrl: r.source_url || '',
      why: r.why || '', score: Number(r.score) || 0, verdict: r.verdict || '',
      amount: Number(r.amount) || 0, recordDate: r.date || ''
    };
    // update first: an existing row costs one call, a new one costs two
    calls++;
    const u = await fetch(base + '/' + key2, {method:'PATCH', headers, body: JSON.stringify({data: Object.assign({}, src, {updatedAt: Date.now()})})});
    if (u.ok){ updated++; continue; }
    if (u.status === 404){
      calls++;
      const c = await fetch(base, {method:'POST', headers, body: JSON.stringify({
        rowId: key2,
        data: Object.assign({}, src, {assigneeId:'', status:'new', note:'', phonesJson:'[]', convertedValue:0, updatedAt: Date.now()}),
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

  return json({ok: failed === 0, created, updated, failed, skipped, total, firstError, hotRows: hot.length, calls, at: new Date().toISOString()});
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

export default {
  async fetch(request, env){
    const url = new URL(request.url);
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
      try{ return await run(env); }
      catch(e){ return json({ok:false, error:String(e).slice(0,300)}, 500); }
    }
    return env.ASSETS.fetch(request);
  }
};
