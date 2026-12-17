# n8n incident alerts (M8)

n8n is used **only** to email OwenTech when something goes wrong (ADR-008). Customers never see or configure it,
and it is never on the chat path (Technical Spec §10.4). Plan: `docs/plans/m8-incident-alerts.md`.

```
app problem → system_incidents (counted, deduplicated) → notification_outbox (same transaction)
  → worker notifier → signed POST → n8n "OwenTech incident alert" → email to OWENTECH_ALERT_EMAIL
```

## What's in this folder

- `workflows/incident-alert.json`: the workflow to import. It has **no credentials** in it.
  - **Incident webhook:** `POST /webhook/owentech-incident`. It replies through the "Respond to Webhook" nodes.
  - **Compute signature** (Crypto node): HMAC-SHA256 of `<timestamp>.<body>` with the secret from its Crypto
    credential.
  - **Verify and format** (Code node):
    - compares that with the HMAC signature (`X-OwenTech-Signature`), in constant time, and checks that `X-OwenTech-Timestamp` is within 5 minutes;
    - skips deliveries it has already handled (`X-OwenTech-Delivery`);
    - builds the email subject `[OwenTech HR Intelligence][SEVERITY][environment] <service> incident <short-id>`
      and the body (spec §10.3).
  - **Replies:** `401` for a bad signature. Otherwise **Email OwenTech** sends the email, then replies `200`.
    A duplicate delivery gets `200` and no email.

The repository test `apps/api/src/incidents/n8n-workflow.test.ts` runs this Code node against alerts signed
exactly like the app signs them. If you edit the code in n8n, export the workflow again and keep that test
passing.

## Try it without n8n first

```bash
# 1. In .env (never commit it): set a shared secret of at least 32 characters, then point the app at the mock.
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
#    N8N_WEBHOOK_SHARED_SECRET=<that value>
#    N8N_INCIDENT_WEBHOOK_URL=http://localhost:5678/webhook/owentech-incident

# 2. Three terminals:
npm run n8n:mock           # the stand-in receiver: verifies, prints what it would email
npm run dev:worker -w @owentech/api   # the notifier runs inside the worker
npm run simulate:incident -- --env local --scenario all
```

`npm run n8n:mock -- --fail` answers `503` to everything, so you can watch retries on the Platform page. To see
the full dead-letter quickly, see "Testing retries and dead-letter" below.

## Set up n8n

The workflow runs the same on n8n Cloud and on n8n you run yourself. It needs two credentials, which you create
inside n8n after importing; the repository's copy has none:

- **Crypto** (on the **Compute signature** node): its **Hmac Secret** is the shared secret, the same value as the
  app's `N8N_WEBHOOK_SHARED_SECRET`. n8n stores it encrypted.
- **SMTP** (on the **Email OwenTech** node): Gmail for now, Resend at launch (decision 4).

The Code node reads no environment variables (n8n Cloud has none) and imports no modules.

### On n8n Cloud (staging)

1. Make a fresh secret in Git Bash and keep it in your password manager (never in chat or a file):

   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
   ```

2. Sign up at n8n.io and start the free trial. Pick an instance name, for example `owentech-alerts`; your
   address becomes `https://<name>.app.n8n.cloud`.
3. **Workflows → Create workflow →** the `…` menu at the top right **→ Import from file →**
   `n8n/workflows/incident-alert.json`.
4. Open **Compute signature** → **Credential to connect with → Create new credential → Crypto**. Paste the secret
   into **Hmac Secret**, leave the other fields empty, and **Save**.
5. Open **Email OwenTech**:
   - **From Email:** `OwenTech alerts <the Gmail address you send from>`; **To Email:** the inbox for alerts.
     Both replace the `replace-me@example.com` placeholders.
   - **Credential → Create new credential → SMTP:** host `smtp.gmail.com`, port `465`, SSL on, user your Gmail
     address, password a Gmail **app password** (Google account → Security → 2-Step Verification must be on →
     App passwords), never your normal password.
6. **Save**, then **Publish** (activate) the workflow.
7. Open **Incident webhook** → **Production URL**: `https://<name>.app.n8n.cloud/webhook/owentech-incident`. That
   is the app's `N8N_INCIDENT_WEBHOOK_URL`; the secret from step 1 is `N8N_WEBHOOK_SHARED_SECRET`. Both go in
   Render (`docs/deployment-runbook.md` §2).
8. Check it is live:

   ```bash
   curl -i -X POST https://<name>.app.n8n.cloud/webhook/owentech-incident -H "Content-Type: application/json" -d '{}'
   ```

   `401` means it is live and refusing unsigned requests. `404` means it isn't published, or the path isn't
   `owentech-incident`. `500` usually means the Crypto credential is missing.

When the trial ends the workflow stops answering. The app keeps working: alerts retry for about 4 hours, then show
as **Not delivered** on the Platform page.

### On your computer (decision 3: free, for testing)

1. Start n8n: `npx n8n` (or n8n's Docker image; see the checklist below about the npm package). No settings are
   needed.
2. Open http://localhost:5678, create your owner account, and do steps 3 to 6 above.
3. The Production URL is `http://localhost:5678/webhook/owentech-incident`, the same URL the mock uses. Stop
   `npm run n8n:mock` first, because both use port 5678. Check it with the `curl` from step 8.
4. Later, for Resend: SMTP host `smtp.resend.com`, port `465`, user `resend`, and the password is your Resend API
   key.

Then run `npm run simulate:incident -- --env local --scenario db`, and you should get the email within a few
seconds.

## Checklist before staging (M10)

- [ ] n8n is hosted (n8n Cloud, or self-hosted on Render) with HTTPS. Staging and production workers refuse to
      start without an `https://` webhook URL and a secret.
- [x] The secret is a fresh value in **both** places: Render (`N8N_WEBHOOK_SHARED_SECRET`) and n8n's Crypto
      credential (**Hmac Secret**). The workflow needs no environment variables, so it runs on n8n Cloud.
- [ ] The SMTP credential is switched to Resend, from a verified sending domain.
- [ ] `npm run simulate:incident -- --env staging --scenario all` emails you. Then resolve the test incidents
      on the Platform page.
- [ ] Re-check n8n's licence for internal-only use (spec §10.4).
- [ ] Don't host with `npx n8n`. Its npm package (2.x) has been deprecated since n8n v3 and only gets security
      fixes (seen on 2026-12-14 with 2.50.11). Use n8n Cloud or n8n's Docker image, then import this workflow
      again and re-run `n8n-workflow.test.ts`.

## Testing retries and dead-letter

The notifier retries after 2, 4, 8, 16, 32, 64 and 128 minutes (8 attempts, about 4 hours), then marks the alert
**Not delivered**. On the Platform page you can then resolve the incident or **Send again**. To see this without
waiting:

- run `npm run n8n:mock -- --fail` and watch the alert go to "Retrying";
- the dead-letter step itself is covered by `apps/api/test/integration/incidents.int.test.ts`, which moves
  time forward inside a rolled-back transaction.

## Security notes

- The payload is allowlisted twice: in the database (fixed columns), and again in the notifier
  (`apps/api/src/incidents/payload.ts`, strict schema).
  - It never contains chat text, document text, names, email addresses, tokens, keys or stack traces.
  - The only free text is the catalogue summary.
  - A company id appears only for tenant-specific alerts (usage).
- The signature covers the timestamp and the exact body, so changed or replayed alerts are rejected.
- Don't share the webhook URL. Rotate the secret if it leaks: change it in both places, then restart the
  worker.
