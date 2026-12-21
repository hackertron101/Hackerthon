// Orbit MVP frontend: Supabase-backed collaboration with a browser-local demo fallback.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const SUPABASE_URL = 'https://zpgoltehptsulrecdwfr.supabase.co';
// Publishable key: intended for browser use with RLS enabled. Never put secret keys here.
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_J9CxqTrqYxJuzgOoz263qg_wPrJiHAO';
const EVENT_SLUG = 'global-impact-hackathon';
const colors = ['yellow', 'mint', 'pink', 'lav'];
const seedIdeas = [
  { id: 'demo-1', title: 'Neighbourhood pantry map', body: 'Show nearby community fridges, pantry shelves, and opening hours in one friendly map.', author: 'Maya Chen', color: 'yellow', votes: 3, ai: false, status: 'shortlisted' },
  { id: 'demo-2', title: 'Surplus food pickup', body: 'Let cafés post end-of-day food bundles for neighbours to claim and collect.', author: 'Sam Rivera', color: 'mint', votes: 4, ai: false, status: 'shortlisted' },
  { id: 'demo-3', title: 'Cook together, waste less', body: 'Match people with extra ingredients to nearby cooks who can make a shared meal.', author: 'Alex Lee', color: 'pink', votes: 1, ai: false, status: 'draft' },
  { id: 'demo-4', title: 'A pantry for every block', body: 'Coordinate recurring ingredient swaps in apartment lobbies and community spaces.', author: 'Jordan Tan', color: 'lav', votes: 2, ai: false, status: 'draft' },
];
// Browser storage is for the demo only. Older versions also cached signed-in team data here; clear it.
try { localStorage.removeItem('orbit-state'); localStorage.removeItem('orbit-app'); } catch {}
let state;
try { state = JSON.parse(localStorage.getItem('orbit-demo')) || {}; } catch { state = {}; }
state.ideas ||= seedIdeas; state.teams ||= [{ id: 'northstar', name: 'Northstar', description: 'Making local food sharing easier', capacity: 5, members: ['Alex Lee', 'Maya Chen', 'Sam Rivera', 'Jordan Tan'], invites: [] }];
state.activeTeam ||= state.teams[0]?.id; state.userVotes ||= {}; state.groups ||= []; state.blocks ||= [];
// A shared preview link carries the prototype in its #fragment and needs no sign-in.
const sharedPreview = location.hash.startsWith('#preview');
let sb = null, session = null, profile = null, remote = false, realtimeChannel = null, people = [];
// Signed-in only: the event row, this person's role in it, and everyone's team membership.
let eventInfo = null, eventRole = null, eventStats = null;
try { if (!sharedPreview && window.supabase?.createClient) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY); } catch (e) { console.warn('Supabase client unavailable', e); }
const demoPeople = [
  ['Maya Chen','Product designer','UTC+8 · Singapore',['Product','Figma','Research'],'MC','#f8d9c2','demo-maya'],
  ['Luca Moretti','Full-stack engineer','UTC+1 · Milan',['React','Node','Climate'],'LM','#dce7ff','demo-luca'],
  ['Priya Nair','Data scientist','UTC+5:30 · Bengaluru',['Python','AI','Food systems'],'PN','#f9dfeb','demo-priya'],
  ['Jordan Tan','Community builder','UTC+8 · Singapore',['Community','Ops','Writing'],'JT','#e8ddff','demo-jordan'],
  ['Sam Rivera','Frontend engineer','UTC−5 · Toronto',['React','Accessibility','Civic tech'],'SR','#d7f1e5','demo-sam'],
  ['Amina Hassan','Visual designer','UTC+3 · Nairobi',['Brand','UX','Storytelling'],'AH','#ffefc7','demo-amina'],
];
people = demoPeople;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
let toastTimer;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2700); }
function persist() { if (!remote) localStorage.setItem('orbit-demo', JSON.stringify(state)); $('#ideaCountStat').textContent = state.ideas.length; renderIdeas(); }
function currentTeam() { return state.teams.find(t => t.id === state.activeTeam) || state.teams[0] || null; }
const pageNames = { home:'Overview', people:'People & teams', ideas:'Ideation board', builder:'Prototype builder', pitch:'Pitch deck', video:'Video checkpoint', organiser:'Organiser' };
function go(page) { $$('.page').forEach(p => p.classList.remove('active')); $('#page-'+page)?.classList.add('active'); $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.page === page)); $('#crumb').textContent = pageNames[page] || page; $('#sidebar').classList.remove('open'); if (page === 'ideas') renderIdeas(); if (page === 'organiser') loadOrganiser(); }
function enterWorkspace() { $('.app').classList.add('workspace-open'); $('#landing').hidden = true; try { sessionStorage.setItem('orbit-workspace-entered','1'); } catch {} }
function joinWorkspace() { enterWorkspace(); showAuth('register'); }
$('#landingExplore').onclick = enterWorkspace;
$('#landingExploreTop').onclick = enterWorkspace;
$('#landingJoin').onclick = joinWorkspace;
$('#landingJoinTop').onclick = joinWorkspace;
try { if (sessionStorage.getItem('orbit-workspace-entered') === '1') enterWorkspace(); } catch {}
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.page));
$$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
$('#menubtn').onclick = () => $('#sidebar').classList.toggle('open');
$('#authClose').onclick = () => $('#authOverlay').classList.remove('open');
$('#demoButton').onclick = () => $('#authOverlay').classList.remove('open');
$('#inviteBtn').onclick = () => { go('people'); toast(currentTeam() ? 'Choose a participant to invite to '+currentTeam().name : 'Create a team first, then invite collaborators'); };

