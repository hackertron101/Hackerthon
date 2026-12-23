# Orbit Hackathon MVP

A responsive, Vercel-ready platform for a 100-person virtual global hackathon. This first release focuses on team formation, shared ideation, and a guided low-code prototype builder. Pitch slides and video are parked for a later phase.

## Core workflows

- Supabase email sign-in (link or code) and participant profile setup.
- Participant directory with skill/timezone profile data; create a team, send/accept invitations, and view team rosters.
- Team ideation board: add and edit cards, arrange them, create groups, shortlist, vote once per participant, and lock a selected idea.
- OpenAI auto-ideate through the authenticated Supabase Edge Function, which can also rewrite ticked ideas to be more feasible. Redeploy `supabase/functions/auto-ideate/index.ts` in Supabase whenever it changes; Vercel does not deploy it. Generated ideas are saved to the shared board as drafts and remain editable.
- Guided low-code prototype composer: edit app name/headline/copy, add/reorder/remove blocks, preview changes, and save the team app definition.
- Submission page: one entry per team (name, summary and links), editable until the organiser's deadline.
- Supabase Realtime subscriptions refresh team ideas, votes, and prototype changes across sessions.
- Sign-in is required: signed-out visitors see only the welcome page.

## Registration and privacy

The registration form asks for display name, email address and education institution, and shows a privacy notice. Before inviting anyone, fill in `PRIVACY` near the top of `app.js` (organiser, data protection contact, retention period); the notice shows "[to be added before launch]" until then.

## Supabase setup

The Supabase schema migration and `auto-ideate` Edge Function are deployed to the connected project. The OpenAI credential must remain in Supabase Edge Function Secrets under `OPENAI_API_KEY`; it is not embedded in this repository. The browser includes only the Supabase project URL and publishable key, protected by RLS.

SQL files in `supabase/`:

- `schema.sql`: the full current schema, for a new project. Run this first, then `organiser.sql`.
- `hardening.sql`: already part of `schema.sql`; kept as a record of the earlier upgrade.
- `team-access.sql`: run once in the SQL editor of a project created before this fix. It stops participants joining teams without an invitation and captains adding members directly.
- `organiser.sql`: run after either of the above. Adds the invite list, deadlines and organiser actions. Then name the first organiser in the SQL editor: `select private.make_organiser('you@example.com');`
- `account-masking.sql`: run after `organiser.sql`. Lets organisers close an account by masking the display name and email address, with ideas still linked to that account.
- `teams-and-ideas.sql`: run after `organiser.sql`. Lets participants ask to join a team, teams accept or decline, people decline invitations, and authors delete their own ideas.
- `institution-domains.sql`: run after `organiser.sql`, and again if that file is ever rerun. Replaces the invite list with entry by email domain (SP and TUAS).
- `idea-editing.sql`: run after `teams-and-ideas.sql`. Only an idea's creator can change its text.
- `submissions.sql`: run after `organiser.sql`. Lets each team save a draft and submit its project before the submission deadline; organisers see submitted projects.

Sign-in accepts the emailed link or a code. Before inviting participants, replace the link with `{{ .Token }}` in both the **Confirm signup** and **Magic Link** email templates in Supabase. Mail scanners at universities and companies open one-time links before the person does, which uses up the link and any code sent with it. On the Free plan the templates can only be edited after custom SMTP is set up.

For demos, `PASSWORD_SIGNIN` in `app.js` adds password sign-in, which sends no email. Add each account in Supabase under Authentication > Users with **Auto Confirm User** ticked. Before the event, set it to `false` and delete the demo accounts.

Participants need an address at a partner institution. An organiser can use any address: name them with `private.make_organiser`, and if they have no account yet, add one under Authentication > Users in Supabase.

Set the Supabase Auth site's **Site URL** and allowed redirect URLs to the final Vercel production URL and any preview URLs participants will use before enabling magic-link sign-in. Confirm the OpenAI secret exists in Edge Function Secrets before using auto-ideate.

## Deploy with Vercel

1. Put the contents of this folder at the repository root (`index.html` and `app.js` must be at the root), or import this folder as Vercel's project root.
2. Import the GitHub repository in Vercel and set **Framework Preset** to **Other**.
3. Leave the build command empty and set the output directory to `.`. No build step is required for this static app.
4. Add the resulting Vercel production URL to Supabase Auth's **Site URL** and allowed redirect URLs. Add Vercel preview URL patterns only if participants need to use preview deployments.

No build step is required. Never commit OpenAI keys, Supabase secret/service-role keys, `.env` files, or real participant data.

## Local preview

Run `python3 -m http.server 8000` from this directory and open `http://localhost:8000`. The Supabase-backed experience requires a matching localhost URL in Supabase Auth redirect settings.
