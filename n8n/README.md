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
  - **Verify and format** (Code node):
    - checks the HMAC signature (`X-OwenTech-Signature`) and that `X-OwenTech-Timestamp` is within 5 minutes;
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

## Run real n8n on your computer (decision 3: free, for testing)

1. Start n8n with the two settings the workflow needs (Git Bash):

   ```bash
   NODE_FUNCTION_ALLOW_BUILTIN=crypto \
   OWENTECH_WEBHOOK_SECRET='<same value as N8N_WEBHOOK_SHARED_SECRET>' \
   OWENTECH_ALERT_EMAIL='<your inbox>' \
   OWENTECH_ALERT_FROM='<the Gmail address you send from>' \
   npx n8n
   ```

   - `NODE_FUNCTION_ALLOW_BUILTIN=crypto` lets the Code node check the signature. n8n blocks built-in modules
     by default.
   - The `OWENTECH_*` values are read with `$env` in the workflow.
   - If your n8n version blocks `$env` in nodes, also set `N8N_BLOCK_ENV_ACCESS_IN_NODE=false`.

2. Open http://localhost:5678, create your owner account, then **Import from file** →
   `n8n/workflows/incident-alert.json`.

3. **Email credential** (decision 4: Gmail for local testing, Resend from staging):
   - Open **Email OwenTech** → Credential → **SMTP**.
   - For Gmail: host `smtp.gmail.com`, port `465`, SSL on. The user is your Gmail address, and the password is
     a Gmail **app password** (Google account → Security → App passwords), never your normal password.
   - Later, for Resend: host `smtp.resend.com`, port `465`, user `resend`, and the password is your Resend API
     key.

4. **Publish** (activate) the workflow, then check it is live:

   ```bash
   curl -i -X POST http://localhost:5678/webhook/owentech-incident -H "Content-Type: application/json" -d '{}'
   ```

   `401` means it is live and refusing unsigned requests. A `404` means it isn't published yet, or the
   **Incident webhook** node's Path isn't `owentech-incident`.

   The production URL is `http://localhost:5678/webhook/owentech-incident`, the same
   URL the mock uses. Stop `npm run n8n:mock` first, because both use port 5678.

5. Run `npm run simulate:incident -- --env local --scenario db`, and you should get the email within a few
   seconds.

## Checklist before staging (M10)

- [ ] n8n is hosted (n8n Cloud, or self-hosted on Render) with HTTPS. Staging and production workers refuse to
      start without an `https://` webhook URL and a secret.
- [ ] The secret is a fresh value in **both** places: the host's secret settings (`N8N_WEBHOOK_SHARED_SECRET`)
      and n8n (`OWENTECH_WEBHOOK_SECRET`). n8n Cloud can't set environment variables. There, store the secret
      in a Crypto credential and change the Code node to an HMAC (Crypto) node, then update the repo test.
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
