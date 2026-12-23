// Orbit MVP frontend: Supabase-backed collaboration for signed-in participants.
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const SUPABASE_URL = 'https://zpgoltehptsulrecdwfr.supabase.co';
// Publishable key: intended for browser use with RLS enabled. Never put secret keys here.
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_J9CxqTrqYxJuzgOoz263qg_wPrJiHAO';
const EVENT_SLUG = 'global-impact-hackathon';
// Nothing is kept in browser storage except the sign-in. Clear what older versions left behind.
try { ['orbit-demo', 'orbit-demo-app', 'orbit-state', 'orbit-app'].forEach(k => localStorage.removeItem(k)); } catch {}
const state = { ideas:[], teams:[], groups:[], blocks:[], userVotes:{}, activeTeam:null, view:'canvas', zoom:100 };
// Shared preview links showed a prototype without sign-in. Off while the event is sign-in only.
const sharedPreview = false;
// A used or expired email link comes back with the reason in the address. Read it before supabase-js clears it.
const linkError = (() => { for (const part of [location.hash, location.search]) { const p = new URLSearchParams(part.slice(1)); if (p.get('error') || p.get('error_code')) return p.get('error_code') || p.get('error'); } return ''; })();
let sb = null, session = null, profile = null, remote = false, realtimeChannel = null;
// Signed-in only: active participants, every team with its members, and pending requests and invitations.
let roster = [], allTeams = [], requests = [], invites = [], canRequest = false;
// This team's submission, plus every submitted one for organisers. canSubmit is false until submissions.sql has been run.
let submissions = [], canSubmit = false, teamNames = {};
// Signed-in only: the event row, this person's role in it, and everyone's team membership.
let eventInfo = null, eventRole = null, eventStats = null;
try { if (!sharedPreview && window.supabase?.createClient) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY); } catch (e) { console.warn('Supabase client unavailable', e); }
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
let toastTimer;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2700); }
function persist() { $('#ideaCountStat').textContent = state.ideas.length; renderIdeas(); }
function currentTeam() { return state.teams.find(t => t.id === state.activeTeam) || state.teams[0] || null; }
const pageNames = { home:'Overview', people:'People & teams', ideas:'Ideation board', submission:'Submission', builder:'Prototype builder', pitch:'Pitch deck', video:'Video checkpoint', organiser:'Organiser' };
function go(page) { $$('.page').forEach(p => p.classList.remove('active')); $('#page-'+page)?.classList.add('active'); $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.page === page)); $('#crumb').textContent = pageNames[page] || page; $('#sidebar').classList.remove('open'); if (page === 'ideas') renderIdeas(); if (page === 'organiser') loadOrganiser(); if (page === 'people' && remote) queueReload(); }
// The workspace opens only after sign-in, membership and profile checks have all passed. The
// database enforces the same thing: signed-out visitors and non-members can read no event data.
const workspaceOpen = () => $('.app').classList.contains('workspace-open');
function enterWorkspace() { $('.app').classList.add('workspace-open'); $('#landing').hidden = true; }
$('#landingJoin').onclick = $('#landingJoinTop').onclick = () => startAuth('register');
$('#landingSignin').onclick = $('#landingSigninTop').onclick = () => startAuth('signin');
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.page));
$$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
$('#menubtn').onclick = () => $('#sidebar').classList.toggle('open');
$('#authClose').onclick = () => $('#authOverlay').classList.remove('open');

