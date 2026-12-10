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
let state;
try { state = JSON.parse(localStorage.getItem('orbit-state')) || {}; } catch { state = {}; }
state.ideas ||= seedIdeas; state.teams ||= [{ id: 'northstar', name: 'Northstar', description: 'Making local food sharing easier', capacity: 5, members: ['Alex Lee', 'Maya Chen', 'Sam Rivera', 'Jordan Tan'], invites: [] }];
state.activeTeam ||= state.teams[0]?.id; state.userVotes ||= {}; state.groups ||= []; state.blocks ||= [];
let sb = null, session = null, profile = null, remote = false, realtimeChannel = null, people = [], needsProfileSetup = false;
try { if (window.supabase?.createClient) sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY); } catch (e) { console.warn('Supabase client unavailable', e); }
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
function persist() { localStorage.setItem('orbit-state', JSON.stringify(state)); $('#ideaCountStat').textContent = state.ideas.length; renderIdeas(); }
function currentTeam() { return state.teams.find(t => t.id === state.activeTeam) || state.teams[0] || null; }
const pageNames = { home:'Overview', people:'People & teams', ideas:'Ideation board', builder:'Prototype builder', pitch:'Pitch deck', video:'Video checkpoint' };
function go(page) { $$('.page').forEach(p => p.classList.remove('active')); $('#page-'+page)?.classList.add('active'); $$('#nav button').forEach(b => b.classList.toggle('active', b.dataset.page === page)); $('#crumb').textContent = pageNames[page] || page; $('#sidebar').classList.remove('open'); if (page === 'ideas') renderIdeas(); }
function enterWorkspace() { $('.app').classList.add('workspace-open'); $('#landing').hidden = true; try { sessionStorage.setItem('orbit-workspace-entered','1'); } catch {} }
function joinWorkspace() { enterWorkspace(); $('#authOverlay').classList.add('open'); }
$('#landingExplore').onclick = enterWorkspace;
$('#landingExploreTop').onclick = enterWorkspace;
$('#landingJoin').onclick = joinWorkspace;
$('#landingJoinTop').onclick = joinWorkspace;
try { if (sessionStorage.getItem('orbit-workspace-entered') === '1') enterWorkspace(); } catch {}
$$('#nav button').forEach(b => b.onclick = () => go(b.dataset.page));
$$('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));
$('#menubtn').onclick = () => $('#sidebar').classList.toggle('open');
$('#authButton').onclick = () => $('#authOverlay').classList.add('open');
$('#authClose').onclick = () => $('#authOverlay').classList.remove('open');
$('#demoButton').onclick = () => $('#authOverlay').classList.remove('open');
$('#inviteBtn').onclick = () => { go('people'); toast(currentTeam() ? 'Choose a participant to invite to '+currentTeam().name : 'Create a team first, then invite collaborators'); };

async function syncProfile(user) {
  const { data, error } = await sb.from('profiles').select('*').eq('id', user.id).maybeSingle();
  if (error) throw error;
  if (data) { profile = data; return; }
  const name = user.user_metadata?.full_name || user.email?.split('@')[0] || 'Participant';
  const created = await sb.from('profiles').insert({ id:user.id, display_name:name, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }).select('*').single();
  if (created.error) throw created.error;
  profile = created.data; needsProfileSetup = true; $('#demoButton').style.display='none';
  $('#profileName').value = profile.display_name; $('#profileZone').value = profile.timezone;
  $('#profileForm').style.display = 'block'; $('#authForm').style.display = 'none'; $('#authTitle').textContent = 'Set up your participant profile';
  $('#authCopy').textContent = 'Add the basics so teammates can find you by skills and time zone.';
  $('#authOverlay').classList.add('open');
}
async function loadRemote() {
  if (!sb || !session?.user) return;
  remote = true;
  const userId = session.user.id;
  const [teamsRes, membersRes, profilesRes, invitesRes] = await Promise.all([
    sb.from('teams').select('*').order('created_at'),
    sb.from('team_members').select('team_id,user_id,role,active').eq('active', true),
    sb.from('profiles').select('id,display_name,timezone,skills,interests,bio'),
    sb.from('team_invites').select('id,team_id,inviter_id,status,teams(name,description,capacity)').eq('invitee_id', userId).eq('status','pending'),
  ]);
  for (const r of [teamsRes,membersRes,profilesRes,invitesRes]) if (r.error) throw r.error;
  const myMembers = membersRes.data.filter(m => m.user_id === userId);
  const ownIds = myMembers.map(m => m.team_id);
  state.teams = teamsRes.data.filter(t => ownIds.includes(t.id)).map(t => ({
    ...t, members: membersRes.data.filter(m=>m.team_id===t.id).map(m=>profilesRes.data.find(p=>p.id===m.user_id)?.display_name || 'Participant'),
    memberRows:membersRes.data.filter(m=>m.team_id===t.id), invites:[],
  }));
  state.inbox = invitesRes.data || [];
  if (!state.teams.some(t=>t.id===state.activeTeam)) state.activeTeam = state.teams[0]?.id || null;
  people = profilesRes.data.filter(p=>p.id!==userId).map(p=>[p.display_name,'Participant',`${p.timezone||'UTC'}`,p.skills||[],'•','#e9edfa',p.id]);
  renderTeams(); renderPeople();
  const team = currentTeam();
  if (team) {
    const [ideasRes,votesRes,groupsRes,appRes] = await Promise.all([
      sb.from('ideas').select('*').eq('team_id',team.id).order('created_at'),
      sb.from('idea_votes').select('idea_id,user_id'),
      sb.from('idea_groups').select('*').eq('team_id',team.id),
      sb.from('app_projects').select('*').eq('team_id',team.id).maybeSingle(),
    ]);
    for (const r of [ideasRes,votesRes,groupsRes,appRes]) if (r.error) throw r.error;
    const teamIdeas = ideasRes.data || [];
    state.ideas = teamIdeas.map(i=>({ ...i, body:i.solution||i.problem, author:people.find(p=>p[6]===i.author_id)?.[0] || profile.display_name, votes:(votesRes.data||[]).filter(v=>v.idea_id===i.id).length, ai:!!i.generation_id, group:groupsRes.data.find(g=>g.id===i.group_id)?.name||'', group_id:i.group_id }));
    state.userVotes = Object.fromEntries((votesRes.data||[]).filter(v=>v.user_id===userId).map(v=>[v.idea_id,true]));
    state.groups = groupsRes.data || [];
    if (appRes.data) {
      const def=appRes.data.app_definition||{}; state.blocks=def.blocks||[];
      $('#editName').value=appRes.data.name||'Team prototype'; $('#editTitle').value=def.title||'Good food should find its way to everyone.'; $('#editCopy').value=def.copy||'A neighbourhood-powered network connecting surplus food with the people who need it.';
      updateApp(false);
    }
  } else { state.ideas=[]; state.userVotes={}; }
  persist(); renderBuilderBlocks(); setupRealtime(team?.id);
}
function setupRealtime(teamId) {
  if (!sb || !session?.user) return;
  if (realtimeChannel) sb.removeChannel(realtimeChannel);
  let channel=sb.channel('orbit-user-'+session.user.id);
  channel=channel.on('postgres_changes',{event:'*',schema:'public',table:'team_invites',filter:`invitee_id=eq.${session.user.id}`},()=>loadRemote().catch(e=>console.error(e)));
  if(teamId){
    channel=channel
      .on('postgres_changes',{event:'*',schema:'public',table:'team_members',filter:`team_id=eq.${teamId}`},()=>loadRemote().catch(e=>console.error(e)))
      .on('postgres_changes',{event:'*',schema:'public',table:'team_invites',filter:`team_id=eq.${teamId}`},()=>loadRemote().catch(e=>console.error(e)))
      .on('postgres_changes',{event:'*',schema:'public',table:'ideas',filter:`team_id=eq.${teamId}`},()=>loadRemote().catch(e=>console.error(e)))
      .on('postgres_changes',{event:'*',schema:'public',table:'idea_groups',filter:`team_id=eq.${teamId}`},()=>loadRemote().catch(e=>console.error(e)))
      .on('postgres_changes',{event:'*',schema:'public',table:'idea_votes'},()=>loadRemote().catch(e=>console.error(e)))
      .on('postgres_changes',{event:'*',schema:'public',table:'app_projects',filter:`team_id=eq.${teamId}`},()=>loadRemote().catch(e=>console.error(e)));
  }
  realtimeChannel=channel.subscribe();
}
async function establishSession(s) {
  session=s;
  if (s?.user) enterWorkspace();
  if (!s?.user || !sb) { remote=false; $('#authButton').textContent='Sign in to sync'; $('.topright .badge').textContent='◉ Preview · saved in this browser'; return; }
  try {
    await syncProfile(s.user); $('#authButton').textContent='Sign out'; $('.topright .badge').textContent='● Supabase synced';
    $('.profile b').textContent=profile.display_name; $('.profile small').textContent=`Participant · ${profile.timezone||'UTC'}`; $('#userAvatar').textContent=profile.display_name.split(/\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase();
    if(needsProfileSetup){$('#profileName').value=profile.display_name;$('#authForm').style.display='none';$('#profileForm').style.display='block';$('#authTitle').textContent='Set up your participant profile';$('#authCopy').textContent='Add your timezone and skills so teammates can find you.';$('#authOverlay').classList.add('open');}else $('#authOverlay').classList.remove('open');
    await loadRemote(); toast('Connected: your workspace will sync across devices');
  } catch(e) { console.error(e); toast('Could not load workspace. Check Supabase setup.'); }
}
$('#authButton').onclick = async () => { if(session?.user){ await sb.auth.signOut(); session=null; location.reload(); } else $('#authOverlay').classList.add('open'); };
$('#authForm').onsubmit = async e => { e.preventDefault(); if(!sb){$('#authStatus').textContent='Supabase client failed to load.';return;} $('#authStatus').textContent='Sending secure sign-in link…'; const {error}=await sb.auth.signInWithOtp({email:$('#authEmail').value.trim(),options:{emailRedirectTo:location.href.split('#')[0]}}); $('#authStatus').textContent=error?error.message:'Check your inbox for a one-time sign-in link.'; };
$('#profileForm').onsubmit = async e => {e.preventDefault();const {error}=await sb.from('profiles').update({display_name:$('#profileName').value.trim(),timezone:$('#profileZone').value,skills:$('#profileSkills').value.split(',').map(x=>x.trim()).filter(Boolean)}).eq('id',session.user.id);if(error){toast(error.message);return;}profile.display_name=$('#profileName').value.trim();profile.timezone=$('#profileZone').value;profile.skills=$('#profileSkills').value.split(',').map(x=>x.trim()).filter(Boolean);needsProfileSetup=false;$('#authOverlay').classList.remove('open');await loadRemote();};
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
$('#createTeam').onclick=async()=>{const name=prompt('Give your team a name:');if(!name?.trim())return;const description=prompt('What do you want to build together?')||'';if(remote){const {error}=await sb.rpc('create_team',{team_name:name.trim(),team_description:description,team_capacity:5});if(error){toast(error.message);return;}await loadRemote();toast('Team created. Invite collaborators to join.');}else{const t={id:'team-'+Date.now(),name:name.trim(),description,capacity:5,members:['Alex Lee'],invites:[]};state.teams.push(t);state.activeTeam=t.id;persist();renderTeams();renderPeople();toast('Team created. Sign in to sync invitations across devices.');}};

function renderIdeas() {
  if(!$('#canvas'))return;
  $('#boardCount').textContent=`${state.ideas.length} ideas · ${(state.groups||[]).length} groups · ${remote?'shared team board':'local demo'}`;
  $('#canvas').style.transform=`scale(${state.zoom||100}/100)`; $('#canvas').style.transformOrigin='top left'; $('#zoomLabel').textContent=(state.zoom||100)+'%';
  $('#canvas').classList.toggle('list-mode',state.view==='list'); $('#canvas').style.display=state.view==='list'?'block':'grid';
  $('#canvas').innerHTML=state.ideas.map((i,n)=>`<article class="idea ${i.color||colors[n%4]}" draggable="true" data-id="${i.id}" style="--rot:${n%2?'.5deg':'-0.5deg'}"><span class="idea-index"><label class="idea-select-label"><input type="checkbox" class="idea-select" data-idea="${i.id}"> #${n+1}</label></span><h3 contenteditable="true" data-field="title">${esc(i.title)}</h3><p contenteditable="true" data-field="body">${esc(i.body)}</p><div class="author"><span>${esc(i.author||'Team member')}</span>${i.demo?'<span class="ai-label">Sample idea</span>':i.ai?'<span class="ai-label">✧ AI draft</span>':''}</div><div class="toolbar" style="margin-top:10px"><button class="btn small vote-btn" data-vote="${i.id}" ${state.userVotes[i.id]?'disabled':''}>${state.userVotes[i.id]?'✓ Voted':'♡ Vote'} · ${i.votes||0}</button><button class="btn small shortlist-btn" data-shortlist="${i.id}">${i.status==='selected'?'✓ Selected':i.status==='shortlisted'?'★ Shortlisted':'☆ Shortlist'}</button></div>${i.group?`<span class="chip" style="margin-top:7px">${esc(i.group)}</span>`:''}</article>`).join('')||'<div class="empty">No ideas yet. Add your first idea or invite your teammates.</div>';
  $$('.idea [contenteditable]').forEach(el=>el.onblur=async()=>{const it=state.ideas.find(i=>i.id==el.closest('.idea').dataset.id);if(!it)return;it[el.dataset.field]=el.textContent;if(remote&&!String(it.id).startsWith('demo-')){const patch=el.dataset.field==='title'?{title:it.title}:{solution:it.body};const {error}=await sb.from('ideas').update(patch).eq('id',it.id);if(error)toast(error.message);}else persist();});
  $$('.vote-btn:not(:disabled)').forEach(b=>b.onclick=async()=>{const it=state.ideas.find(i=>i.id==b.dataset.vote);if(!it||state.userVotes[it.id])return;if(remote&&!String(it.id).startsWith('demo-')){const {error}=await sb.from('idea_votes').insert({idea_id:it.id,user_id:session.user.id});if(error){toast(error.code==='23505'?'You already voted for this idea':error.message);return;}state.userVotes[it.id]=true;await loadRemote();}else{it.votes=(it.votes||0)+1;state.userVotes[it.id]=true;persist();}toast('Your vote was added');});
  $$('.shortlist-btn').forEach(b=>b.onclick=async()=>{const it=state.ideas.find(i=>i.id==b.dataset.shortlist);if(!it)return;it.status=it.status==='shortlisted'?'draft':'shortlisted';if(remote&&!String(it.id).startsWith('demo-')){const {error}=await sb.from('ideas').update({status:it.status}).eq('id',it.id);if(error){toast(error.message);return;}}persist();});
  $$('.idea').forEach(card=>{card.ondragstart=e=>e.dataTransfer.setData('text/plain',card.dataset.id);card.ondragover=e=>e.preventDefault();card.ondrop=async e=>{e.preventDefault();const a=state.ideas.findIndex(i=>i.id==e.dataTransfer.getData('text/plain')),b=state.ideas.findIndex(i=>i.id==card.dataset.id);if(a<0||b<0)return;const [item]=state.ideas.splice(a,1);state.ideas.splice(b,0,item);if(remote){await Promise.all(state.ideas.map((i,n)=>String(i.id).startsWith('demo-')?null:sb.from('ideas').update({position_x:(n%3)*240,position_y:Math.floor(n/3)*190}).eq('id',i.id)));}persist();}});
  $('#voteList').innerHTML=state.ideas.map(i=>`<div class="vote-row"><span><b>${esc(i.title)}</b>${i.ai?' · AI draft':''}${i.status==='shortlisted'?' · ★ shortlist':''}</span><span>${i.votes||0} votes</span></div>`).join('');
  const pool=state.ideas.filter(i=>i.status==='shortlisted').length?state.ideas.filter(i=>i.status==='shortlisted'):state.ideas;const top=[...pool].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];$('#shortlistSummary').innerHTML=top?`<div class="vote-row" style="margin-top:6px"><span>Leading idea</span><b>${esc(top.title)}</b></div>`:'';
}
$('#addIdea').onclick=()=>$('#ideaDialog').showModal();$('#ideaForm').onsubmit=async e=>{e.preventDefault();const title=$('#ideaTitleInput').value.trim();if(!title)return;const problem=$('#ideaProblemInput').value.trim();const audience=$('#ideaAudienceInput').value.trim();const body=$('#ideaSolutionInput').value.trim();const team=currentTeam();if(remote&&team){const {error}=await sb.from('ideas').insert({team_id:team.id,author_id:session.user.id,title,problem,audience,solution:body,status:'draft',color:colors[state.ideas.length%4]});if(error){toast(error.message);return;}await loadRemote();}else{state.ideas.unshift({id:'local-'+Date.now(),title,body,problem,audience,author:profile?.display_name||'Alex Lee',color:colors[state.ideas.length%4],votes:0,status:'draft'});persist();}$('#ideaForm').reset();$('#ideaDialog').close();toast('Idea added to the board');};
$('#newGroup').onclick=async()=>{const selected=$$('.idea-select:checked').map(x=>x.dataset.idea);if(selected.length<2){toast('Select at least two cards using their checkboxes');return;}const name=prompt('Name this group:')||'Idea cluster';const team=currentTeam();let groupId='local-'+Date.now();if(remote&&team){const {data,error}=await sb.from('idea_groups').insert({team_id:team.id,name,created_by:session.user.id}).select('id').single();if(error){toast(error.message);return;}groupId=data.id;for(const id of selected){const {error:upErr}=await sb.from('ideas').update({group_id:groupId}).eq('id',id);if(upErr){toast(upErr.message);return;}}}else state.groups.push({id:groupId,name});selected.forEach(id=>{const it=state.ideas.find(x=>x.id===id);if(it){it.group=name;it.group_id=groupId;}});persist();toast('Grouped '+selected.length+' ideas as '+name);};$('#zoomIn').onclick=()=>{state.zoom=Math.min(125,(state.zoom||100)+10);persist();}; $('#zoomOut').onclick=()=>{state.zoom=Math.max(70,(state.zoom||100)-10);persist();};
$('#viewToggle').onclick=()=>{state.view=state.view==='canvas'?'list':'canvas';$('#viewToggle').textContent=state.view==='canvas'?'☷ List view':'▦ Canvas view';renderIdeas();};
$('#selectIdea').onclick=async()=>{const pool=state.ideas.filter(i=>i.status==='shortlisted');const candidates=pool.length?pool:state.ideas;if(!candidates.length){toast('Add an idea first');return;}const top=[...candidates].sort((a,b)=>(b.votes||0)-(a.votes||0))[0];if(!confirm(`Lock “${top.title}” as your team’s idea?`))return;state.selected=top.id;if(remote&&!String(top.id).startsWith('demo-')){const {error}=await sb.from('ideas').update({status:'selected'}).eq('id',top.id);if(error){toast(error.message);return;}const team=currentTeam();if(team)await sb.from('app_projects').update({app_definition:{...currentAppDefinition(),selected_idea_id:top.id}}).eq('team_id',team.id);}persist();toast('Selected for build: '+top.title);};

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

function currentAppDefinition(){return {title:$('#editTitle').value,copy:$('#editCopy').value,blocks:state.blocks||[],theme:$('#themeSelect').value,selected_idea_id:state.selected||null};}
let appSaveTimer;
async function updateApp(saveRemote=true){const name=$('#editName').value;$('#appNameNav').textContent=name;$('#appTitle').textContent=$('#editTitle').value;$('#appCopy').textContent=$('#editCopy').value;const payload={name,title:$('#editTitle').value,copy:$('#editCopy').value,blocks:state.blocks};localStorage.setItem('orbit-app',JSON.stringify(payload));if(saveRemote&&remote&&currentTeam()){clearTimeout(appSaveTimer);appSaveTimer=setTimeout(async()=>{const {error}=await sb.from('app_projects').update({name,app_definition:currentAppDefinition(),updated_by:session.user.id,updated_at:new Date().toISOString()}).eq('team_id',currentTeam().id);if(error)toast('Prototype save failed: '+error.message);},500);}}
['editName','editTitle','editCopy'].forEach(id=>$('#'+id).oninput=()=>updateApp());
function renderBuilderBlocks(){if(!$('#blocks'))return;state.blocks=(state.blocks||[]).map(b=>typeof b==='string'?{type:b,body:'Click to edit this section content.'}:b);$('#blocks').innerHTML='<div class="preview-grid"><div class="preview-card"><b>🥕 Share extra</b>List surplus food from your kitchen or shop.</div><div class="preview-card"><b>📍 Find nearby</b>Discover free food within walking distance.</div></div>'+(state.blocks||[]).map((b,i)=>{return `<div class="preview-card block-instance" style="margin-top:10px"><div style="display:flex;justify-content:space-between;align-items:center"><b>${esc(b.type)}</b><span><button class="btn small block-up" data-index="${i}">↑</button><button class="btn small block-down" data-index="${i}">↓</button><button class="btn small block-remove" data-index="${i}">×</button></span></div><p contenteditable="true" data-block-content="${i}">${esc(b.body||'Click to edit this section content.')}</p></div>`;}).join('');
  $$('[data-block-content]').forEach(el=>el.oninput=()=>{state.blocks[Number(el.dataset.blockContent)].body=el.textContent;persist();updateApp();});
  $$('.block-remove').forEach(b=>b.onclick=()=>{state.blocks.splice(Number(b.dataset.index),1);persist();renderBuilderBlocks();updateApp();});
  $$('.block-up').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.index);if(i>0){[state.blocks[i-1],state.blocks[i]]=[state.blocks[i],state.blocks[i-1]];persist();renderBuilderBlocks();updateApp();}});
  $$('.block-down').forEach(b=>b.onclick=()=>{const i=Number(b.dataset.index);if(i<state.blocks.length-1){[state.blocks[i+1],state.blocks[i]]=[state.blocks[i],state.blocks[i+1]];persist();renderBuilderBlocks();updateApp();}});
}
$$('.block').forEach(b=>b.onclick=()=>{state.blocks.push({type:b.dataset.block,body:'Click to edit this section content.'});persist();renderBuilderBlocks();updateApp();toast(b.dataset.block+' added to your prototype');});
$('#restoreBuilder').onclick=()=>{state.blocks=[];$('#editName').value='Neighbourhood Table';$('#editTitle').value='Good food should find its way to everyone.';$('#editCopy').value='A neighbourhood-powered network connecting surplus food with the people who need it.';renderBuilderBlocks();updateApp();toast('Starter restored');};
$('#sharePreview').onclick=()=>{navigator.clipboard?.writeText(location.href.split('#')[0]+'#preview');toast(remote?'Prototype preview link copied':'Demo preview link copied');};
$('#themeSelect').onchange=e=>{const palettes={green:['#e7edff','#f3edff'],blue:['#dff3ff','#e8f4ff'],violet:['#efe5ff','#f8edff']};const c=palettes[e.target.value];$('.hero').style.background=`linear-gradient(120deg,${c[0]},${c[1]})`;updateApp();};

// Pitch and video are intentionally parked while the core workspace is built.
$('#draftSlides').onclick=()=>toast('Slides are in the later phase.');$('#exportSlides').onclick=()=>toast('Slides are in the later phase.');$('#videoGo').onclick=()=>toast('Video is in the later phase.');$('#videoSkip').onclick=()=>toast('Video checkpoint will return after the core build.');
$$('.videoCheck').forEach(x=>x.disabled=true);

renderTeams();renderPeople();renderIdeas();renderBuilderBlocks();
const savedApp=JSON.parse(localStorage.getItem('orbit-app')||'null');if(savedApp){$('#editName').value=savedApp.name||$('#editName').value;$('#editTitle').value=savedApp.title||$('#editTitle').value;$('#editCopy').value=savedApp.copy||$('#editCopy').value;state.blocks=savedApp.blocks||state.blocks;updateApp(false);renderBuilderBlocks();}
$('#zoomLabel').textContent=(state.zoom||100)+'%';
