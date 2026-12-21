// Organiser page. Every action goes through a database function that checks the
// caller is an organiser; hiding the page is only a convenience.
let orgData = null;
const toLocalInput = iso => { if (!iso) return ''; const d = new Date(iso); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const fromLocalInput = v => v ? new Date(v).toISOString() : null;
async function orgCall(fn, args, done) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) { toast(error.message); return null; }
  if (done) toast(typeof done === 'function' ? done(data) : done);
  return { data };
}
function fillOrgForm() {
  const e = eventInfo; if (!e) return;
  $('#orgName').value = e.name; $('#orgStatus').value = e.status; $('#orgTeamSize').value = e.team_capacity;
  $('#orgInstSg').value = e.institution_sg; $('#orgInstEu').value = e.institution_eu;
  $('#orgInviteOnly').checked = e.invite_only;
  $('#orgStarts').value = toLocalInput(e.starts_at); $('#orgTeamBy').value = toLocalInput(e.team_deadline); $('#orgSubmitBy').value = toLocalInput(e.submission_deadline);
  $('#orgZone').textContent = 'Times are in your timezone: ' + Intl.DateTimeFormat().resolvedOptions().timeZone;
}
async function loadOrganiser(fill = true) {
  if (eventRole !== 'organiser') return;
  const r = await orgCall('organiser_overview'); if (!r) return;
  // Missing until account-masking.sql has been run; the rest of the page still works.
  const closed = await sb.rpc('organiser_closed_accounts');
  if (closed.error && closed.error.code !== 'PGRST202') toast(closed.error.message);
  orgData = r.data; orgData.canMask = !closed.error; orgData.closed = Object.fromEntries((closed.data || []).map(c => [c.user_id, c]));
  if (fill) fillOrgForm(); renderOrganiser();
}
function renderOrganiser() {
  const { members, invites, teams, log, closed, canMask } = orgData;
  const active = members.filter(m => m.status === 'active' && m.role === 'participant');
  const noTeam = active.filter(m => !m.team_id);
  $('#orgCounts').textContent = `${active.length} participant${active.length === 1 ? '' : 's'} · ${invites.length} invited, not joined · ${teams.length} teams · ${noTeam.length} without a team`;
  renderRandom(noTeam);
  $('#orgInviteList').innerHTML = invites.map(i => `<div class="teamrow"><span>${esc(i.email)}${i.role === 'organiser' ? ' <span class="chip">Organiser</span>' : ''}</span>${i.role === 'organiser' ? '' : `<button class="btn small" data-withdraw="${esc(i.email)}">Withdraw</button>`}</div>`).join('') || '<p class="org-empty">Everyone on the list has joined, or no one has been added yet.</p>';
  const q = $('#orgSearch').value.trim().toLowerCase(), only = $('#orgFilter').value;
  const rows = members.filter(m => (!q || (m.name + ' ' + m.email + ' ' + m.institution).toLowerCase().includes(q)) && (only === 'all' || (only === 'removed' ? m.status === 'removed' : m.status === 'active' && !m.team_id && m.role === 'participant')));
  $('#orgMembers').innerHTML = rows.map(m => {
    const who = esc(m.name || m.email), c = closed[m.user_id];
    if (c) return `<tr><td><b>${who}</b><small>Name and email masked</small>${m.institution ? `<small>${esc(m.institution)}</small>` : ''}</td><td>${c.reason === 'conduct' ? 'Removed for conduct' : 'Closed at their request'}<small>${esc(eventTime(c.closed_at))}</small></td><td>${c.ideas.length ? `<details><summary>${c.ideas.length} idea${c.ideas.length === 1 ? '' : 's'}</summary>${c.ideas.map(i => `<small>${esc(i.title)} · ${esc(i.team)}</small>`).join('')}</details>` : 'No ideas'}</td></tr>`;
    const team = m.status === 'removed' ? 'Removed' : `<select class="input" data-move="${m.user_id}" aria-label="Team for ${who}"><option value="">No team</option>${teams.map(t => `<option value="${t.id}" ${t.id === m.team_id ? 'selected' : ''} ${t.id !== m.team_id && t.members >= t.capacity ? 'disabled' : ''}>${esc(t.name)} (${t.members}/${t.capacity})</option>`).join('')}</select>`;
    const act = m.role === 'organiser' ? '<span class="chip">Organiser</span>' : m.status === 'removed' ? `<button class="btn small" data-status="active" data-user="${m.user_id}">Restore</button>${canMask ? ` <button class="btn small" data-mask="${m.user_id}">Mask account</button>` : ''}` : `<button class="btn small" data-status="removed" data-user="${m.user_id}">Remove</button>`;
    return `<tr><td><b>${who}</b><small>${esc(m.email)}</small>${m.institution ? `<small>${esc(m.institution)}</small>` : ''}</td><td>${team}</td><td>${act}</td></tr>`;
  }).join('') || '<tr><td colspan="3">No one matches.</td></tr>';
  $('#orgLog').innerHTML = log.map(l => `<div class="teamrow"><div><b>${esc(l.action)}</b><small>${esc([l.details?.name, l.details?.team, l.details?.count && l.details.count + ' added', l.details?.teams && `${l.details.teams} teams, ${l.details.placed} people`].filter(Boolean).join(' · '))}</small></div><small>${esc(l.actor)} · ${esc(eventTime(l.at))}</small></div>`).join('') || '<p class="org-empty">Nothing yet.</p>';
  $$('[data-withdraw]').forEach(b => b.onclick = async () => { b.disabled = true; await orgCall('organiser_remove_invite', { invite_email:b.dataset.withdraw }, 'Invitation withdrawn'); loadOrganiser(false); });
  $$('[data-move]').forEach(s => s.onchange = async () => { s.disabled = true; await orgCall('organiser_set_team', { target:s.dataset.move, new_team:s.value || null }, 'Team updated'); await loadOrganiser(false); queueReload(); });
  $$('[data-mask]').forEach(b => b.onclick = () => {
    const m = members.find(x => x.user_id === b.dataset.mask);
    $('#maskWho').textContent = m.name || m.email; $('#maskForm').reset(); $('#maskForm').dataset.user = m.user_id; $('#maskDialog').showModal();
  });
  $$('[data-status]').forEach(b => b.onclick = async () => {
    const m = members.find(x => x.user_id === b.dataset.user), removing = b.dataset.status === 'removed';
    if (removing && !confirm(`Remove ${m.name || m.email} from the event? They leave their team and lose access. You can restore them later.`)) return;
    b.disabled = true; await orgCall('organiser_set_status', { target:m.user_id, new_status:b.dataset.status }, removing ? 'Participant removed' : 'Participant restored'); await loadOrganiser(false); queueReload();
  });
}
// Same arithmetic as the database function, so the organiser sees the result first.
function randomPlan(noTeam) {
  const e = eventInfo, sg = noTeam.filter(m => m.institution === e.institution_sg).length, eu = noTeam.filter(m => m.institution === e.institution_eu).length;
  const teams = Math.floor(Math.min(sg, eu) / 2), extra = e.team_capacity >= 5 ? Math.min(teams, sg + eu - 4 * teams) : 0;
  return { sg, eu, teams, fives:extra, left:sg + eu - 4 * teams - extra, other:noTeam.length - sg - eu };
}
function renderRandom(noTeam) {
  const e = eventInfo, ready = e.institution_sg && e.institution_eu && e.team_capacity >= 4, p = randomPlan(noTeam), b = $('#orgRandom');
  b.disabled = !ready || !p.teams;
  $('#orgRandomInfo').textContent = !e.institution_sg || !e.institution_eu ? 'Enter both institutions in the event settings first.' : !ready ? 'The largest team size must be at least 4.'
    : `Without a team: ${p.sg} from ${e.institution_sg}, ${p.eu} from ${e.institution_eu}${p.other ? `, ${p.other} from elsewhere (not included)` : ''}. ` + (p.teams ? `This makes ${p.teams} team${p.teams === 1 ? '' : 's'}: ${p.teams - p.fives} of 4 and ${p.fives} of 5.${p.left ? ` ${p.left} can’t be placed without breaking the rule.` : ' Everyone gets a place.'}` : 'At least 2 from each are needed.');
  b.onclick = async () => {
    if (!confirm(`Randomly create ${p.teams} team${p.teams === 1 ? '' : 's'} now? Existing teams stay as they are. There’s no undo, but you can move people individually afterwards.`)) return;
    b.disabled = true; await orgCall('organiser_random_teams', undefined, r => `${r.teams} teams created, ${r.placed} people placed${r.left ? `, ${r.left} left without a team` : ''}`); await loadOrganiser(false); queueReload();
  };
}
$('#maskCancel').onclick = () => $('#maskDialog').close();
$('#maskForm').onsubmit = async e => {
  e.preventDefault(); const b = $('#maskConfirm'); b.disabled = true;
  await orgCall('organiser_mask_account', { target:e.target.dataset.user, close_reason:$('#maskReason').value }, label => `Account masked. Now shown as ${label}`);
  b.disabled = false; $('#maskDialog').close(); await loadOrganiser(false); queueReload();
};
$('#orgSearch').oninput = $('#orgFilter').onchange = () => { if (orgData) renderOrganiser(); };
$('#orgForm').onsubmit = async e => {
  e.preventDefault(); const b = $('#orgSave'); b.disabled = true;
  const ok = await orgCall('organiser_update_event', { settings:{ name:$('#orgName').value.trim(), status:$('#orgStatus').value, team_capacity:Number($('#orgTeamSize').value), institution_sg:$('#orgInstSg').value.trim(), institution_eu:$('#orgInstEu').value.trim(), invite_only:$('#orgInviteOnly').checked,
    starts_at:fromLocalInput($('#orgStarts').value), team_deadline:fromLocalInput($('#orgTeamBy').value), submission_deadline:fromLocalInput($('#orgSubmitBy').value) } }, 'Event settings saved');
  if (ok) { await loadRemote(); await loadInstitutions(); await loadOrganiser(); }
  b.disabled = false;
};
$('#orgInviteForm').onsubmit = async e => {
  e.preventDefault(); const emails = $('#orgEmails').value.split(/[\s,;]+/).filter(Boolean); if (!emails.length) return;
  const ok = await orgCall('organiser_add_invites', { emails }, n => n === emails.length ? `${n} added` : `${n} added, ${emails.length - n} already on the list`);
  if (ok) { $('#orgEmails').value = ''; loadOrganiser(false); }
};