// ---- Registration, sign-in and profile. One dialog, five modes.
// Fill these in before inviting anyone: PDPA and GDPR both require them in the notice.
const PRIVACY = { organiser:'ABC', /* placeholder: see docs/BACKLOG.md */ contact:'', retention:'' };
$$('[data-privacy]').forEach(el => { el.textContent = PRIVACY[el.dataset.privacy] || '[to be added before launch]'; });
$$('.privacy-link').forEach(b => b.onclick = () => $('#privacyDialog').showModal());
// Temporary, for the demo: sign in with a password, so no email is needed. Accounts are made in
// Supabase under Authentication > Users. Set to false to go back to email sign-in.
const PASSWORD_SIGNIN = true;
let byPassword = PASSWORD_SIGNIN;
const AUTH_TEXT = {
  register:['Register for the hackathon', 'We’ll email you to confirm your address. There’s no password to remember.'],
  signin:['Welcome back', 'Enter the email address you registered with and we’ll send you a sign-in email.'],
  profile:['Your participant profile', 'Other participants can see everything here. Only organisers can see your email address.'],
};
// Someone already signed in goes back to whatever is still outstanding, not to the forms.
function startAuth(mode) { if (session?.user) establishSession(session); else showAuth(mode); }
function showAuth(mode, title, copy) {
  const password = byPassword && mode === 'signin';
  if (password && !copy) copy = 'Enter your email address and password.';
  $('#passwordRow').style.display = password ? '' : 'none'; $('#authPassword').required = password; $('#authPassword').value = '';
  $('#authSubmit').textContent = password ? 'Sign in' : 'Email me to sign in';
  $('#authSwitchRow').style.display = PASSWORD_SIGNIN ? '' : 'none'; $('#authSwitch').textContent = byPassword ? 'Email me to sign in instead' : 'Use a password instead';
  $('#registerForm').style.display = mode === 'register' ? 'block' : 'none';
  $('#authForm').style.display = mode === 'signin' ? 'block' : 'none';
  $('#profileForm').style.display = mode === 'profile' ? 'block' : 'none';
  $('#codeForm').style.display = mode === 'code' ? 'block' : 'none';
  $('#authSignout').style.display = session?.user && !workspaceOpen() ? '' : 'none';
  $('#authTitle').textContent = title || AUTH_TEXT[mode][0]; $('#authCopy').textContent = copy || AUTH_TEXT[mode][1];
  $('#authStatus').textContent = ''; $('#authOverlay').classList.add('open');
}
$('#toSignin').onclick = () => showAuth('signin'); $('#authSwitch').onclick = () => { byPassword = !byPassword; showAuth('signin'); }; $('#toRegister').onclick = () => showAuth('register');
const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
// 'Asia/Singapore' reads as 'Singapore time (UTC+8)'. The offset is today's, so it follows summer time.
function zoneLabel(zone, date = new Date()) {
  try {
    const offset = new Intl.DateTimeFormat('en', { timeZone:zone, timeZoneName:'shortOffset' }).formatToParts(date).find(p => p.type === 'timeZoneName').value.replace('GMT', 'UTC');
    return zone.includes('/') && !zone.startsWith('Etc/') ? `${zone.split('/').pop().replace(/_/g, ' ')} time (${offset})` : offset;
  } catch { return zone; }
}
const zones = [...new Set(['UTC', browserZone, ...(Intl.supportedValuesOf?.('timeZone') || [])])].sort();
$('#profileZone').innerHTML = zones.map(z => `<option>${esc(z)}</option>`).join('');
const redirectTo = () => location.href.split('#')[0];
// An email address decides the institution, subdomains included. The database applies the same rule.
let institutions = [], domains = [];
const institutionFor = email => { const host = '.' + String(email || '').trim().toLowerCase().split('@').pop(); return domains.find(d => host.endsWith('.' + d.domain))?.name || ''; };
const domainHint = () => domains.map(d => `${d.name} (@${d.domain})`).join(' or ');
function fillInstitution(input, email, fixed = true) {
  const el = $(input), name = institutionFor(email);
  el.readOnly = fixed && domains.length > 0;
  if (el.readOnly) { el.value = name; el.placeholder = 'Filled in from your email address'; }
}
async function loadInstitutions() {
  if (!sb) return;
  const { data } = await sb.rpc('registration_options');
  institutions = data?.institutions || []; domains = (data?.domains || []).filter(d => d.name && d.domain);
  fillInstitution('#regInstitution', $('#regEmail').value);
  $('#regEmailHint').textContent = domains.length ? `Use your ${domainHint()} address. Student addresses count too.` : '';
}
$('#regEmail').oninput = () => fillInstitution('#regInstitution', $('#regEmail').value);
const institutionsReady = loadInstitutions().catch(console.error);
// Two or three skills per person, shown on their card.
const SKILLS = ['AI', 'Branding', 'Business', 'Cloud', 'Community', 'Cybersecurity', 'Data', 'Figma', 'Finance', 'Hardware', 'Java/Javascript', 'Marketing', 'Mobile', 'Node', 'Pitching', 'Product', 'Project Mgmt', 'Python', 'React', 'Research', 'Storytelling', 'UI/UX', 'Writing'];
// Shows the choice in its list. A skill saved before the list existed stays available to that person.
function setSkill(el, value = '') {
  const choices = value && !SKILLS.includes(value) ? [value, ...SKILLS] : SKILLS;
  el.innerHTML = `<option value="">${el.id.endsWith('3') ? 'Optional' : 'Choose…'}</option>` + choices.map(s => `<option>${esc(s)}</option>`).join('');
  el.value = value;
}
[1, 2, 3].forEach(n => setSkill($('#regSkill' + n)));
const cleanSkills = list => { const seen = new Set(); return (Array.isArray(list) ? list : []).map(x => String(x).trim().slice(0, 30)).filter(x => x && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase())).slice(0, 3); };
const readSkills = form => cleanSkills([1, 2, 3].map(n => $(`#${form}Skill${n}`).value));
let codeEmail = '';
async function sendCode(button, email, options) {
  if (!sb) { $('#authStatus').textContent = 'Sign-in is unavailable right now. Reload the page and try again.'; return false; }
  button.disabled = true; $('#authStatus').textContent = 'Sending your email…';
  const { error } = await sb.auth.signInWithOtp({ email, options:{ emailRedirectTo:redirectTo(), ...options } });
  button.disabled = false; $('#authStatus').textContent = error ? error.message : '';
  return !error;
}
function askForCode(email, copy) {
  codeEmail = email; $('#codeForm').reset(); showAuth('code', 'Check your email', copy); $('#codeInput').focus();
}
$('#codeForm').onsubmit = async e => {
  e.preventDefault(); const token = $('#codeInput').value.replace(/\D/g, ''), button = $('#codeSubmit');
  if (token.length < 6) { $('#authStatus').textContent = 'Enter the full code from the email.'; return; }
  button.disabled = true; $('#authStatus').textContent = 'Checking your code…';
  const { error } = await sb.auth.verifyOtp({ email:codeEmail, token, type:'email' });
  button.disabled = false;
  // On success, onAuthStateChange carries on from here.
  $('#authStatus').textContent = error ? (/expired|invalid/i.test(error.message) ? 'That code is wrong or has expired. Check it, or ask for a new one.' : error.message) : 'Signing you in…';
};
$('#codeAgain').onclick = () => showAuth('signin');
$('#registerForm').onsubmit = async e => {
  e.preventDefault(); fillInstitution('#regInstitution', $('#regEmail').value);
  const display_name = $('#regName').value.trim(), institution = $('#regInstitution').value.trim(), email = $('#regEmail').value.trim();
  if (domains.length && !institutionFor(email)) { $('#authStatus').textContent = `Register with your ${domainHint()} email address.`; return; }
  if (!display_name || !institution) { $('#authStatus').textContent = 'Enter your display name and education institution.'; return; }
  const skills = readSkills('reg');
  if (skills.length < 2) { $('#authStatus').textContent = 'Choose at least two different skills.'; return; }
  // The details travel with the account, so they survive opening the link on another device.
  if (await sendCode($('#regSubmit'), email, { data:{ display_name, institution, skills, privacy_accepted_at:new Date().toISOString() } })) askForCode(email, `We’ve emailed ${email}. Open the link in it, or enter the code here if it shows one. It can take a few minutes, so check your junk folder too.`);
};
async function signInWithPassword() {
  const button = $('#authSubmit'), status = $('#authStatus');
  if (!sb) { status.textContent = 'Sign-in is unavailable right now. Reload the page and try again.'; return; }
  button.disabled = true; status.textContent = 'Signing you in…';
  const { error } = await sb.auth.signInWithPassword({ email:$('#authEmail').value.trim(), password:$('#authPassword').value });
  button.disabled = false; $('#authPassword').value = '';
  // On success, onAuthStateChange carries on from here.
  if (error) status.textContent = /invalid login/i.test(error.message) ? 'That email address or password isn’t right.' : error.message;
}
$('#authForm').onsubmit = async e => {
  e.preventDefault(); if (byPassword) return signInWithPassword();
  const email = $('#authEmail').value.trim(), sent = `If ${email} is registered, a sign-in email is on its way. Open the link in it, or enter the code here if it shows one. Check your junk folder too.`;
  // Signing in never creates an account, and never reveals whether an address has one.
  if (await sendCode($('#authSubmit'), email, { shouldCreateUser:false }) || /signups? not allowed/i.test($('#authStatus').textContent)) askForCode(email, sent);
};
const profileIncomplete = () => !profile || ('institution' in profile && (!profile.institution || !profile.privacy_accepted_at || (eventRole === 'participant' && ((profile.skills || []).length < 2 || (institutionFor(session?.user?.email) && institutionFor(session.user.email) !== profile.institution)))));
function openProfile() {
  const meta = session.user.user_metadata || {}, fromEmail = session.user.email?.split('@')[0];
  // Older accounts were named after their email address; ask for a real choice instead.
  $('#profileName').value = profile ? (profile.display_name === fromEmail && profileIncomplete() ? '' : profile.display_name) : meta.display_name || '';
  $('#profileInstitution').value = profile?.institution || meta.institution || '';
  fillInstitution('#profileInstitution', session.user.email, eventRole !== 'organiser' && !!institutionFor(session.user.email));
  $('#profileZone').value = zones.includes(profile?.timezone) && !(profileIncomplete() && profile.timezone === 'UTC') ? profile.timezone : browserZone;
  const skills = cleanSkills(profile?.skills?.length ? profile.skills : meta.skills);
  [1, 2, 3].forEach(n => { const el = $('#profileSkill' + n); setSkill(el, skills[n - 1]); el.required = n < 3 && eventRole !== 'organiser'; });
  $('#profileConsentRow').style.display = profile?.privacy_accepted_at ? 'none' : ''; $('#profileConsent').required = !profile?.privacy_accepted_at;
  showAuth('profile', profileIncomplete() ? 'Finish your registration' : '');
}
$('#profileForm').onsubmit = async e => {
  e.preventDefault(); const button = $('#profileSave');
  const row = { display_name:$('#profileName').value.trim(), institution:$('#profileInstitution').value.trim(), timezone:$('#profileZone').value, skills:readSkills('profile') };
  if (!row.display_name || !row.institution) { $('#authStatus').textContent = 'Enter your display name and education institution.'; return; }
  if (eventRole !== 'organiser' && row.skills.length < 2) { $('#authStatus').textContent = 'Choose at least two different skills.'; return; }
  if (!profile?.privacy_accepted_at) row.privacy_accepted_at = new Date().toISOString();
  button.disabled = true;
  const { data, error } = await (profile ? sb.from('profiles').update(row).eq('id', session.user.id) : sb.from('profiles').insert({ id:session.user.id, ...row })).select('*').single();
  button.disabled = false;
  if (error) { $('#authStatus').textContent = 'Not saved: ' + error.message; return; }
  profile = data; await enterAsParticipant().catch(e => { console.error(e); $('#authStatus').textContent = 'Saved, but the workspace didn’t load. Reload the page to try again.'; });
};
$('.profile').onclick = () => { if (session?.user && eventRole) openProfile(); };
$('.profile').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('.profile').click(); } };
// Loads the profile, creating it from the registration form if this is the first visit.
async function syncProfile(user) {
  const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (error) throw error;
  profile = data; if (profile) return;
  const { display_name, institution, skills, privacy_accepted_at } = user.user_metadata || {};
  if (!display_name || !institution || !privacy_accepted_at) return;
  const created = await sb.from('profiles').insert({ id:user.id, display_name:String(display_name).slice(0, 60), institution:String(institution).slice(0, 120), privacy_accepted_at, skills:cleanSkills(skills), timezone:browserZone }).select('*').single();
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
  const [teamsRes, membersRes, profilesRes, invitesRes, eventRes, eventMembersRes, requestsRes, submissionsRes] = await Promise.all([
    sb.from('teams').select('*').order('created_at'),
    sb.from('team_members').select('team_id,user_id,role,active,joined_at').eq('active', true),
    sb.from('profiles').select('*'),
    sb.from('team_invites').select('id,team_id,invitee_id,status'),
    sb.from('events').select('*').eq('slug', EVENT_SLUG).maybeSingle(),
    eventRole ? sb.from('event_members').select('user_id,role').eq('status','active') : { data:null },
    sb.from('team_requests').select('id,team_id,user_id,status'),
    sb.from('submissions').select('*'),
  ]);
  for (const r of [teamsRes,membersRes,profilesRes,invitesRes,eventRes,eventMembersRes]) if (r.error) throw r.error;
  // Missing until team-requests.sql has been run; everything else still works.
  canRequest = !requestsRes.error; if (requestsRes.error && !['PGRST205','42P01'].includes(requestsRes.error.code)) throw requestsRes.error;
  membersRes.data.sort((a, b) => String(a.joined_at).localeCompare(String(b.joined_at)) || String(a.user_id).localeCompare(String(b.user_id)));
  canSubmit = !submissionsRes.error; if (submissionsRes.error && !['PGRST205','42P01'].includes(submissionsRes.error.code)) throw submissionsRes.error;
  submissions = submissionsRes.data || []; teamNames = Object.fromEntries(teamsRes.data.map(t => [t.id, t.name]));
  requests = requestsRes.data || []; invites = invitesRes.data || [];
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
  if (!state.teams.some(t=>t.id===state.activeTeam)) state.activeTeam = state.teams[0]?.id || null;
  const roles = eventMembersRes.data && new Map(eventMembersRes.data.map(m => [m.user_id, m.role])), teamOf = new Map(membersRes.data.map(m => [m.user_id, m.team_id]));
  const person = p => ({ id:p.id, name:p.display_name, institution:p.institution || '', timezone:p.timezone || 'UTC', skills:p.skills || [], team_id:teamOf.get(p.id), participant:!roles || roles.get(p.id) === 'participant' });
  roster = profilesRes.data.filter(p => !activeIds || activeIds.has(p.id)).map(person);
  allTeams = teamsRes.data.map(t => ({ ...t, members:membersRes.data.filter(m => m.team_id === t.id).map(m => { const p = profilesRes.data.find(x => x.id === m.user_id); return p ? person(p) : { id:m.user_id, name:'Participant', institution:'', skills:[] }; }) })).filter(t => t.members.length);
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
  $$('#userAvatar, .profile .avatar').forEach(el => { el.style.background = team ? memberColour(userId) : ''; });
  persist(); renderEvent(); setupRealtime(team?.id);
  if (typeof renderSubmission === 'function') renderSubmission(); // submission.js draws itself if it loads after this
}
let realtimeKey = null;
function setupRealtime(teamId) {
  if (!sb || !session?.user) return;
  const key = `orbit-${session.user.id}-${teamId || 'none'}`;
  if (realtimeChannel && realtimeKey === key) return;
  if (realtimeChannel) sb.removeChannel(realtimeChannel);
  realtimeKey = key;
  let channel=sb.channel(key);
  channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'team_invites',filter:`invitee_id=eq.${session.user.id}`},queueReload)
    .on('postgres_changes',{event:'*',schema:'public',table:'team_members',filter:`user_id=eq.${session.user.id}`},queueReload);
  // Subscribing to a table that doesn't exist yet would break the whole channel.
  if (canRequest) channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'team_requests',filter:`user_id=eq.${session.user.id}`},queueReload);
  // Everyone receives only the rows they may read: their own team's, or all submitted ones for organisers.
  if (canSubmit) channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'submissions'},queueReload);
  if(teamId){
    if (canRequest) channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'team_requests',filter:`team_id=eq.${teamId}`},queueReload);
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
// ---- Overview figures.
const eventTime = iso => new Intl.DateTimeFormat(undefined, { weekday:'short', day:'numeric', month:'short', hour:'2-digit', minute:'2-digit', timeZone:profile?.timezone || undefined }).format(new Date(iso));
function timeLeft(iso) { const m = Math.floor((new Date(iso) - Date.now()) / 60000); return m <= 0 ? 'Closed' : m >= 2880 ? `${Math.floor(m / 1440)} days` : `${Math.floor(m / 60)}h ${m % 60}m`; }
function renderEvent() {
  if (!remote || !eventInfo || !eventStats) return;
  const e = eventInfo, team = currentTeam(), text = (id, v) => { $(id).textContent = v; }, past = iso => iso && new Date(iso) < new Date();
  $$('.event-name').forEach(el => { el.textContent = e.name; });
  $$('.team-name').forEach(el => { el.textContent = team?.name || 'No team yet'; });
  text('#eventPillInfo', e.starts_at ? eventTime(e.starts_at) : 'Dates to be announced');
  text('#homeEyebrow', e.status === 'closed' ? 'Event closed' : e.starts_at && !past(e.starts_at) ? 'Starts ' + eventTime(e.starts_at) : 'Event open');
  text('#homeSub', team ? 'Add an idea or explore the board together.' : 'Find your people first: ask to join a team or create one.');
  text('#statPeople', eventStats.participants); text('#statPeopleNote', 'Joined so far');
  text('#statTeams', eventStats.teams); text('#statTeamsNote', eventStats.open + ' with room to join');
  text('#statIdeasNote', state.ideas.filter(i => i.status === 'shortlisted').length + ' shortlisted');
  text('#statTime', e.submission_deadline ? timeLeft(e.submission_deadline) : 'Not set'); text('#statTimeNote', e.submission_deadline ? eventTime(e.submission_deadline) : 'Organisers will announce it');
  text('#journeyZone', 'Times shown in ' + zoneLabel(profile?.timezone || browserZone));
  const phases = [['Meet your people','Browse profiles and form a team',e.team_deadline],['Ideate & choose','Shortlist one idea by team vote',null],['Build the prototype','Bring your chosen idea to life',null],['Submit',submissions.some(s => s.team_id === team?.id && s.status === 'submitted') ? 'Your team has submitted' : 'Hand in your project',e.submission_deadline]];
  $('#phaseList').innerHTML = phases.map(([name, note, due], n) => `<div class="phase ${past(due) ? 'done' : ''}"><span class="phase-icon">${past(due) ? '✓' : n + 1}</span><div><b>${name}</b><small>${note}</small></div><time>${due ? (past(due) ? 'Closed' : 'By ' + esc(eventTime(due))) : ''}</time></div>`).join('');
  $('#homeTeam').innerHTML = team ? `<div class="chips">${team.members.map(m => `<span class="chip">${esc(m)}</span>`).join('')}</div><p style="font-size:13px;color:var(--muted)">${esc(team.description || 'No team brief yet')}</p>` : '<p style="font-size:13px;color:var(--muted)">You are not on a team yet.</p>';
  text('#homePeople', eventStats.participants + ' participants'); text('#teamLimit', `Team limit: ${e.team_capacity || 5} people.`);
  $('#navOrganiser').style.display = eventRole === 'organiser' ? '' : 'none';
}
setInterval(renderEvent, 60000);
const JOIN_BLOCKED = {
  not_invited:['Use your institution’s email address', ''],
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
  const [title, copy] = JOIN_BLOCKED[data];
  showAuth('blocked', title, copy || `This event is open to ${domainHint() || 'partner institution'} email addresses. Sign out, then register again with that address.`); $('#authStatus').textContent = 'Signed in as ' + session.user.email;
  return false;
}
let openedFor = null; // whose sign-in has been handled; the same session is announced again on every tab switch
async function establishSession(s) {
  session=s; openedFor = s?.user?.id || null;
  if (!s?.user || !sb) { remote=false; return; }
  try {
    await institutionsReady;
    if (!await enterEvent()) return;
    await syncProfile(s.user);
    if (profileIncomplete()) { openProfile(); return; }
    await enterAsParticipant();
  } catch(e) { console.error(e); if (workspaceOpen()) toast('Could not refresh the workspace.'); else showAuth('blocked', 'We couldn’t open the workspace', 'You’re signed in, but something went wrong while loading. Reload the page to try again.'); }
}
async function enterAsParticipant() {
  $('.profile b').textContent=profile.display_name; $('.profile small').textContent=`${eventRole==='organiser'?'Organiser':'Participant'} · ${profile.timezone||'UTC'}`; $$('#userAvatar, .profile .avatar').forEach(el => { el.textContent = initials(profile.display_name); });
  await loadRemote(); $('#authOverlay').classList.remove('open'); enterWorkspace();
}
async function signOut() { const { error } = await sb.auth.signOut(); if (error) await sb.auth.signOut({ scope:'local' }); session = null; location.replace(location.pathname); }
$('#authButton').onclick = $('#authSignout').onclick = signOut;
if(sb) sb.auth.getSession().then(async ({data}) => {
  if (!data.session || data.session.user.id !== openedFor) await establishSession(data.session);
  if (linkError && !data.session) {
    history.replaceState(null, '', location.pathname);
    byPassword = false; showAuth('signin', 'That link didn’t sign you in', linkError === 'otp_expired' ? 'It has expired or was already used. Each link works once. Enter your email address and we’ll send a new email.' : 'Enter your email address and we’ll send a new email.');
  }
}).catch(console.error);
if(sb) sb.auth.onAuthStateChange((event,s)=>{session=s;if(s?.user) setTimeout(()=>{ if(s.user.id!==openedFor) establishSession(s); },0);else if(event==='SIGNED_OUT'&&workspaceOpen()) location.replace(location.pathname);});