// ---- Registration, sign-in and profile. One dialog, four modes.
// Fill these in before inviting anyone: PDPA and GDPR both require them in the notice.
const PRIVACY = { organiser:'ABC', /* placeholder: see docs/BACKLOG.md */ contact:'', retention:'' };
$$('[data-privacy]').forEach(el => { el.textContent = PRIVACY[el.dataset.privacy] || '[to be added before launch]'; });
$$('.privacy-link').forEach(b => b.onclick = () => $('#privacyDialog').showModal());
const AUTH_TEXT = {
  register:['Register for the hackathon', 'We’ll email you a secure link to confirm your address. There’s no password to remember.'],
  signin:['Welcome back', 'Enter the email address you registered with and we’ll send you a sign-in link.'],
  profile:['Your participant profile', 'Other participants can see everything here. Only organisers can see your email address.'],
};
function showAuth(mode, title, copy) {
  $('#registerForm').style.display = mode === 'register' ? 'block' : 'none';
  $('#authForm').style.display = mode === 'signin' ? 'block' : 'none';
  $('#profileForm').style.display = mode === 'profile' ? 'block' : 'none';
  $('#demoButton').style.display = mode === 'profile' ? 'none' : '';
  $('#authTitle').textContent = title || AUTH_TEXT[mode][0]; $('#authCopy').textContent = copy || AUTH_TEXT[mode][1];
  $('#authStatus').textContent = ''; $('#authOverlay').classList.add('open');
}
$('#toSignin').onclick = () => showAuth('signin'); $('#toRegister').onclick = () => showAuth('register');
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const zones = [...new Set(['UTC', browserZone, ...(Intl.supportedValuesOf?.('timeZone') || [])])].sort();
$('#profileZone').innerHTML = zones.map(z => `<option>${esc(z)}</option>`).join('');
const redirectTo = () => location.href.split('#')[0];
// The organiser names the partner institutions; until then the field is free text.
let institutions = [];
function showInstitutions() {
  if (institutions.length < 2) return;
  for (const id of ['#regInstitution', '#profileInstitution']) {
    const old = $(id), select = document.createElement('select'), options = [...institutions];
    if (id === '#profileInstitution' && eventRole === 'organiser') options.push('Organising team');
    select.id = old.id; select.className = 'input'; select.required = true;
    select.innerHTML = '<option value="">Choose one</option>' + options.map(i => `<option>${esc(i)}</option>`).join('');
    select.value = options.includes(old.value) ? old.value : ''; old.replaceWith(select);
  }
}
async function loadInstitutions() {
  if (!sb) return;
  const { data } = await sb.rpc('registration_options');
  institutions = data?.institutions || []; showInstitutions();
}
const institutionsReady = loadInstitutions().catch(console.error);
async function sendLink(button, email, options, sent) {
  if (!sb) { $('#authStatus').textContent = 'Sign-in is unavailable right now. Reload the page and try again.'; return false; }
  button.disabled = true; $('#authStatus').textContent = 'Sending your link…';
  const { error } = await sb.auth.signInWithOtp({ email, options:{ emailRedirectTo:redirectTo(), ...options } });
  button.disabled = false; $('#authStatus').textContent = error ? error.message : sent;
  return !error;
}
$('#registerForm').onsubmit = async e => {
  e.preventDefault();
  const display_name = $('#regName').value.trim(), institution = $('#regInstitution').value.trim(), email = $('#regEmail').value.trim();
  if (!display_name || !institution) { $('#authStatus').textContent = 'Enter your display name and education institution.'; return; }
  // The details travel with the account, so they survive opening the link on another device.
  if (await sendLink($('#regSubmit'), email, { data:{ display_name, institution, privacy_accepted_at:new Date().toISOString() } }, `Check ${email} for a link to finish registering.`)) $('#registerForm').style.display = 'none';
};
$('#authForm').onsubmit = async e => {
  e.preventDefault(); const email = $('#authEmail').value.trim(), sent = 'If that address is registered, a sign-in link is on its way.';
  // Signing in never creates an account, and never reveals whether an address has one.
  if (!await sendLink($('#authSubmit'), email, { shouldCreateUser:false }, sent) && /signups? not allowed/i.test($('#authStatus').textContent)) $('#authStatus').textContent = sent;
};
const profileIncomplete = () => !profile || ('institution' in profile && (!profile.institution || !profile.privacy_accepted_at || (eventRole === 'participant' && institutions.length === 2 && !institutions.includes(profile.institution))));
function openProfile() {
  showInstitutions();
  const meta = session.user.user_metadata || {}, fromEmail = session.user.email?.split('@')[0];
  // Older accounts were named after their email address; ask for a real choice instead.
  $('#profileName').value = profile ? (profile.display_name === fromEmail && profileIncomplete() ? '' : profile.display_name) : meta.display_name || '';
  $('#profileInstitution').value = profile?.institution || meta.institution || '';
  $('#profileZone').value = zones.includes(profile?.timezone) && !(profileIncomplete() && profile.timezone === 'UTC') ? profile.timezone : browserZone;
  $('#profileSkills').value = (profile?.skills || []).join(', ');
  $('#profileConsentRow').style.display = profile?.privacy_accepted_at ? 'none' : ''; $('#profileConsent').required = !profile?.privacy_accepted_at;
  showAuth('profile', profileIncomplete() ? 'Finish your registration' : '');
}
$('#profileForm').onsubmit = async e => {
  e.preventDefault(); const button = $('#profileSave');
  const row = { display_name:$('#profileName').value.trim(), institution:$('#profileInstitution').value.trim(), timezone:$('#profileZone').value, skills:$('#profileSkills').value.split(',').map(x => x.trim()).filter(Boolean) };
  if (!row.display_name || !row.institution) { $('#authStatus').textContent = 'Enter your display name and education institution.'; return; }
  if (!profile?.privacy_accepted_at) row.privacy_accepted_at = new Date().toISOString();
  button.disabled = true;
  const { data, error } = await (profile ? sb.from('profiles').update(row).eq('id', session.user.id) : sb.from('profiles').insert({ id:session.user.id, ...row })).select('*').single();
  button.disabled = false;
  if (error) { $('#authStatus').textContent = 'Not saved: ' + error.message; return; }
  profile = data; $('#authOverlay').classList.remove('open'); await enterAsParticipant();
};
$('.profile').onclick = () => { if (session?.user && eventRole) openProfile(); };
$('.profile').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('.profile').click(); } };
// Loads the profile, creating it from the registration form if this is the first visit.
async function syncProfile(user) {
  const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (error) throw error;
  profile = data; if (profile) return;
  const { display_name, institution, privacy_accepted_at } = user.user_metadata || {};
  if (!display_name || !institution || !privacy_accepted_at) return;
  const created = await sb.from('profiles').insert({ id:user.id, display_name:String(display_name).slice(0, 60), institution:String(institution).slice(0, 120), privacy_accepted_at, timezone:browserZone }).select('*').single();
  if (created.error) throw created.error;
  profile = created.data;
}
// Loads run one at a time, so an older response can never replace a newer one.
let loading = null, loadAgain = false, reloadTimer = null;
function loadRemote() {
  if (loading) { loadAgain = true; return loading; }
  loading = (async () => { do { loadAgain = false; await loadRemoteOnce(); } while (loadAgain); })().finally(() => { loading = null; });
  return loading;
}
function queueReload() { reloadTimer ||= setTimeout(() => { reloadTimer = null; loadRemote().catch(console.error); }, 200); }
async function loadRemoteOnce() {
  if (!sb || !session?.user) return;
  remote = true;
  const userId = session.user.id;
  const [teamsRes, membersRes, profilesRes, invitesRes, eventRes, eventMembersRes] = await Promise.all([
    sb.from('teams').select('*').order('created_at'),
    sb.from('team_members').select('team_id,user_id,role,active').eq('active', true),
    sb.from('profiles').select('*'),
    sb.from('team_invites').select('id,team_id,inviter_id,status,teams(name,description,capacity)').eq('invitee_id', userId).eq('status','pending'),
    sb.from('events').select('*').eq('slug', EVENT_SLUG).maybeSingle(),
    eventRole ? sb.from('event_members').select('user_id,role').eq('status','active') : { data:null },
  ]);
  for (const r of [teamsRes,membersRes,profilesRes,invitesRes,eventRes,eventMembersRes]) if (r.error) throw r.error;
  eventInfo = eventRes.data;
  const activeIds = eventMembersRes.data && new Set(eventMembersRes.data.map(m => m.user_id));
  const teamSizes = teamsRes.data.map(t => ({ capacity:t.capacity, n:membersRes.data.filter(m => m.team_id === t.id).length })).filter(t => t.n);
  eventStats = { participants:eventMembersRes.data ? eventMembersRes.data.filter(m => m.role === 'participant').length : profilesRes.data.length, teams:teamSizes.length, open:teamSizes.filter(t => t.n < t.capacity).length };
  const myMembers = membersRes.data.filter(m => m.user_id === userId);
  const ownIds = myMembers.map(m => m.team_id);
  state.teams = teamsRes.data.filter(t => ownIds.includes(t.id)).map(t => ({
    ...t, members: membersRes.data.filter(m=>m.team_id===t.id).map(m=>profilesRes.data.find(p=>p.id===m.user_id)?.display_name || 'Participant'),
    memberRows:membersRes.data.filter(m=>m.team_id===t.id), invites:[],
  }));
  state.inbox = invitesRes.data || [];
  if (!state.teams.some(t=>t.id===state.activeTeam)) state.activeTeam = state.teams[0]?.id || null;
  people = profilesRes.data.filter(p=>p.id!==userId&&(!activeIds||activeIds.has(p.id))).map(p=>[p.display_name,p.institution||'Participant',`${p.timezone||'UTC'}`,p.skills||[],'•','#e9edfa',p.id]);
  renderTeams(); renderPeople();
  const team = currentTeam();
  if (team) {
    if (appDirty && appTeamId !== team.id) await saveApp();
    const savesBefore = appSaveCount;
    const [ideasRes,votesRes,groupsRes,appRes] = await Promise.all([
      sb.from('ideas').select('*').eq('team_id',team.id).order('created_at'),
      sb.from('idea_votes').select('idea_id,user_id'),
      sb.from('idea_groups').select('*').eq('team_id',team.id),
      sb.from('app_projects').select('*').eq('team_id',team.id).maybeSingle(),
    ]);
    for (const r of [ideasRes,votesRes,groupsRes,appRes]) if (r.error) throw r.error;
    // Board order follows the saved card positions.
    const teamIdeas = (ideasRes.data || []).sort((a,b)=>a.position_y-b.position_y||a.position_x-b.position_x);
    state.ideas = teamIdeas.map(i=>({ ...i, body:i.solution||i.problem, author:i.author_id===userId ? profile.display_name : profilesRes.data.find(p=>p.id===i.author_id)?.display_name || 'Former participant', votes:(votesRes.data||[]).filter(v=>v.idea_id===i.id).length, ai:!!i.generation_id, group:groupsRes.data.find(g=>g.id===i.group_id)?.name||'', group_id:i.group_id, ...ideaEdits[i.id] }));
    state.userVotes = Object.fromEntries((votesRes.data||[]).filter(v=>v.user_id===userId).map(v=>[v.idea_id,true]));
    state.groups = groupsRes.data || [];
    // Unsaved prototype edits are never replaced here; saveApp() merges them instead.
    const switched = appTeamId !== team.id;
    if (appRes.data && (switched || (!appDirty && !appSaving && appSaveCount === savesBefore && appRes.data.updated_at !== appVersion))) {
      appTeamId = team.id; adoptAppRow(appRes.data); showApp(appBase); setSaveStatus('All changes saved');
    }
  } else { state.ideas=[]; state.userVotes={}; }
  persist(); renderEvent(); setupRealtime(team?.id);
}
let realtimeKey = null;
function setupRealtime(teamId) {
  if (!sb || !session?.user) return;
  const key = `orbit-${session.user.id}-${teamId || 'none'}`;
  if (realtimeChannel && realtimeKey === key) return;
  if (realtimeChannel) sb.removeChannel(realtimeChannel);
  realtimeKey = key;
  let channel=sb.channel(key);
  channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'team_invites',filter:`invitee_id=eq.${session.user.id}`},queueReload);
  if(teamId){
    channel=channel
      .on('postgres_changes',{event:'*',schema:'public',table:'team_members',filter:`team_id=eq.${teamId}`},queueReload)
      .on('postgres_changes',{event:'*',schema:'public',table:'team_invites',filter:`team_id=eq.${teamId}`},queueReload)
      .on('postgres_changes',{event:'*',schema:'public',table:'ideas',filter:`team_id=eq.${teamId}`},queueReload)
      .on('postgres_changes',{event:'*',schema:'public',table:'idea_groups',filter:`team_id=eq.${teamId}`},queueReload)
      .on('postgres_changes',{event:'*',schema:'public',table:'idea_votes'},queueReload)
      .on('postgres_changes',{event:'*',schema:'public',table:'app_projects',filter:`team_id=eq.${teamId}`},queueReload);
  }
  realtimeChannel=channel.subscribe(status => { if (status === 'SUBSCRIBED') queueReload(); }); // catch up after a dropped connection
}
// ---- Overview figures for signed-in people. The demo keeps its sample content.
const eventTime = iso => new Intl.DateTimeFormat(undefined, { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', timeZone:profile?.timezone || undefined }).format(new Date(iso));
function timeLeft(iso) { const m = Math.floor((new Date(iso) - Date.now()) / 60000); return m <= 0 ? 'Closed' : m >= 2880 ? `${Math.floor(m / 1440)} days` : `${Math.floor(m / 60)}h ${m % 60}m`; }
function renderEvent() {
  if (!remote || !eventInfo || !eventStats) return;
  const e = eventInfo, team = currentTeam(), text = (id, v) => { $(id).textContent = v; }, past = iso => iso && new Date(iso) < new Date();
  $$('.event-name').forEach(el => { el.textContent = e.name; });
  $$('.team-name').forEach(el => { el.textContent = team?.name || 'No team yet'; });
  text('#eventPillInfo', e.starts_at ? eventTime(e.starts_at) : 'Dates to be announced');
  text('#homeEyebrow', e.status === 'closed' ? 'Event closed' : e.starts_at && !past(e.starts_at) ? 'Starts ' + eventTime(e.starts_at) : 'Event open');
  text('#homeSub', team ? 'Add an idea or explore the board together.' : 'Find your people first: create a team or accept an invitation.');
  text('#statPeople', eventStats.participants); text('#statPeopleNote', 'Joined so far');
  text('#statTeams', eventStats.teams); text('#statTeamsNote', eventStats.open + ' with room to join');
  text('#statIdeasNote', state.ideas.filter(i => i.status === 'shortlisted').length + ' shortlisted');
  text('#statTime', e.submission_deadline ? timeLeft(e.submission_deadline) : 'Not set'); text('#statTimeNote', e.submission_deadline ? eventTime(e.submission_deadline) : 'Organisers will announce it');
  text('#journeyZone', 'Times in ' + (profile?.timezone || 'your timezone'));
  const phases = [['Meet your people','Browse profiles and form a team',e.team_deadline],['Ideate & choose','Shortlist one idea by team vote',null],['Build the prototype','Bring your chosen idea to life',null],['Submit','Finish your prototype',e.submission_deadline]];
  $('#phaseList').innerHTML = phases.map(([name, note, due], n) => `<div class="phase ${past(due) ? 'done' : ''}"><span class="phase-icon">${past(due) ? '✓' : n + 1}</span><div><b>${name}</b><small>${note}</small></div><time>${due ? (past(due) ? 'Closed' : 'By ' + esc(eventTime(due))) : ''}</time></div>`).join('');
  $('#homeTeam').innerHTML = team ? `<div class="chips">${team.members.map(m => `<span class="chip">${esc(m)}</span>`).join('')}</div><p style="font-size:13px;color:var(--muted)">${esc(team.description || 'No team brief yet')}</p>` : '<p style="font-size:13px;color:var(--muted)">You are not on a team yet.</p>';
  $('#homeActivity').style.display = 'none'; text('#homePeople', eventStats.participants + ' participants'); text('#teamLimit', `Team limit: ${e.team_capacity || 5} people.`);
  $('#navOrganiser').style.display = eventRole === 'organiser' ? '' : 'none';
}
setInterval(renderEvent, 60000);
const JOIN_BLOCKED = {
  not_invited:['You’re not on the invite list', 'This event is invite-only. Ask the organiser to add the email address you signed in with, then reload this page.'],
  closed:['This event isn’t open for new participants', 'Ask the organiser if you think this is a mistake.'],
  removed:['You no longer have access', 'An organiser removed this account from the event. Contact them if you think this is a mistake.'],
};
// True if this person may enter. The database enforces the same rule on every table.
async function enterEvent() {
  const { data, error } = await sb.rpc('join_event');
  if (error?.code === 'PGRST202') { eventRole = null; return true; } // organiser.sql has not been run on this project yet
  if (error) throw error;
  if (!JOIN_BLOCKED[data]) { eventRole = data; return true; }
  remote = false; eventRole = null;
  showAuth('blocked', ...JOIN_BLOCKED[data]); $('#authStatus').textContent = 'Signed in as ' + session.user.email;
  return false;
}
async function establishSession(s) {
  session=s;
  if (s?.user) enterWorkspace();
  if (!s?.user || !sb) { remote=false; $('#authButton').textContent='Sign in to sync'; $('.topright .badge').textContent='◉ Preview · saved in this browser'; return; }
  try {
    $('#authButton').textContent = 'Sign out';
    await institutionsReady;
    if (!await enterEvent()) return;
    await syncProfile(s.user);
    if (profileIncomplete()) { openProfile(); return; }
    $('#authOverlay').classList.remove('open'); await enterAsParticipant();
  } catch(e) { console.error(e); toast('Could not load workspace. Check Supabase setup.'); }
}
async function enterAsParticipant() {
  $('.topright .badge').textContent='● Supabase synced';
  $('.profile b').textContent=profile.display_name; $('.profile small').textContent=`${eventRole==='organiser'?'Organiser':'Participant'} · ${profile.timezone||'UTC'}`; $('#userAvatar').textContent=profile.display_name.split(/\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase();
  const first = !remote; await loadRemote(); if (first) toast('Connected: your workspace will sync across devices');
}
$('#authButton').onclick = async () => { if(session?.user){ await sb.auth.signOut(); session=null; location.reload(); } else showAuth('signin'); };
if(sb) sb.auth.getSession().then(({data})=>establishSession(data.session)).catch(console.error);
if(sb) sb.auth.onAuthStateChange((_event,s)=>{session=s;if(s?.user) setTimeout(()=>establishSession(s),0);});

function renderTeams() {
  const box=$('#teamSummary'); if(!box)return;
  const teams=state.teams||[];
  const cards=teams.map(t=>`<div class="card panel" style="cursor:pointer;border-color:${t.id===state.activeTeam?'#8ea1ff':'var(--line)'}" data-team="${t.id}"><div class="panelhead"><h2>${esc(t.name)}</h2><span>${t.members?.length||0}/${t.capacity||5}</span></div><div style="font-size:12px;color:var(--muted)">${esc(t.description||'No team brief yet')}</div><div class="chips" style="margin-top:10px">${(t.members||[]).map(n=>`<span class="chip">${esc(n)}</span>`).join('')}</div></div>`).join('');
  const inbox=(state.inbox||[]).map(i=>`<div class="card panel"><div class="panelhead"><h2>Invitation to ${esc(i.teams?.name||'a team')}</h2><button class="btn small primary accept-invite" data-invite="${i.id}">Accept</button></div><div style="font-size:12px;color:var(--muted)">${esc(i.teams?.description||'Join this team to collaborate.')}</div></div>`).join('');
  box.innerHTML=(cards||'<div class="card team-summary-empty">You are not on a team yet. Create one or accept an invitation.</div>')+inbox;
  $$('[data-team]').forEach(el=>el.onclick=()=>{state.activeTeam=el.dataset.team;persist();renderTeams();renderPeople();if(remote)loadRemote().catch(console.error);toast('Switched to '+currentTeam().name)});
  $$('.accept-invite').forEach(b=>b.onclick=async()=>{const id=b.dataset.invite;if(remote){const {error}=await sb.rpc('accept_team_invite',{invite_uuid:id});if(error){toast(error.message);return;}await loadRemote();}else{toast('Sign in to accept a team invite');} });
}
function renderPeople() {
  const t=currentTeam();
  $('#teamNotice').innerHTML=t?`Your active team is <b>${esc(t.name)}</b> · ${t.members?.length||0} of ${t.capacity||5} spots filled${t.invites?.length?` · ${t.invites.length} invitation${t.invites.length===1?'':'s'} pending`:''}.`:'Create or join a team to start collaborating.';
  $('#peopleGrid').innerHTML=people.map(p=>{const pending=t?.invites?.includes(p[0]);const inTeam=t?.members?.includes(p[0]);const full=t&&(t.members?.length||0)>=(t.capacity||5);return `<div class="card person"><div class="avatar" style="background:${p[5]}">${esc(p[4])}</div><div><h3>${esc(p[0])}</h3><p>${esc(p[1])} · ${esc(p[2])}</p><div class="chips">${(p[3]||[]).map(x=>`<span class="chip">${esc(x)}</span>`).join('')}</div><button class="btn small invite-person" data-user="${p[6]||''}" data-person="${esc(p[0])}" ${(pending||inTeam||full||!t)?'disabled':''}>${inTeam?'✓ On your team':pending?'✓ Invited':full?'Team full':!t?'Create a team first':'＋ Invite to team'}</button></div></div>`;}).join('');
  $$('.invite-person:not(:disabled)').forEach(b=>b.onclick=async()=>{const t=currentTeam();if(remote){const {error}=await sb.from('team_invites').insert({team_id:t.id,inviter_id:session.user.id,invitee_id:b.dataset.user});if(error){toast(error.message);return;}toast('Invitation sent to '+b.dataset.person);await loadRemote();}else{t.invites.push(b.dataset.person);persist();renderTeams();renderPeople();toast('Invitation sent to '+b.dataset.person);}});
}
$('#peopleSearch').oninput=e=>{const q=e.target.value.toLowerCase();$$('#peopleGrid .person').forEach(card=>card.style.display=card.textContent.toLowerCase().includes(q)?'flex':'none');};
$('#createTeam').onclick=async()=>{const name=prompt('Give your team a name:');if(!name?.trim())return;const description=prompt('What do you want to build together?')||'';if(remote){const {error}=await sb.rpc('create_team',{team_name:name.trim(),team_description:description,team_capacity:eventInfo?.team_capacity||5});if(error){toast(error.message);return;}await loadRemote();toast('Team created. Invite collaborators to join.');}else{const t={id:'team-'+Date.now(),name:name.trim(),description,capacity:5,members:['Alex Lee'],invites:[]};state.teams.push(t);state.activeTeam=t.id;persist();renderTeams();renderPeople();toast('Team created. Sign in to sync invitations across devices.');}};

// Card text typed but not yet saved, by idea id. Reloads keep it instead of the server copy.
const ideaEdits = {};
let ideasStale = false;
const editingIdea = () => !!document.activeElement?.closest?.('.idea [contenteditable]');
async function saveIdeaField(id, field) {
  const it = state.ideas.find(i => i.id == id), text = ideaEdits[id]?.[field];
  if (!it || text === undefined) return;
  if (remote && !String(id).startsWith('demo-')) {
    const { error } = await sb.from('ideas').update(field === 'title' ? { title:text } : { solution:text }).eq('id', id);
    if (error) { toast('Idea not saved: ' + error.message); return; }
  }
  if (ideaEdits[id]?.[field] === text) { delete ideaEdits[id][field]; if (!Object.keys(ideaEdits[id]).length) delete ideaEdits[id]; }
  if (remote) queueReload(); else persist();
}
function renderIdeas() {
  if(!$('#canvas'))return;
  // Redrawing would throw away the cursor and text of a card being edited; wait until it loses focus.
  if (editingIdea()) { ideasStale = true; return; }
  ideasStale = false;
  const checked = new Set($$('.idea-select:checked').map(x => x.dataset.idea));
  $('#boardCount').textContent=`${state.ideas.length} ideas · ${(state.groups||[]).length} groups · ${remote?'shared team board':'local demo'}`;
  $('#canvas').style.transform=`scale(${state.zoom||100}/100)`; $('#canvas').style.transformOrigin='top left'; $('#zoomLabel').textContent=(state.zoom||100)+'%';
  $('#canvas').classList.toggle('list-mode',state.view==='list'); $('#canvas').style.display=state.view==='list'?'block':'grid';
  $('#canvas').innerHTML=state.ideas.map((i,n)=>`<article class="idea ${i.color||colors[n%4]}" draggable="true" data-id="${i.id}" style="--rot:${n%2?'.5deg':'-0.5deg'}"><span class="idea-index"><label class="idea-select-label"><input type="checkbox" class="idea-select" data-idea="${i.id}"> #${n+1}</label></span><h3 contenteditable="true" data-field="title">${esc(i.title)}</h3><p contenteditable="true" data-field="body">${esc(i.body)}</p><div class="author"><span>${esc(i.author||'Team member')}</span>${i.demo?'<span class="ai-label">Sample idea</span>':i.ai?'<span class="ai-label">✧ AI draft</span>':''}</div><div class="toolbar" style="margin-top:10px"><button class="btn small vote-btn" data-vote="${i.id}" ${state.userVotes[i.id]?'disabled':''}>${state.userVotes[i.id]?'✓ Voted':'♡ Vote'} · ${i.votes||0}</button><button class="btn small shortlist-btn" data-shortlist="${i.id}">${i.status==='selected'?'✓ Selected':i.status==='shortlisted'?'★ Shortlisted':'☆ Shortlist'}</button></div>${i.group?`<span class="chip" style="margin-top:7px">${esc(i.group)}</span>`:''}</article>`).join('')||'<div class="empty">No ideas yet. Add your first idea or invite your teammates.</div>';
  $$('.idea-select').forEach(x => { x.checked = checked.has(x.dataset.idea); });
  $$('.idea [contenteditable]').forEach(el => {
    const id = el.closest('.idea').dataset.id, field = el.dataset.field;
    el.oninput = () => { const it = state.ideas.find(i => i.id == id); if (!it) return; it[field] = el.textContent; (ideaEdits[id] ||= {})[field] = el.textContent; };
    // The short delay lets a click on a card button land before the card is redrawn.
    el.onblur = () => { saveIdeaField(id, field); setTimeout(() => { if (ideasStale) renderIdeas(); }, 300); };
  });
  $$('.vote-btn:not(:disabled)').forEach(b=>b.onclick=async()=>{const it=state.ideas.find(i=>i.id==b.dataset.vote);if(!it||state.userVotes[it.id])return;if(remote&&!String(it.id).startsWith('demo-')){const {error}=await sb.from('idea_votes').insert({idea_id:it.id,user_id:session.user.id});if(error){toast(error.code==='23505'?'You already voted for this idea':error.message);return;}state.userVotes[it.id]=true;await loadRemote();}else{it.votes=(it.votes||0)+1;state.userVotes[it.id]=true;persist();}toast('Your vote was added');});
  $$('.shortlist-btn').forEach(b=>b.onclick=async()=>{const it=state.ideas.find(i=>i.id==b.dataset.shortlist);if(!it)return;it.status=it.status==='shortlisted'?'draft':'shortlisted';if(remote&&!String(it.id).startsWith('demo-')){const {error}=await sb.from('ideas').update({status:it.status}).eq('id',it.id);if(error){toast(error.message);return;}}persist();});
  $$('.idea').forEach(card=>{card.ondragstart=e=>e.dataTransfer.setData('text/plain',card.dataset.id);card.ondragover=e=>e.preventDefault();card.ondrop=async e=>{e.preventDefault();if(editingIdea())document.activeElement.blur();const a=state.ideas.findIndex(i=>i.id==e.dataTransfer.getData('text/plain')),b=state.ideas.findIndex(i=>i.id==card.dataset.id);if(a<0||b<0)return;const [item]=state.ideas.splice(a,1);state.ideas.splice(b,0,item);if(remote){await Promise.all(state.ideas.map((i,n)=>String(i.id).startsWith('demo-')?null:sb.from('ideas').update({position_x:(n%3)*240,position_y:Math.floor(n/3)*190}).eq('id',i.id)));}persist();}});
  $('#voteList').innerHTML=state.ideas.map(i=>`<div class="vote-row"><span><b>${esc(i.title)}</b>${i.ai?' · AI draft':''}${i.status==='shortlisted'?' · ★ shortlist':''}</span><span>${i.votes||0} votes</span></div>`).join('');
  const pool=state.ideas.filter(i=>i.status==='shortlisted').length?state.ideas.filter(i=>i.status==='shortlisted'):state.ideas;const top=[...pool].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];$('#shortlistSummary').innerHTML=top?`<div class="vote-row" style="margin-top:6px"><span>Leading idea</span><b>${esc(top.title)}</b></div>`:'';
}
$('#addIdea').onclick=()=>$('#ideaDialog').showModal();$('#ideaForm').onsubmit=async e=>{e.preventDefault();const title=$('#ideaTitleInput').value.trim();if(!title)return;const problem=$('#ideaProblemInput').value.trim();const audience=$('#ideaAudienceInput').value.trim();const body=$('#ideaSolutionInput').value.trim();const team=currentTeam();if(remote&&team){const {error}=await sb.from('ideas').insert({team_id:team.id,author_id:session.user.id,title,problem,audience,solution:body,status:'draft',color:colors[state.ideas.length%4]});if(error){toast(error.message);return;}await loadRemote();}else{state.ideas.unshift({id:'local-'+Date.now(),title,body,problem,audience,author:profile?.display_name||'Alex Lee',color:colors[state.ideas.length%4],votes:0,status:'draft'});persist();}$('#ideaForm').reset();$('#ideaDialog').close();toast('Idea added to the board');};
$('#newGroup').onclick=async()=>{const selected=$$('.idea-select:checked').map(x=>x.dataset.idea);if(selected.length<2){toast('Select at least two cards using their checkboxes');return;}const name=prompt('Name this group:')||'Idea cluster';const team=currentTeam();let groupId='local-'+Date.now();if(remote&&team){const {data,error}=await sb.from('idea_groups').insert({team_id:team.id,name,created_by:session.user.id}).select('id').single();if(error){toast(error.message);return;}groupId=data.id;for(const id of selected){const {error:upErr}=await sb.from('ideas').update({group_id:groupId}).eq('id',id);if(upErr){toast(upErr.message);return;}}}else state.groups.push({id:groupId,name});selected.forEach(id=>{const it=state.ideas.find(x=>x.id===id);if(it){it.group=name;it.group_id=groupId;}});persist();toast('Grouped '+selected.length+' ideas as '+name);};$('#zoomIn').onclick=()=>{state.zoom=Math.min(125,(state.zoom||100)+10);persist();}; $('#zoomOut').onclick=()=>{state.zoom=Math.max(70,(state.zoom||100)-10);persist();};
$('#viewToggle').onclick=()=>{state.view=state.view==='canvas'?'list':'canvas';$('#viewToggle').textContent=state.view==='canvas'?'☷ List view':'▦ Canvas view';renderIdeas();};
$('#selectIdea').onclick=async()=>{const pool=state.ideas.filter(i=>i.status==='shortlisted');const candidates=pool.length?pool:state.ideas;if(!candidates.length){toast('Add an idea first');return;}const top=[...candidates].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];if(!confirm(`Lock “${top.title}” as your team’s idea?`))return;state.selected=top.id;if(remote&&!String(top.id).startsWith('demo-')){const {error}=await sb.from('ideas').update({status:'selected'}).eq('id',top.id);if(error){toast(error.message);return;}updateApp();}persist();toast('Selected for build: '+top.title);};

async function autoIdeate() {
  const challenge=$('#prompt').value.trim()||'Make neighbourhood food sharing easier and more welcoming';const count=Number($('#ideaNumber').value)||5;const button=$('#autoIdeate');button.disabled=true;button.textContent='✧ Generating…';
  try {
    let ideas;
    if(remote&&currentTeam()){
      const {data,error}=await sb.functions.invoke('auto-ideate',{body:{team_id:currentTeam().id,challenge,count,team_context:currentTeam().description||''}});
      if(error)throw error;ideas=data.ideas;
    } else {
      const samples=[['Neighbourhood food passport','A simple profile card that helps neighbours share dietary needs, pickup windows, and food preferences.'],['Community fridge radar','A live map showing what is available nearby and when it was last refreshed.'],['Rescue dinner circles','Small local groups coordinate quick meals from ingredients that would otherwise go unused.'],['Pantry buddy match','Pair first-time donors with a nearby volunteer who can help them list and deliver surplus.'],['Shared shelf signals','A lightweight label and QR flow that makes community pantry stock easy to browse.'],['Market close-out club','Nearby vendors offer end-of-day bundles to residents through one shared pickup window.'],['Recipe remix board','Turn a list of spare ingredients into a community meal plan and invite neighbours.'],['Block-by-block food pulse','Show anonymised demand and supply trends to help communities plan food support.']];ideas=samples.slice(0,count).map(x=>({title:x[0],solution:x[1],demo:true}));toast('Sample idea cards added. Sign in to use live OpenAI generation.');
    }
    if(!remote){state.ideas.unshift(...ideas.map((x,k)=>({id:'ai-'+Date.now()+'-'+k,title:x.title,body:x.solution||x.problem,author:x.demo?'Orbit demo':'AI co-ideator',color:colors[(state.ideas.length+k)%4],votes:0,ai:!x.demo,demo:!!x.demo,status:'draft'})));persist();}
    else await loadRemote();
  } catch(e){console.error(e);toast('AI generation failed. Check sign-in, team membership, and the Supabase function.');}
  finally{button.disabled=false;button.textContent='✧ Auto-ideate with AI';}
}
$('#autoIdeate').onclick=autoIdeate; $('#refineIdeas').onclick=()=>{$('#prompt').value='Make the current ideas more feasible for a weekend prototype';autoIdeate();};

// --- Prototype sync. Saves only succeed against the version we last loaded; if a
// teammate saved first, their changes and ours are merged and the save is retried.
const PALETTES = { green:['#e7edff','#f3edff'], blue:['#dff3ff','#e8f4ff'], violet:['#efe5ff','#f8edff'] };
const heroBackground = theme => { const c = Object.hasOwn(PALETTES, theme) ? PALETTES[theme] : PALETTES.green; return `linear-gradient(120deg,${c[0]},${c[1]})`; };
const STARTER = { title:'Good food should find its way to everyone.', copy:'A neighbourhood-powered network connecting surplus food with the people who need it.' };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
let appSaveTimer, appBase = null, appExtra = {}, appVersion = null, appTeamId = null, appDirty = false, appSaving = false, appSaveCount = 0;
function normalBlocks(blocks) { return (Array.isArray(blocks) ? blocks : []).map(b => typeof b === 'string' ? { type:b, body:'Click to edit this section content.' } : { ...b }); }
function readApp() { return { name:$('#editName').value, title:$('#editTitle').value, copy:$('#editCopy').value, theme:$('#themeSelect').value, selected_idea_id:state.selected || null, blocks:normalBlocks(state.blocks) }; }
function adoptAppRow(row) {
  const { title, copy, theme, selected_idea_id, blocks, ...extra } = row.app_definition || {};
  appBase = { name:row.name ?? 'Team prototype', title:title ?? STARTER.title, copy:copy ?? STARTER.copy, theme:Object.hasOwn(PALETTES, theme) ? theme : 'green', selected_idea_id:selected_idea_id || null, blocks:normalBlocks(blocks) };
  appExtra = extra; appVersion = row.updated_at;
}
function setSaveStatus(t) { $('#saveStatus').textContent = t; }
function mergeApp(base, mine, theirs) {
  let conflict = false;
  const pick = (b, m, t) => { if (same(m, b)) return t; if (!same(t, b) && !same(t, m)) conflict = true; return m; };
  const shape = blocks => blocks.map(b => b.type);
  const app = {};
  for (const k of Object.keys(theirs)) app[k] = k === 'blocks' && same(shape(base[k]), shape(mine[k])) && same(shape(base[k]), shape(theirs[k]))
    ? theirs[k].map((t, i) => pick(base[k][i], mine[k][i], t)) : pick(base[k], mine[k], theirs[k]);
  return { app, conflict };
}
function showApp(app) {
  const put = (id, v) => { if ($(id).value !== v) $(id).value = v; };
  put('#editName', app.name); put('#editTitle', app.title); put('#editCopy', app.copy); put('#themeSelect', app.theme);
  state.selected = app.selected_idea_id;
  const els = $$('[data-block-content]'), old = normalBlocks(state.blocks), next = normalBlocks(app.blocks);
  state.blocks = next;
  // Same blocks, new text: update in place so nobody loses their cursor.
  if (els.length === next.length && same(old.map(b => b.type), next.map(b => b.type))) els.forEach((el, i) => { if (el.textContent !== next[i].body) el.textContent = next[i].body; });
  else renderBuilderBlocks();
  updateApp(false);
}
async function saveApp() {
  clearTimeout(appSaveTimer);
  if (!appDirty || appSaving || !appTeamId) return;
  appSaving = true; setSaveStatus('Saving…');
  const teamId = appTeamId;
  try {
    while (appDirty) {
      const mine = readApp(), { name, ...definition } = mine;
      appDirty = false;
      const { data, error } = await sb.from('app_projects').update({ name, app_definition:{ ...appExtra, ...definition }, updated_by:session.user.id, updated_at:new Date().toISOString() })
        .eq('team_id', teamId).eq('updated_at', appVersion).select('updated_at').maybeSingle();
      if (error) throw error;
      if (data) { appBase = mine; appVersion = data.updated_at; appSaveCount++; continue; }
      const fresh = await sb.from('app_projects').select('*').eq('team_id', teamId).single();
      if (fresh.error) throw fresh.error;
      const base = appBase; adoptAppRow(fresh.data);
      const merged = mergeApp(base, readApp(), appBase);
      showApp(merged.app); appDirty = true;
      if (merged.conflict) toast('A teammate changed the same part. Your version was kept.');
    }
    setSaveStatus('All changes saved');
  } catch (e) {
    console.error(e); appDirty = true; setSaveStatus('Not saved, retrying…'); appSaveTimer = setTimeout(saveApp, 5000);
  } finally { appSaving = false; }
}
function updateApp(saveRemote = true) {
  const app = readApp();
  $('#appNameNav').textContent = app.name; $('#appTitle').textContent = app.title; $('#appCopy').textContent = app.copy;
  $('#preview .hero').style.background = heroBackground(app.theme);
  if (!remote) localStorage.setItem('orbit-demo-app', JSON.stringify(app));
  if (!saveRemote) return;
  if (remote && appTeamId) { appDirty = true; setSaveStatus('Saving…'); clearTimeout(appSaveTimer); appSaveTimer = setTimeout(saveApp, 500); }
  else setSaveStatus('Saved in this browser');
}
window.addEventListener('beforeunload', e => { if (appDirty || appSaving || (remote && Object.keys(ideaEdits).length)) e.preventDefault(); });
['editName','editTitle','editCopy'].forEach(id=>$('#'+id).oninput=()=>updateApp());
function renderBuilderBlocks(){if(!$('#blocks'))return;state.blocks=(state.blocks||[]).map(b=>typeof b==='string'?{type:b,body:'Click to edit this section content.'}:b);$('#blocks').innerHTML='<div class="preview-grid"><div class="preview-card"><b>🥕 Share extra</b>List surplus food from your kitchen or shop.</div><div class="preview-card"><b>📍 Find nearby</b>Discover free food within walking distance.</div></div>'+(state.blocks||[]).map((b,i)=>{return `<div class="preview-card block-instance" style="margin-top:10px"><div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(b.type)}</b><span><button class="btn small block-up" data-index="${i}">↑</button><button class="btn small block-down" data-index="${i}">↓</button><button class="btn small block-remove" data-index="${i}">×</button></span></div><p contenteditable="true" data-block-content="${i}">${esc(b.body||'Click to edit this section content.')}</p></div>`;}).join('');
  $$('[data-block-content]').forEach(el=>el.oninput=()=>{state.blocks[Number(el.dataset.blockContent)].body=el.textContent;persist();updateApp();});
  $$('.block-remove').forEach(b=>b.onclick=()=>{state.blocks.splice(Number(b.dataset.index),1);persist();renderBuilderBlocks();updateApp();});
  $$('.block-up').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.index);if(i>0){[state.blocks[i-1],state.blocks[i]]=[state.blocks[i],state.blocks[i-1]];persist();renderBuilderBlocks();updateApp();}});
  $$('.block-down').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.index);if(i<state.blocks.length-1){[state.blocks[i+1],state.blocks[i]]=[state.blocks[i],state.blocks[i+1]];persist();renderBuilderBlocks();updateApp();}});
}
$$('.block').forEach(b=>b.onclick=()=>{state.blocks.push({type:b.dataset.block,body:'Click to edit this section content.'});persist();renderBuilderBlocks();updateApp();toast(b.dataset.block+' added to your prototype');});
$('#restoreBuilder').onclick=()=>{state.blocks=[];$('#editName').value='Neighbourhood Table';$('#editTitle').value=STARTER.title;$('#editCopy').value=STARTER.copy;renderBuilderBlocks();updateApp();toast('Starter restored');};
// The link holds a snapshot of the prototype, so anyone can open it without an account.
function encodePreview(app) {
  const bytes = new TextEncoder().encode(JSON.stringify(app));
  return btoa(Array.from(bytes, b => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function decodePreview(text) {
  const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const app = JSON.parse(new TextDecoder().decode(Uint8Array.from(raw, c => c.charCodeAt(0))));
  if (!app || typeof app.name !== 'string' || !Array.isArray(app.blocks)) throw new Error('Not a prototype');
  return app;
}
$('#sharePreview').onclick = async () => {
  const { name, title, copy, theme, blocks } = readApp();
  const link = location.origin + location.pathname + '#preview=' + encodePreview({ name, title, copy, theme, blocks });
  try { await navigator.clipboard.writeText(link); toast('Link copied. It shows the prototype as it is now.'); }
  catch { prompt('Copy this preview link:', link); }
};
function showSharedPreview() {
  const box = document.createElement('main'); box.id = 'sharedPreview';
  const home = `<a class="btn small" href="${esc(location.pathname)}">Open Orbit</a>`;
  try {
    const app = decodePreview(location.hash.replace(/^#preview=?/, ''));
    document.title = app.name + ' · Orbit preview';
    box.innerHTML = `<div class="shared-bar"><span>Read-only prototype preview, made by a hackathon participant</span>${home}</div>` + $('#preview').outerHTML;
    const put = (sel, v) => { box.querySelector(sel).textContent = String(v ?? ''); };
    put('#appNameNav', app.name); put('#appTitle', app.title); put('#appCopy', app.copy);
    box.querySelector('.hero').style.background = heroBackground(app.theme);
    box.querySelector('#blocks').innerHTML = '<div class="preview-grid"><div class="preview-card"><b>🥕 Share extra</b>List surplus food from your kitchen or shop.</div><div class="preview-card"><b>📍 Find nearby</b>Discover free food within walking distance.</div></div>'
      + app.blocks.map(b => `<div class="preview-card" style="margin-top:10px"><b>${esc(b?.type)}</b><p>${esc(b?.body)}</p></div>`).join('');
  } catch { box.innerHTML = `<div class="shared-bar"><span>This preview link is incomplete or damaged. Ask for a new one.</span>${home}</div>`; }
  document.body.classList.add('shared-preview'); document.body.append(box);
}
window.addEventListener('hashchange', () => { if (sharedPreview || location.hash.startsWith('#preview')) location.reload(); });
$('#themeSelect').onchange = () => updateApp();

// Pitch and video are intentionally parked; their pages have no controls yet.

renderTeams();renderPeople();renderIdeas();renderBuilderBlocks();
const savedApp=JSON.parse(localStorage.getItem('orbit-demo-app')||'null');if(savedApp)showApp({...readApp(),...savedApp});
if(sharedPreview)showSharedPreview();
$('#zoomLabel').textContent=(state.zoom||100)+'%';
