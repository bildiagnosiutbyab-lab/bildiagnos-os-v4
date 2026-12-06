# Receipt automation: preparation, not activated

2026-12-06. This branch is a draft. It does NOT turn on posting, install a
scheduler, change production schema, or claim end-to-end bank reconciliation.
The published frontend remains the read-only version in PR #9.

## Historical protection

Existing receipts remain excluded. Detailed financial evidence is kept in the
private operational tracker and is intentionally omitted from this repository.

## Prepared engine and tests

`accounting.mjs` reuses the guarded draft posting logic: integer öre, 25% VAT,
rounding separate from VAT, durable reservation before POST, no blind write
retry after uncertainty. `background.mjs` adds bounded batches, leases,
safe-read backoff, silent successes, exception outbox contract and historical
exclusion. `settlement.mjs` checks authentic bank/provider evidence, exact
references, complete payout membership, per-receipt amounts and gross/fee/net.
Date/amount coincidence cannot reconcile. Refunds/adjustments require review.

Run offline (no production writes):

    node --test scripts/test-receipt-background.mjs scripts/test-receipt-sync.mjs
    node scripts/test-receipt-auto-sync.cjs

These are deterministic unit tests with memory adapters. They do not prove a
database lease, provider connection, scheduler or notification delivery works.

## Concrete activation blockers

1. No programmatic bank-event feed is connected. The Fortnox bookkeeping API
   and reading vouchers are insufficient evidence of bank receipt. The public
   bank-process webhooks concern company formation orders, not bank movements.
2. No Zettle Finance API authorization has been verified. Need READ:FINANCE
   and purchase/payment references, complete payout pagination and fees.
3. Native Zettle export ownership is not verified; earlier configuration saves
   failed. Exactly one system must own sales/VAT and one must own payouts/fees.
4. Production has no payments.accounting_snapshot. Current queue reads the
   latest quote, which is not an immutable receipt. Replace only receipt
   capture with a server-computed immutable itemized breakdown matching the
   printed receipt, without modifying invoice/calendar behavior. Do not reuse
   the unapproved broad migration without a new review and backup.
5. Persist bank identities, payout membership, settlement and outbox atomically
   with unique constraints, RLS and server-only ingestion. Client-provided
   `verified` flags MUST NOT be trusted. The prepared pure matcher does not
   implement authentication or durable storage.
6. Connect the background engine to a server endpoint with protected scheduler
   authentication, transactional leases, exception delivery and monitoring.
   There is no running unattended scheduler in this draft.

## Final activation procedure

Finish and test every adapter before asking for the ONE production approval.
Use authenticated provider/bank connections; never collect secrets in chat.
Take and verify backup; prepare only additive SQL and explain its exact scope.
Do not silently re-enable the closed PR #8 or deploy over concurrent calendar
work. Use an isolated receipt change and verify the actual Pages pin.

Dry-run real new receipts through bank/provider feeds, refunds, repeated feed
pages, grouped settlements, timeouts, concurrent runners, alert delivery and
provider outage recovery. Verify durable uniqueness using independent database
sessions. A pending transfer is not an error until the provider-specific SLA.

After all checks pass, ask once to activate only receipts created AFTER an
explicit recorded cutoff. Leave ALL existing payments excluded, including
pending historical jobs. Store the approval and cutoff on the server. Subsequent
receipts run under that authorization without per-receipt prompts. Only errors
or discrepancies enter the deduplicated notification outbox. The kill switch
must stop new writes while retaining queues and evidence.

Until those gates pass, do not request production activation or describe the
system as fully automatic. No migration or destructive SQL has been run here.

## Official API references inspected

- https://api.fortnox.se/apidocs
- https://developer.zettle.com/docs/api
- https://developer.zettle.com/docs/api/finance/overview

The bank-feed integration route and permissions must be established before a
production endpoint is selected; do not invent an undocumented Fortnox route.