// ---- People & teams: people without a team on the left, teams on the right.
// One colour per teammate, in the order they joined; enough for the largest team (8).
// Yellow and red are left out because they stand for the two institutions.
const MEMBER_COLOURS = ['#cdf3df', '#e0d6ff', '#cde4ff', '#ffd7ad', '#fbd3f1', '#e0f0ae', '#b9ecf0', '#e3d3c0'], LEFT_TEAM = '#e4e7ed';
function memberColour(userId) {
  const place = (currentTeam()?.memberRows || []).findIndex(m => m.user_id === userId);
  return place < 0 ? LEFT_TEAM : MEMBER_COLOURS[place % MEMBER_COLOURS.length];
}
const PASTELS = ['#f8d9c2','#dce7ff','#f9dfeb','#e8ddff','#d7f1e5','#ffefc7'];
const initials = name => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => [...w][0].toUpperCase()).join('');
const pastel = name => PASTELS[[...name].reduce((n, c) => n + c.codePointAt(0), 0) % PASTELS.length];
const partnerInstitutions = () => [eventInfo?.institution_sg, eventInfo?.institution_eu];
const instClass = name => { const n = name ? partnerInstitutions().indexOf(name) : -1; return n < 0 ? '' : ` inst-${n + 1}`; };
const skillChips = p => `<div class="chips">${p.skills.map(x => `<span class="chip">${esc(x)}</span>`).join('')}</div>`;
const teamBoard = () => ({ me:session?.user?.id, people:roster, teams:allTeams, requests, invites });
const teamFormationOpen = () => eventInfo?.status === 'open' && !(eventInfo.team_deadline && new Date(eventInfo.team_deadline) < new Date());
const matches = (q, ...fields) => !q || fields.some(f => f && f.toLowerCase().includes(q));
function renderTeams() {
  const { me, people, teams, requests, invites } = teamBoard(), open = teamFormationOpen();
  const mine = teams.find(t => t.id === currentTeam()?.id), full = t => t.members.length >= t.capacity;
  const q = $('#teamSearch').value.trim().toLowerCase(), invitedTo = t => !mine && invites.some(i => i.team_id === t.id && i.invitee_id === me && i.status === 'pending');
  const legend = partnerInstitutions().map((n, i) => n ? `<span class="chip inst-${i + 1}">${esc(n)}</span>` : '').join('');
  $('#instLegend').innerHTML = legend;
  const shown = teams.filter(t => matches(q, t.name, t.description, ...t.members.map(m => m.institution))).sort((a, b) => (b === mine) - (a === mine) || invitedTo(b) - invitedTo(a));
  $('#teamCount').textContent = teams.length;
  $('#teamList').innerHTML = shown.map(t => {
    const invite = invites.find(i => i.team_id === t.id && i.invitee_id === me && i.status === 'pending'), asked = requests.find(r => r.team_id === t.id && r.user_id === me && r.status !== 'withdrawn');
    let action = '';
    if (t === mine) {
      action = requests.filter(r => r.team_id === t.id && r.status === 'pending').map(r => { const p = people.find(x => x.id === r.user_id && !x.team_id); return p ? `<div class="teamrow"><div><b>${esc(p.name)}</b> <small>wants to join</small>${skillChips(p)}</div><span class="toolbar"><button class="btn small primary" data-answer="yes" data-id="${r.id}" ${full(t) || !open ? 'disabled' : ''}>Accept</button><button class="btn small" data-answer="no" data-id="${r.id}">Decline</button></span></div>` : ''; }).join('');
    } else if (!mine && eventRole === 'participant') {
      if (invite) action = `<div class="toolbar"><small>You’re invited</small><button class="btn small primary" data-accept="${invite.id}" ${full(t) || !open ? 'disabled' : ''}>Accept</button>${canRequest ? `<button class="btn small" data-decline="${invite.id}">Decline</button>` : ''}</div>`;
      else if (full(t)) action = '<span class="badge">Team full</span>';
      else if (asked?.status === 'pending') action = `<div class="toolbar"><span class="badge">✓ Request sent</span><button class="btn small" data-withdraw-request="${asked.id}">Withdraw</button></div>`;
      else if (asked?.status === 'declined') action = '<span class="badge">Request declined</span>';
      else if (open && canRequest) action = `<button class="btn small" data-ask="${t.id}">＋ Ask to join</button>`;
    }
    return `<div class="card panel team-card${t === mine ? ' mine' : ''}"><div class="panelhead"><h2>${esc(t.name)}${t === mine ? ' <span class="chip">Your team</span>' : ''}</h2><span>${t.members.length}/${t.capacity}</span></div><p>${esc(t.description || 'No project description yet')}</p><div class="chips">${t.members.map(m => `<span class="chip${instClass(m.institution)}" title="${esc(m.institution || '')}">${esc(m.name)}</span>`).join('')}</div>${action ? `<div class="team-action">${action}</div>` : ''}</div>`;
  }).join('') || `<p class="org-empty">${teams.length ? 'No teams match.' : 'No teams yet. Create the first one.'}</p>`;
  const act = (attr, fn, args, done) => $$(`#teamList [${attr}]`).forEach(b => b.onclick = () => teamCall(b, fn, args(b), done(b)));
  act('data-ask', 'request_to_join', b => ({ target_team:b.dataset.ask }), () => 'Request sent. Anyone on the team can accept it.');
  act('data-withdraw-request', 'withdraw_team_request', b => ({ request_uuid:b.dataset.withdrawRequest }), () => 'Request withdrawn');
  act('data-answer', 'answer_team_request', b => ({ request_uuid:b.dataset.id, accept:b.dataset.answer === 'yes' }), b => b.dataset.answer === 'yes' ? 'Added to your team' : 'Request declined');
  act('data-accept', 'accept_team_invite', b => ({ invite_uuid:b.dataset.accept }), () => 'You’ve joined the team');
  act('data-decline', 'decline_team_invite', b => ({ invite_uuid:b.dataset.decline }), () => 'Invitation declined');
}
function renderPeople() {
  const { me, people, teams, requests, invites } = teamBoard(), open = teamFormationOpen();
  const mine = teams.find(t => t.id === currentTeam()?.id), placed = new Set(teams.flatMap(t => t.members.map(m => m.id)));
  const free = people.filter(p => p.participant && !placed.has(p.id)), q = $('#peopleSearch').value.trim().toLowerCase();
  const full = mine && mine.members.length >= mine.capacity, waiting = mine ? requests.filter(r => r.team_id === mine.id && r.status === 'pending' && free.some(p => p.id === r.user_id)).length : 0;
  // Invitations waiting for me, or requests waiting for my team.
  const myInvites = mine ? [] : teams.filter(t => invites.some(i => i.team_id === t.id && i.invitee_id === me && i.status === 'pending')), todo = mine ? waiting : myInvites.length;
  const count = $('#navPeopleCount'); count.hidden = !todo; count.textContent = todo; count.title = mine ? 'Requests to join your team' : 'Team invitations';
  $('#createTeam').style.display = mine || !open ? 'none' : '';
  $('#teamNotice').innerHTML = !open ? 'Team formation has closed. Ask an organiser if you need to change teams.' : mine ? `Your team is <b>${esc(mine.name)}</b> · ${mine.members.length} of ${mine.capacity} places filled${waiting ? ` · <b>${waiting} ${waiting === 1 ? 'person wants' : 'people want'} to join</b>` : ''}.` : myInvites.length ? `<b>${myInvites.map(t => esc(t.name)).join(', ')}</b> invited you to join. Accept or decline under Teams.` : 'You’re not on a team yet. Ask to join one that has room, or create your own.';
  $('#peopleCount').textContent = free.length;
  $('#peopleGrid').innerHTML = free.filter(p => matches(q, p.name, p.institution, ...p.skills)).sort((a, b) => (b.id === me) - (a.id === me)).map(p => {
    const invite = mine && invites.find(i => i.team_id === mine.id && i.invitee_id === p.id && i.status !== 'expired' && i.status !== 'accepted'), asked = mine && requests.some(r => r.team_id === mine.id && r.user_id === p.id && r.status === 'pending');
    const label = p.id === me ? '' : !mine ? '' : asked ? 'Wants to join your team' : invite ? (invite.status === 'declined' ? 'Invitation declined' : '✓ Invited') : full ? 'Your team is full' : '';
    const button = label ? `<span class="badge">${label}</span>` : mine && open && p.id !== me ? `<button class="btn small" data-invite-person="${esc(p.id)}" data-person="${esc(p.name)}">＋ Invite to team</button>` : '';
    return `<div class="card person"><div class="avatar" style="background:${pastel(p.name)}">${esc(initials(p.name))}</div><div><h3>${esc(p.name)}${p.id === me ? ' <span class="chip">You</span>' : ''}</h3><p>${esc([p.institution, p.timezone].filter(Boolean).join(' · '))}</p>${skillChips(p)}${button ? `<div class="person-action">${button}</div>` : ''}</div></div>`;
  }).join('') || `<p class="org-empty">${free.length ? 'No one matches.' : 'Everyone is on a team.'}</p>`;
  $$('[data-invite-person]').forEach(b => b.onclick = async () => {
    const name = b.dataset.person, target = b.dataset.invitePerson, done = 'Invitation sent to ' + name;
    if (canRequest) return teamCall(b, 'invite_to_team', { target }, done);
    b.disabled = true; const { error } = await sb.from('team_invites').insert({ team_id:mine.id, inviter_id:me, invitee_id:target });
    toast(error ? error.message : done); await loadRemote();
  });
}
async function teamCall(button, fn, args, done) {
  button.disabled = true;
  const { error } = await sb.rpc(fn, args);
  toast(error ? error.message : done);
  await loadRemote();
}
$('#peopleSearch').oninput = renderPeople;
$('#teamSearch').oninput = renderTeams;
$('#createTeam').onclick=async()=>{const name=prompt('Give your team a name:');if(!name?.trim())return;const description=(prompt('Describe your project in one line, e.g. Making local food sharing easier:')||'').trim().slice(0,500);const {error}=await sb.rpc('create_team',{team_name:name.trim(),team_description:description,team_capacity:eventInfo?.team_capacity||5});if(error){toast(error.message);return;}await loadRemote();toast('Team created. Invite people from the list on the left.');};

