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
  $('#orgName').value = e.name; $('#orgTeamSize').value = e.team_capacity;
  $('#orgInstSg').value = e.institution_sg; $('#orgInstEu').value = e.institution_eu;
  $('#orgStarts').value = toLocalInput(e.starts_at); $('#orgSubmitBy').value = toLocalInput(e.submission_deadline);
  $('#orgZone').textContent = 'Times shown in ' + zoneLabel(browserZone);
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
  const { members, teams, log, closed, canMask } = orgData;
  const active = members.filter(m => m.status === 'active' && m.role === 'participant');
  const noTeam = active.filter(m => !m.team_id);
  const waiting = active.filter(m => !m.name);
  $('#orgCounts').textContent = `${active.length} participant${active.length === 1 ? '' : 's'} · ${teams.length} teams · ${noTeam.length} without a team · ${active.length - waiting.length} signed in so far`;
  $('#orgNewCodes').disabled = !waiting.length; $('#orgNewCodes').onclick = () => { if (confirm(`Make new access codes for ${waiting.length} ${waiting.length === 1 ? 'person who hasn’t' : 'people who haven’t'} signed in yet? Codes you’ve already sent them will stop working.`)) makeCodes(waiting.map(m => m.user_id)); };
  // Numbers begin with the institution's name, so it is fixed once anyone has one.
  const fixed = members.some(m => m.number && m.role === 'participant'); $('#orgInstSg').disabled = $('#orgInstEu').disabled = fixed;
  $('#orgInstNote').textContent = fixed ? 'These can’t change now that participants are uploaded.' : 'Participant numbers start with these names, such as SP-001.';
  renderUpload();
  const q = $('#orgSearch').value.trim().toLowerCase(), only = $('#orgFilter').value;
  const rows = members.filter(m => (!q || (m.name + ' ' + m.number + ' ' + m.institution).toLowerCase().includes(q)) && (only === 'all' || (only === 'removed' ? m.status === 'removed' : only === 'waiting' ? waiting.includes(m) : m.status === 'active' && !m.team_id && m.role === 'participant')));
  $('#orgMembers').innerHTML = rows.map(m => {
    const who = esc(m.number || m.name || 'Old email account'), c = closed[m.user_id];
    if (c) return `<tr><td><b>${esc(m.name || 'Former participant')}</b><small>Number and nickname removed</small>${m.institution ? `<small>${esc(m.institution)}</small>` : ''}</td><td>${c.reason === 'conduct' ? 'Removed for conduct' : 'Closed at their request'}<small>${esc(eventTime(c.closed_at))}</small></td><td>${c.ideas.length ? `<details><summary>${c.ideas.length} idea${c.ideas.length === 1 ? '' : 's'}</summary>${c.ideas.map(i => `<small>${esc(i.title)} · ${esc(i.team)}</small>`).join('')}</details>` : 'No ideas'}</td></tr>`;
    const team = m.status === 'removed' ? 'Removed' : `<select class="input" data-move="${m.user_id}" aria-label="Team for ${who}"><option value="">No team</option>${teams.map(t => `<option value="${t.id}" ${t.id === m.team_id ? 'selected' : ''} ${t.id !== m.team_id && t.members >= t.capacity ? 'disabled' : ''}>${esc(t.name)} (${t.members}/${t.capacity})</option>`).join('')}</select>`;
    const act = m.role === 'organiser' ? '<span class="chip">Organiser</span>' : m.status === 'removed' ? `<button class="btn small" data-status="active" data-user="${m.user_id}">Restore</button>${canMask ? ` <button class="btn small" data-mask="${m.user_id}">Mask account</button>` : ''}` : `${m.number ? `<button class="btn small" data-code="${m.user_id}">New code</button> ` : ''}<button class="btn small" data-status="removed" data-user="${m.user_id}">Remove</button>`;
    return `<tr><td><b>${who}</b><small>${m.name ? (m.number ? esc(m.name) : 'Signed up by email before') : 'Not signed in yet'}</small></td><td>${team}</td><td>${act}</td></tr>`;
  }).join('') || '<tr><td colspan="3">No one matches.</td></tr>';
  $('#orgLog').innerHTML = log.map(l => `<div class="teamrow"><div><b>${esc(l.action)}</b><small>${esc([l.details?.name, l.details?.team, l.details?.count && `${l.details.count} ${l.details.count === 1 ? 'person' : 'people'}`, l.details?.moved && `${l.details.moved} moved`, l.details?.teams && `${l.details.teams} teams, ${l.details.placed} people`].filter(Boolean).join(' · '))}</small></div><small>${esc(l.actor)} · ${esc(eventTime(l.at))}</small></div>`).join('') || '<p class="org-empty">Nothing yet.</p>';
  $$('[data-move]').forEach(s => s.onchange = async () => { s.disabled = true; await orgCall('organiser_set_team', { target:s.dataset.move, new_team:s.value || null }, 'Team updated'); await loadOrganiser(false); queueReload(); });
  $$('[data-code]').forEach(b => b.onclick = () => { const m = members.find(x => x.user_id === b.dataset.code); if (confirm(`Make a new access code for ${m.number}? The old one stops working and they’re signed out.`)) makeCodes([m.user_id]); });
  $$('[data-mask]').forEach(b => b.onclick = () => {
    const m = members.find(x => x.user_id === b.dataset.mask);
    $('#maskWho').textContent = m.number || m.name; $('#maskForm').reset(); $('#maskForm').dataset.user = m.user_id; $('#maskDialog').showModal();
  });
  $$('[data-status]').forEach(b => b.onclick = async () => {
    const m = members.find(x => x.user_id === b.dataset.user), removing = b.dataset.status === 'removed';
    if (removing && !confirm(`Remove ${m.number || m.name} from the event? They leave their team and lose access. You can restore them later.`)) return;
    b.disabled = true; await orgCall('organiser_set_status', { target:m.user_id, new_status:b.dataset.status }, removing ? 'Participant removed' : 'Participant restored'); await loadOrganiser(false); queueReload();
  });
}
// ---- Upload. The list is checked here first, so names or emails pasted by mistake never leave the browser.
let freshCodes = {}, codesSaved = true; // codes from this visit, by number; the database keeps only a hash
function parseUpload(text) {
  const inst = partnerInstitutions().map(n => n.toUpperCase()), shape = new RegExp(`^(${inst.join('|')})-?\\d{1,6}$`), rows = [], seen = new Set();
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).map((l, i) => ({ n:i + 1, cells:l.split(l.includes('\t') ? '\t' : l.includes(';') ? ';' : ',').map(c => c.trim().replace(/^"(.*)"$/, '$1').trim()) })).filter(l => l.cells.some(Boolean));
  if (lines.length && /^[^@\d]*$/.test(lines[0].cells[0]) && lines[0].cells.length < 3 && /part|number|#|id/i.test(lines[0].cells[0])) lines.shift(); // column headings
  for (const { n, cells } of lines) {
    while (cells.length > 2 && !cells.at(-1)) cells.pop();
    const number = cells[0].toUpperCase(), team = (cells[1] || '').replace(/\s+/g, ' ');
    if (cells.length > 2) return { error:`Line ${n} has ${cells.length} columns. Keep only Participant# and Team.` };
    if (!shape.test(number)) return { error:`Line ${n}: a Participant# must look like ${inst[0]}-001 or ${inst[1]}-001.` };
    if (seen.has(plain(number))) return { error:`Line ${n}: ${number} is in the list twice.` };
    if (team.length < 2 || team.length > 60 || team.includes('@')) return { error:`Line ${n}: ${number} needs a team name of 2 to 60 characters.` };
    seen.add(plain(number)); rows.push({ number, team });
  }
  return rows.length > 500 ? { error:'Upload up to 500 people at a time.' } : { rows };
}
function renderUpload() {
  const { rows, error } = parseUpload($('#upText').value), info = $('#upInfo'); $('#upGo').disabled = !rows?.length || !orgData;
  if (error || !rows.length) { info.innerHTML = error ? `<p class="org-warn">${esc(error)}</p>` : ''; return; }
  const [a, b] = partnerInstitutions(), from = (r, n) => r.number.startsWith(n.toUpperCase()) && /^-?\d/.test(r.number.slice(n.length)), known = new Set((orgData?.members || []).filter(m => m.number).map(m => plain(m.number)));
  const teams = {}; for (const r of rows) (teams[r.team.toLowerCase()] ||= { name:r.team, rows:[] }).rows.push(r);
  const list = Object.values(teams), max = eventInfo.team_capacity, added = rows.filter(r => !known.has(plain(r.number))).length, few = n => list.filter(t => t.rows.filter(r => from(r, n)).length < 2).map(t => t.name);
  const big = list.filter(t => t.rows.length > max).map(t => t.name), warn = [];
  if (big.length) warn.push(`More than ${max} people in ${big.join(', ')}. Raise the largest team size in Event settings, or change the list.`);
  for (const n of [a, b]) if (few(n).length) warn.push(`Fewer than 2 people from ${n} in this list for ${few(n).join(', ')}.`);
  info.innerHTML = `<p style="font-size:13px"><b>${rows.length} ${rows.length === 1 ? 'person' : 'people'} in ${list.length} team${list.length === 1 ? '' : 's'}</b>: ${rows.filter(r => from(r, a)).length} from ${esc(a)}, ${rows.filter(r => from(r, b)).length} from ${esc(b)}. ${added} new, ${rows.length - added} already in Orbit.</p>${warn.map(w => `<p class="org-warn">${esc(w)}</p>`).join('')}`;
  if (big.length) $('#upGo').disabled = true;
}
function showCodes(list) {
  for (const c of list) freshCodes[c.number] = c;
  if (list.length) codesSaved = false;
  const all = Object.values(freshCodes), box = $('#upCodes'); box.hidden = !all.length; if (!all.length) return;
  box.innerHTML = `<b>Save the access codes now.</b> Orbit can’t show them again. Send each institution only its own list, so it can pass every person their number and code.<div class="toolbar" style="margin-top:10px">${partnerInstitutions().map(n => [n, all.filter(c => c.institution === n).length]).filter(x => x[1]).map(([n, k]) => `<button class="btn primary" type="button" data-codes="${esc(n)}">Download ${esc(n)} list (${k})</button>`).join('')}</div>`;
  const left = new Set($$('[data-codes]').map(b => b.dataset.codes));
  $$('[data-codes]').forEach(b => b.onclick = () => { downloadCodes(b.dataset.codes); b.textContent = '✓ ' + b.textContent.replace(/^✓ /, ''); left.delete(b.dataset.codes); if (!left.size) codesSaved = true; });
}
function downloadCodes(institution) {
  // A leading =, +, - or @ would run as a formula in Excel.
  const cell = v => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const rows = Object.values(freshCodes).filter(c => c.institution === institution).sort((x, y) => x.number.localeCompare(y.number, undefined, { numeric:true }));
  const csv = [['Participant#', 'Team', 'Access code', 'Sign in at'], ...rows.map(c => [c.number, c.team, `${c.code.slice(0, 4)}-${c.code.slice(4)}`, location.origin])].map(r => r.map(cell).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type:'text/csv' })); a.download = `orbit-codes-${institution}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
async function makeCodes(targets) {
  const r = await orgCall('organiser_new_codes', { targets }, d => `${d.length} new code${d.length === 1 ? '' : 's'} ready to download`);
  if (r) { showCodes(r.data); $('#upCodes').scrollIntoView({ behavior:'smooth', block:'center' }); await loadOrganiser(false); }
}
$('#upText').oninput = renderUpload;
$('#upFileLabel').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#upFile').click(); } };
$('#upFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (/\.xlsx?$/i.test(f.name) || f.size > 200000) { toast('Save it as CSV first, or paste the two columns from Excel'); return; } $('#upText').value = await f.text(); renderUpload(); };
$('#upGo').onclick = async () => {
  const { rows } = parseUpload($('#upText').value); if (!rows?.length) return;
  $('#upGo').disabled = true;
  const r = await orgCall('organiser_upload_participants', { entries:rows }, d => [`${d.created.length} added`, d.moved && `${d.moved} moved`, d.unchanged && `${d.unchanged} unchanged`].filter(Boolean).join(', '));
  if (r) { $('#upText').value = ''; showCodes(r.data.created); queueReload(); }
  await loadOrganiser(false); renderUpload();
};
window.addEventListener('beforeunload', e => { if (!codesSaved) e.preventDefault(); });
$('#maskCancel').onclick = () => $('#maskDialog').close();
$('#maskForm').onsubmit = async e => {
  e.preventDefault(); const b = $('#maskConfirm'); b.disabled = true;
  await orgCall('organiser_mask_account', { target:e.target.dataset.user, close_reason:$('#maskReason').value }, label => `Account masked. Now shown as ${label}`);
  b.disabled = false; $('#maskDialog').close(); await loadOrganiser(false); queueReload();
};
$('#orgSearch').oninput = $('#orgFilter').onchange = () => { if (orgData) renderOrganiser(); };
$('#orgForm').onsubmit = async e => {
  e.preventDefault(); const b = $('#orgSave'); b.disabled = true;
  const ok = await orgCall('organiser_update_event', { settings:{ name:$('#orgName').value.trim(), team_capacity:Number($('#orgTeamSize').value), institution_sg:$('#orgInstSg').value.trim(), institution_eu:$('#orgInstEu').value.trim(),
    starts_at:fromLocalInput($('#orgStarts').value), submission_deadline:fromLocalInput($('#orgSubmitBy').value) } }, 'Event settings saved');
  if (ok) { await loadRemote(); await loadOrganiser(); }
  b.disabled = false;
};
