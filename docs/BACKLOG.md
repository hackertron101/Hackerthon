# Backlog

## Before inviting participants

- [ ] **Privacy notice details.** In `PRIVACY` in `app.js`, replace the placeholder organiser name "ABC" with the legal name, and add the data protection contact email and retention period (30 days suggested, not agreed).
- [ ] **Full erasure.** Closing an account masks only the display name and email address for now. Decide what to do when someone is entitled to erasure, and when the retention period ends. The database refuses to delete anyone who has created a team, idea, idea group or AI prompt, or who has sent or received a team invitation. Needed to meet GDPR erasure requests. Keep the team's shared work, without the person's name.
- [ ] **Email sending (SMTP).** Connect an email service in Supabase so registration and sign-in emails reach participants. Then add the sign-in code (`{{ .Token }}`) to the Confirm signup and Magic Link templates, and raise the email rate limit.
- [ ] **Data protection review.** Ask both institutions to review the notice and agree who is responsible for the data. Check the Supabase region, provider data terms, and whether an EU representative is needed.
- [ ] **Remove the demo password sign-in.** Set `PASSWORD_SIGNIN` to `false` in `app.js` and delete the demo accounts in Supabase.
- [ ] **Test with real accounts.** Register and sign in with an SP and a TUAS address.

## Later

- [ ] **Home page wording.** The introduction and illustration still mention making a prototype; the builder is hidden from the menu.