// Card text typed but not yet saved, by idea id. Reloads keep it instead of the server copy.
const ideaEdits = {};
let ideasStale = false;
const editingIdea = () => !!document.activeElement?.closest?.('.idea [contenteditable]');
async function saveIdeaField(id, field) {
  const it = state.ideas.find(i => i.id == id), text = ideaEdits[id]?.[field];
  if (!it || text === undefined) return;
  const { error } = await sb.from('ideas').update(field === 'title' ? { title:text } : { solution:text }).eq('id', id);
  if (error) { toast('Idea not saved: ' + error.message); return; }
  if (ideaEdits[id]?.[field] === text) { delete ideaEdits[id][field]; if (!Object.keys(ideaEdits[id]).length) delete ideaEdits[id]; }
  queueReload();
}
function renderIdeas() {
  if(!$('#canvas'))return;
  // Redrawing would throw away the cursor and text of a card being edited; wait until it loses focus.
  if (editingIdea()) { ideasStale = true; return; }
  ideasStale = false;
  const checked = new Set($$('.idea-select:checked').map(x => x.dataset.idea));
  // A group sits where its first idea is, with its other ideas gathered beside it.
  const clusters = clusterIdeas(state.ideas), groupCount = clusters.filter(c => c.key).length, count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  state.ideas = clusters.flatMap(c => c.ideas);
  $('#boardCount').textContent = [count(state.ideas.length, 'idea'), count(groupCount, 'group'), 'shared team board'].join(' · ');
  // Cards change size and the number per row follows, so the board always fits its width.
  const zoom = (state.zoom || 100) / 100, canvas = $('#canvas');
  canvas.style.zoom = zoom; canvas.style.setProperty('--cols', Math.round(3 / zoom)); canvas.style.setProperty('--cols-phone', Math.round(2 / zoom));
  $('#zoomLabel').textContent = Math.round(zoom * 100) + '%'; $('#zoomIn').disabled = zoom >= 1.5; $('#zoomOut').disabled = zoom <= .5;
  $('#canvas').classList.toggle('list-mode',state.view==='list'); $('#canvas').style.display=state.view==='list'?'block':'grid';
  const ideaCard=(i,n)=>`<article class="idea" draggable="true" data-id="${i.id}" style="background:${memberColour(i.author_id)};--rot:${n%2?'.5deg':'-0.5deg'}"><span class="idea-index"><label class="idea-select-label" title="Tick to group ideas or make them more feasible"><input type="checkbox" class="idea-select" data-idea="${i.id}"> #${n+1}</label></span><h3 ${canEditIdea(i)?'contenteditable="true"':''} data-field="title">${esc(i.title)}</h3><p ${canEditIdea(i)?'contenteditable="true"':''} data-field="body">${esc(i.body)}</p><div class="author"><span>${esc(i.author||'Team member')}</span>${i.ai?'<span class="ai-label">GenAI idea</span>':''}</div><div class="toolbar" style="margin-top:10px"><button class="btn small vote-btn" data-vote="${i.id}" aria-pressed="${!!state.userVotes[i.id]}" title="${state.userVotes[i.id]?'Click to remove your vote':'Vote for this idea'}">${state.userVotes[i.id]?'✓ Voted':'♡ Vote'} · ${i.votes||0}</button><button class="btn small shortlist-btn" data-shortlist="${i.id}">${i.status==='selected'?'✓ Selected':i.status==='shortlisted'?'★ Shortlisted':'☆ Shortlist'}</button>${canEditIdea(i)?`<button class="btn small" data-edit-idea="${i.id}">Edit</button>`:''}${canDeleteIdea(i)?`<button class="btn small" data-delete-idea="${i.id}">Delete</button>`:''}</div></article>`;
  let place = 0;
  $('#canvas').innerHTML=clusters.map(c=>{const cards=c.ideas.map(i=>ideaCard(i,place++)).join('');return c.key?`<section class="idea-group" aria-label="Group: ${esc(c.name)}"><div class="idea-group-name">${esc(c.name)} <span>· ${count(c.ideas.length,'idea')}</span></div><div class="idea-group-cards">${cards}</div></section>`:cards;}).join('')||'<div class="empty">No ideas yet. Add your first idea or invite your teammates.</div>';
  $$('.idea-select').forEach(x => { x.checked = checked.has(x.dataset.idea); });
  updateAiButtons();
  $$('.idea [contenteditable]').forEach(el => {
    const id = el.closest('.idea').dataset.id, field = el.dataset.field;
    el.oninput = () => { const it = state.ideas.find(i => i.id == id); if (!it) return; it[field] = el.textContent; (ideaEdits[id] ||= {})[field] = el.textContent; };
    // The short delay lets a click on a card button land before the card is redrawn.
    el.onblur = () => { saveIdeaField(id, field); setTimeout(() => { if (ideasStale) renderIdeas(); }, 300); };
  });
  $$('.vote-btn').forEach(b => b.onclick = async () => {
    const it = state.ideas.find(i => i.id == b.dataset.vote); if (!it) return;
    const voted = !!state.userVotes[it.id]; b.disabled = true;
    const votes = sb.from('idea_votes'), me = session.user.id;
    const { error } = await (voted ? votes.delete().eq('idea_id', it.id).eq('user_id', me) : votes.insert({ idea_id:it.id, user_id:me }));
    if (error && error.code !== '23505') { toast(error.message); b.disabled = false; return; } // 23505: already voted in another tab
    await loadRemote();
    toast(voted ? 'Your vote was removed' : 'Your vote was added');
  });
  $$('[data-edit-idea]').forEach(b => b.onclick = () => openIdea(state.ideas.find(i => i.id == b.dataset.editIdea)));
  $$('[data-delete-idea]').forEach(b => b.onclick = () => deleteIdea(state.ideas.find(i => i.id == b.dataset.deleteIdea), b));
  $$('.shortlist-btn').forEach(b=>b.onclick=async()=>{const it=state.ideas.find(i=>i.id==b.dataset.shortlist);if(!it)return;it.status=it.status==='shortlisted'?'draft':'shortlisted';const {error}=await sb.from('ideas').update({status:it.status}).eq('id',it.id);if(error){toast(error.message);queueReload();return;}persist();});
  $$('.idea').forEach(card=>{card.ondragstart=e=>e.dataTransfer.setData('text/plain',card.dataset.id);card.ondragover=e=>e.preventDefault();card.ondrop=async e=>{e.preventDefault();if(editingIdea())document.activeElement.blur();const a=state.ideas.findIndex(i=>i.id==e.dataTransfer.getData('text/plain')),b=state.ideas.findIndex(i=>i.id==card.dataset.id);if(a<0||b<0)return;const [item]=state.ideas.splice(a,1);state.ideas.splice(b,0,item);state.ideas.forEach((i,n)=>{i.position_x=(n%3)*240;i.position_y=Math.floor(n/3)*190;});const moved=state.ideas.map(i=>({id:i.id,position_x:i.position_x,position_y:i.position_y}));persist();const saved=await Promise.all(moved.map(({id,...at})=>sb.from('ideas').update(at).eq('id',id)));const failed=saved.find(r=>r.error);if(failed){toast('The new order wasn’t saved: '+failed.error.message);loadRemote().catch(console.error);}}});
  $('#voteList').innerHTML=state.ideas.map(i=>`<div class="vote-row"><span><b>${esc(i.title)}</b>${i.ai?' · AI draft':''}${i.status==='shortlisted'?' · ★ shortlist':''}</span><span>${i.votes||0} votes</span></div>`).join('');
  const pool=state.ideas.filter(i=>i.status==='shortlisted').length?state.ideas.filter(i=>i.status==='shortlisted'):state.ideas;const top=[...pool].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];$('#shortlistSummary').innerHTML=top?`<div class="vote-row" style="margin-top:6px"><span>Leading idea</span><b>${esc(top.title)}</b></div>`:'';
}
// Splits the board into groups and single ideas, in the order they first appear.
function clusterIdeas(ideas) {
  const clusters = [], byKey = {};
  for (const i of ideas) {
    const key = i.group ? String(i.group_id || i.group) : '';
    if (key && byKey[key]) { byKey[key].ideas.push(i); continue; }
    const cluster = { key, name:i.group, ideas:[i] };
    if (key) byKey[key] = cluster;
    clusters.push(cluster);
  }
  return clusters;
}
// Board order follows saved positions, so a new idea goes on a row below everything else.
const rowBelow = (others = state.ideas) => Math.max(0, ...others.map(i => i.position_y || 0)) + 190;
const showLastIdea = () => $$('#canvas .idea').at(-1)?.scrollIntoView({ behavior:'smooth', block:'nearest' });
// Only its creator can edit an idea's text or delete it, and it can't be deleted once locked.
// Teammates can still vote, shortlist, group and move it. The database enforces the same rules.
function canEditIdea(i) { return i.author_id === session?.user?.id; }
function canDeleteIdea(i) { return i.status !== 'selected' && canEditIdea(i); }
const IDEA_FIELDS = { title:'#ideaTitleInput', problem:'#ideaProblemInput', audience:'#ideaAudienceInput', solution:'#ideaSolutionInput' };
let ideaOpen = null; // the idea being edited and its text when the dialog opened; null when adding
function openIdea(idea) {
  $('#ideaForm').reset(); ideaOpen = null;
  if (idea) {
    const edits = ideaEdits[idea.id] || {};
    const text = { title:idea.title, problem:idea.problem || '', audience:idea.audience || '', solution:edits.body ?? idea.solution ?? '' };
    ideaOpen = { id:idea.id, text };
    for (const [k, id] of Object.entries(IDEA_FIELDS)) $(id).value = text[k];
  }
  $('#ideaFormTitle').textContent = idea ? 'Edit idea' : 'Add an idea'; $('#saveIdea').textContent = idea ? 'Save changes' : 'Add idea';
  $('#ideaDialog').showModal();
}
async function deleteIdea(idea, button) {
  if (!idea || !confirm(`Delete “${idea.title}”? Its votes go too. This can’t be undone.`)) return;
  button.disabled = true;
  // A refused delete comes back as "no rows", not as an error.
  const { data, error } = await sb.from('ideas').delete().eq('id', idea.id).select('id');
  if (error || !data?.length) { toast(error ? error.message : 'This idea can’t be deleted. It may have been locked or already removed.'); await loadRemote(); return; }
  delete ideaEdits[idea.id]; await loadRemote();
  toast('Idea deleted');
}
$('#addIdea').onclick = () => openIdea();
$('#ideaCancel').onclick = () => $('#ideaDialog').close();
$('#ideaForm').onsubmit = async e => {
  e.preventDefault();
  const row = Object.fromEntries(Object.entries(IDEA_FIELDS).map(([k, id]) => [k, $(id).value.trim()])), team = currentTeam(), editing = ideaOpen;
  if (!row.title) return;
  $('#saveIdea').disabled = true;
  try {
    if (editing) {
      // Send only what changed, so a teammate's edit to another field survives.
      const changed = Object.fromEntries(Object.entries(row).filter(([k, v]) => v !== editing.text[k].trim()));
      if (Object.keys(changed).length) {
        const { data, error } = await sb.from('ideas').update(changed).eq('id', editing.id).select('id');
        if (error || !data?.length) { toast(error ? 'Idea not saved: ' + error.message : 'This idea is no longer on the board.'); return; }
      }
      const edits = ideaEdits[editing.id];
      if (edits) { if ('title' in changed) delete edits.title; if ('solution' in changed) delete edits.body; if (!Object.keys(edits).length) delete ideaEdits[editing.id]; }
      await loadRemote();
    } else if (team) {
      const { error } = await sb.from('ideas').insert({ team_id:team.id, author_id:session.user.id, ...row, status:'draft', position_x:0, position_y:rowBelow() });
      if (error) { toast(error.message); return; }
      await loadRemote();
    } else { toast('Join or create a team first'); return; }
    $('#ideaDialog').close(); toast(editing ? 'Idea updated' : 'Idea added to the board'); if (!editing) showLastIdea();
  } finally { $('#saveIdea').disabled = false; }
};
$('#newGroup').onclick=async()=>{const selected=$$('.idea-select:checked').map(x=>x.dataset.idea);if(selected.length<2){toast('Select at least two cards using their checkboxes');return;}const name=(prompt('Name this group:')||'').trim().slice(0,80);if(!name){toast('Not grouped: a group needs a name');return;}const team=currentTeam();if(!team)return;const {data,error}=await sb.from('idea_groups').insert({team_id:team.id,name,created_by:session.user.id}).select('id').single();if(error){toast(error.message);return;}const groupId=data.id;for(const id of selected){const {error:upErr}=await sb.from('ideas').update({group_id:groupId}).eq('id',id);if(upErr){toast(upErr.message);queueReload();return;}}selected.forEach(id=>{const it=state.ideas.find(x=>x.id===id);if(it){it.group=name;it.group_id=groupId;}});$$('.idea-select').forEach(x=>{x.checked=false;});persist();toast('Grouped '+selected.length+' ideas as '+name);};$('#zoomIn').onclick=()=>{state.zoom=Math.min(150,(state.zoom||100)+10);persist();}; $('#zoomOut').onclick=()=>{state.zoom=Math.max(50,(state.zoom||100)-10);persist();};
$('#viewToggle').onclick=()=>{state.view=state.view==='canvas'?'list':'canvas';$('#viewToggle').textContent=state.view==='canvas'?'☷ List view':'▦ Canvas view';renderIdeas();};
$('#selectIdea').onclick=async()=>{const pool=state.ideas.filter(i=>i.status==='shortlisted');const candidates=pool.length?pool:state.ideas;if(!candidates.length){toast('Add an idea first');return;}const top=[...candidates].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];if(!confirm(`Lock “${top.title}” as your team’s idea?`))return;state.selected=top.id;const {error}=await sb.from('ideas').update({status:'selected'}).eq('id',top.id);if(error){toast(error.message);return;}updateApp();persist();toast('Selected for build: '+top.title);};

