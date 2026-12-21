// Submission page: one entry per team, saved as a private draft and handed in before the
// deadline. The database checks the deadline, the team and the links again on every save.
const SUB_FIELDS = { title:'#subTitle', summary:'#subSummary', demo_url:'#subDemo', video_url:'#subVideo', slides_url:'#subSlides' };
let subTeam = null, subVersion = 0, subDirty = false, subBusy = false, subClash = false, subWasClosed = null;
const ownSubmission = () => submissions.find(s => s.team_id === currentTeam()?.id);
const submissionsClosed = () => !!eventInfo?.submission_deadline && new Date(eventInfo.submission_deadline) < new Date();
const readSubmission = () => Object.fromEntries(Object.entries(SUB_FIELDS).map(([k, id]) => [k, $(id).value.trim()]));
function fillSubmission(s) {
  // Start a new entry from the idea the team locked.
  const idea = !s && state.ideas.find(i => i.status === 'selected');
  const from = s || (idea ? { title:idea.title, summary:idea.solution || idea.problem || '' } : {});
  for (const [k, id] of Object.entries(SUB_FIELDS)) $(id).value = from[k] || '';
  subVersion = s?.version || 0; subDirty = false; subClash = false;
}
function renderSubmission() {
  if (!remote || !eventInfo) return;
  const team = currentTeam(), own = ownSubmission(), closed = submissionsClosed(), done = own?.status === 'submitted', by = eventInfo.submission_deadline;
  $('#subNotice').textContent = !canSubmit ? 'Submissions aren’t switched on yet. An organiser needs to run submissions.sql in Supabase.'
    : closed ? `Submissions closed ${eventTime(by)}.` : by ? `Submit by ${eventTime(by)}, ${zoneLabel(profile?.timezone || browserZone)}. You can keep updating your entry until then.` : 'The organisers haven’t set a deadline yet. You can submit now and update your entry later.';
  $('#subForm').hidden = !canSubmit || !team; $('#subNoTeam').hidden = !canSubmit || !!team || eventRole === 'organiser';
  if (canSubmit && team) {
    if (subTeam !== team.id) { subTeam = team.id; subDirty = false; subVersion = -1; }
    // Never replace what someone is typing; tell them if a teammate has saved in the meantime.
    if (!subDirty && !subBusy && (subVersion !== (own?.version || 0) || (!own && !readSubmission().title))) fillSubmission(own);
    else if (subDirty && !subBusy && subVersion !== (own?.version || 0)) subClash = true;
    const who = own && (own.updated_by === session.user.id ? 'you' : roster.find(p => p.id === own.updated_by)?.name || 'a former teammate');
    $('#subStatus').textContent = done ? '✓ Submitted' : own ? 'Draft, not submitted' : 'Not started';
    $('#subStatus').classList.toggle('sub-done', done);
    $('#subSaved').textContent = own ? `${done ? 'Submitted' : 'Saved'} ${eventTime(own.updated_at)} by ${who}` : '';
    $('#subClash').hidden = !subClash;
    for (const id of Object.values(SUB_FIELDS)) $(id).disabled = closed || subBusy;
    $('#subDraft').hidden = done || closed; $('#subSubmit').hidden = closed; $('#subDraft').disabled = $('#subSubmit').disabled = subBusy;
    $('#subSubmit').textContent = done ? 'Update submission' : 'Submit project';
    $('#subHint').textContent = closed ? (done ? 'Your entry is in. It can’t be changed any more.' : 'Your team did not submit before the deadline. Ask an organiser for help.')
      : done ? 'Changes only count once you choose Update submission.' : 'Only your team can see a draft. Organisers see your entry once you submit it.';
  }
  renderSubmissionList(closed);
  subWasClosed = closed;
}
function renderSubmissionList(closed) {
  const show = canSubmit && eventRole === 'organiser'; $('#subAll').hidden = !show;
  if (!show) return;
  const open = new Set($$('#subList details[open]').map(d => d.dataset.team)); // stay open when the list refreshes
  const inOnes = submissions.filter(s => s.status === 'submitted').sort((a, b) => a.submitted_at < b.submitted_at ? 1 : -1), has = new Set(inOnes.map(s => s.team_id));
  const waiting = allTeams.filter(t => !has.has(t.id)).sort((a, b) => a.name.localeCompare(b.name));
  $('#subCount').textContent = `${inOnes.length} submitted · ${waiting.length} not submitted`;
  const link = (url, text) => /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${text} ↗</a>` : '';
  $('#subList').innerHTML = inOnes.map(s => `<tr><td><b>${esc(teamNames[s.team_id] || 'Team')}</b></td><td><details data-team="${s.team_id}" ${open.has(s.team_id) ? 'open' : ''}><summary>${esc(s.title)}</summary><p class="sub-text">${esc(s.summary)}</p></details></td><td><span class="sub-links">${[link(s.demo_url, 'Demo'), link(s.video_url, 'Video'), link(s.slides_url, 'Slides')].join('')}</span></td><td>${esc(eventTime(s.submitted_at))}</td></tr>`).join('')
    + waiting.map(t => `<tr><td><b>${esc(t.name)}</b></td><td colspan="3"><small>${closed ? 'Did not submit' : 'Not submitted yet'}</small></td></tr>`).join('') || '<tr><td colspan="4">No teams yet.</td></tr>';
}
async function saveSubmission(submit) {
  if (subBusy) return;
  const details = readSubmission(), wasDone = ownSubmission()?.status === 'submitted';
  // "example.com" is what people usually paste; the database wants the full address.
  for (const k of ['demo_url', 'video_url', 'slides_url']) if (details[k] && !/^[a-z][a-z0-9+.-]*:/i.test(details[k])) details[k] = 'https://' + details[k];
  if (submit) {
    const missing = !details.title ? ['#subTitle', 'Add a project name first'] : !details.summary ? ['#subSummary', 'Add a summary first'] : !(details.demo_url || details.video_url || details.slides_url) ? ['#subDemo', 'Add at least one link first'] : null;
    if (missing) { toast(missing[1]); $(missing[0]).focus(); return; }
    if (!wasDone && !confirm(`Submit “${details.title}” for ${currentTeam().name}? Organisers will be able to see it. Your team can still update it until submissions close.`)) return;
  }
  subBusy = true; renderSubmission();
  try {
    const { data, error } = await sb.rpc('save_submission', { details, submit, seen_version:Math.max(subVersion, 0) });
    if (error) {
      toast(error.code === 'PT409' ? 'Not saved: a teammate changed this first' : 'Not saved: ' + error.message);
      if (error.code === 'PT409') subClash = true;
      await loadRemote(); return;
    }
    submissions = [...submissions.filter(s => s.team_id !== data.team_id), data]; fillSubmission(data);
    toast(!submit ? 'Draft saved' : wasDone ? 'Submission updated' : 'Project submitted');
    queueReload();
  } catch (e) { console.error(e); toast('Not saved. Check your connection and try again.'); }
  finally { subBusy = false; renderSubmission(); renderEvent(); }
}
$('#subForm').onsubmit = e => { e.preventDefault(); saveSubmission(true); };
$('#subDraft').onclick = () => saveSubmission(false);
$('#subForm').oninput = () => { subDirty = true; };
$('#subTheirs').onclick = () => { fillSubmission(ownSubmission()); renderSubmission(); };
$('#subMine').onclick = () => { subVersion = ownSubmission()?.version || 0; subClash = false; renderSubmission(); toast('Your wording is kept. Save to replace theirs.'); };
window.addEventListener('beforeunload', e => { if (subDirty) e.preventDefault(); });
// Lock the form when the deadline passes while the page is open.
setInterval(() => { if (subWasClosed !== null && submissionsClosed() !== subWasClosed) renderSubmission(); }, 15000);
renderSubmission();
