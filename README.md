# Orbit Hackathon MVP

A responsive, Vercel-ready platform for a 100-person virtual global hackathon. This first release focuses on team formation, shared ideation, and a guided low-code prototype builder. Pitch slides and video are parked for a later phase.

## Core workflows

- Sign-in with a Participant# and access code; participants choose a nickname. No names or email addresses are held.
- Organisers upload Participant# and team, then download the access codes as one list per institution.
- Team ideation board: add and edit cards, arrange them, create groups, shortlist, vote once per participant, and lock a selected idea.
- OpenAI auto-ideate through the authenticated Supabase Edge Function, which can also rewrite ticked ideas to be more feasible. Redeploy `supabase/functions/auto-ideate/index.ts` in Supabase whenever it changes; Vercel does not deploy it. Generated ideas are saved to the shared board as drafts and remain editable.
- Guided low-code prototype composer: edit app name/headline/copy, add/reorder/remove blocks, preview changes, and save the team app definition.
- Submission page: one entry per team (name, summary and links), editable until the organiser's deadline.
- Supabase Realtime subscriptions refresh team ideas, votes, and prototype changes across sessions.
- Sign-in is required: signed-out visitors see only the welcome page.

## Participants and privacy

1. SP and TUAS register their own participants on their own forms and give each one a number: `SP-001`, `TUAS-001`. Only the institution can link a number to a person.
2. An organiser pastes or uploads two columns, `Participant#` and `Team`, on the Organiser page. Orbit creates an account and a random access code for each new number. Uploading again adds new people and moves anyone whose team changed; it never removes people.
3. The organiser downloads the codes straight away (only a hash is stored) and sends each institution its own list to pass on. Lost codes are replaced with **New code**.

A number alone would be easy to guess, so the code is required. Numbers are still personal data for the institution that holds the list, so keep the notice accurate: fill in `PRIVACY` near the top of `app.js` (organiser, contact, retention period) before the event.

## Supabase setup

The Supabase schema migration and `auto-ideate` Edge Function are deployed to the connected project. The OpenAI credential must remain in Supabase Edge Function Secrets under `OPENAI_API_KEY`; it is not embedded in this repository. The browser includes only the Supabase project URL and publishable key, protected by RLS.

SQL files in `supabase/`:

- `schema.sql`: the full current schema, for a new project. Run this first, then `organiser.sql`.
- `hardening.sql`: already part of `schema.sql`; kept as a record of the earlier upgrade.
- `team-access.sql`: run once in the SQL editor of a project created before this fix. It stops participants joining teams without an invitation and captains adding members directly.
- `organiser.sql`: run after either of the above. Adds the invite list, deadlines and organiser actions. The invite list is no longer used.
- `account-masking.sql`: run after `organiser.sql`. Lets organisers close an account by masking the display name and email address, with ideas still linked to that account.
- `teams-and-ideas.sql`: run after `organiser.sql`. Lets authors delete their own ideas. Its team requests and invitations are switched off by `participant-numbers.sql`.
- `institution-domains.sql`: no longer needed. Entry by email domain, replaced by `participant-numbers.sql`.
- `idea-editing.sql`: run after `teams-and-ideas.sql`. Only an idea's creator can change its text.
- `submissions.sql`: run after `organiser.sql`. Lets each team save a draft and submit its project before the submission deadline; organisers see submitted projects.
- `participant-numbers.sql`: run last, and again if any file above is rerun. Replaces registration with Participant# sign-in. Then create the first organiser, which returns their access code: `select private.make_organiser('ORG-01');`. Running it again gives a new code.

Under **Authentication > Sign In / Providers**, turn off **Allow new users to sign up** and keep the **Email** provider on: numbered accounts sign in through it with a made-up `@participants.invalid` address, and no email is ever sent. Confirm the OpenAI secret exists in Edge Function Secrets before using auto-ideate.

On a project that had email accounts, run `select private.delete_email_accounts();` once numbered sign-in works. It permanently deletes those accounts, teams that have no numbered member, and the addresses kept in invitations and sign-in logs.

## Deploy with Vercel

1. Put the contents of this folder at the repository root (`index.html` and `app.js` must be at the root), or import this folder as Vercel's project root.
2. Import the GitHub repository in Vercel and set **Framework Preset** to **Other**.
3. Leave the build command empty and set the output directory to `.`. No build step is required for this static app.

No build step is required. Never commit OpenAI keys, Supabase secret/service-role keys, `.env` files, or real participant data.

## Local preview

Run `python3 -m http.server 8000` from this directory and open `http://localhost:8000`.