let aiBusy = false, lastImproved = null;
const tickedIdeas = () => $$('.idea-select:checked').map(x => x.dataset.idea);
function updateAiButtons() {
  $('#autoIdeate').disabled = aiBusy;
  $('#refineIdeas').disabled = aiBusy || !tickedIdeas().length;
  $('#undoRefine').hidden = !lastImproved || lastImproved.team !== currentTeam()?.id; $('#undoRefine').disabled = aiBusy;
}
// Every request goes to OpenAI through the Edge Function, which holds the key.
async function askAi(button, busyText, body, done, failed) {
  const label = button.textContent, team = currentTeam();
  aiBusy = true; button.textContent = busyText; updateAiButtons();
  try {
    const { data, error } = await sb.functions.invoke('auto-ideate', { body:{ team_id:team.id, team_context:team.description || '', ...body } });
    if (error) { const reply = await error.context?.json?.().catch(() => null); throw new Error(body.idea_ids && reply?.error === 'team_id and challenge are required' ? 'the AI function in Supabase needs updating first' : reply?.error || error.message); }
    await done(data, team);
  } catch (e) { console.error(e); toast(failed + ': ' + e.message); }
  finally { aiBusy = false; button.textContent = label; updateAiButtons(); }
}
$('#autoIdeate').onclick = () => {
  const challenge = $('#prompt').value.trim();
  if (!challenge) { toast('Describe your challenge first, e.g. Gaming ideas for students'); $('#prompt').focus(); return; }
  if (!currentTeam()) { toast('Join or create a team first'); return; }
  askAi($('#autoIdeate'), '✧ Generating…', { challenge, count:Number($('#ideaNumber').value) || 5 }, async data => {
    // The function numbers each batch from the top of the board; move this one below what was there.
    const added = new Set(data.ideas.map(i => i.id)), top = rowBelow(state.ideas.filter(i => !added.has(i.id)));
    await Promise.all(data.ideas.map((i, k) => sb.from('ideas').update({ position_x:(k % 3) * 240, position_y:top + Math.floor(k / 3) * 190 }).eq('id', i.id)));
    await loadRemote(); showLastIdea();
  }, 'No AI ideas added');
};
// Rewrites the ticked ideas in place. Only their creator may change them, so teammates' ideas are left alone.
$('#refineIdeas').onclick = async () => {
  const ticked = tickedIdeas(), own = ticked.filter(id => { const i = state.ideas.find(x => x.id === id); return i && canEditIdea(i); }), skipped = ticked.length - own.length;
  if (!own.length) { toast('You can only improve ideas you created'); return; }
  if (own.length > 8) { toast('Tick up to 8 of your ideas at a time'); return; }
  for (const id of own) for (const field of Object.keys(ideaEdits[id] || {})) await saveIdeaField(id, field);
  askAi($('#refineIdeas'), '↻ Improving…', { idea_ids:own }, async (data, team) => {
    lastImproved = { team:team.id, ideas:data.improved };
    await loadRemote();
    const n = data.improved.length;
    toast(`${n} idea${n === 1 ? '' : 's'} improved` + (skipped ? `. ${skipped} by teammates left unchanged` : ''));
  }, 'Ideas not improved');
};
$('#undoRefine').onclick = async () => {
  const { ideas } = lastImproved; aiBusy = true; updateAiButtons();
  try {
    await loadRemote();
    // Leave alone anything edited since, so newer wording is never lost.
    const same = ({ id, after }) => { const i = state.ideas.find(x => x.id === id); return i && !ideaEdits[id] && Object.keys(after).every(k => i[k] === after[k]); };
    const back = ideas.filter(same), results = await Promise.all(back.map(({ id, before }) => sb.from('ideas').update(before).eq('id', id)));
    const failed = results.find(r => r.error); await loadRemote();
    if (failed) { toast('Not undone: ' + failed.error.message); return; }
    lastImproved = null;
    toast(back.length === ideas.length ? 'Previous wording restored' : `Restored ${back.length} of ${ideas.length}. The rest have changed since.`);
  } catch (e) { console.error(e); toast('Not undone. Try again.'); }
  finally { aiBusy = false; updateAiButtons(); }
};
$('#canvas').addEventListener('change', e => { if (e.target.matches('.idea-select')) updateAiButtons(); });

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
  if (!saveRemote) return;
  if (remote && appTeamId) { appDirty = true; setSaveStatus('Saving…'); clearTimeout(appSaveTimer); appSaveTimer = setTimeout(saveApp, 500); }
}
window.addEventListener('beforeunload', e => { if (appDirty || appSaving || Object.keys(ideaEdits).length) e.preventDefault(); });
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
$('#themeSelect').onchange = () => updateApp();

// Pitch and video are intentionally parked; their pages have no controls yet.

renderTeams();renderPeople();renderIdeas();renderBuilderBlocks();
if(sharedPreview)showSharedPreview();
$('#zoomLabel').textContent=(state.zoom||100)+'%';
