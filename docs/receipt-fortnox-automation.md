# Swish / Zettle receipts — implementation and activation

Status on 2026-12-06: implemented on `fix/receipt-fortnox-automation-20261206`, tested offline; not activated or deployed. No production payment or Fortnox voucher was created or changed.

## Findings from the live deployment

GitHub Pages is built from commit `3e1dd782fcc1063a13cd9a7a090d380140c5d09c`, pinned by `.github/workflows/deploy-recovery.yml` on main. Editing main's React sources alone does not change the live application. The feature branch starts at that deployed commit.

The existing payment handler makes separate payment, invoice, order and history writes. Its client-side duplicate query is vulnerable to simultaneous submissions. The live queue trigger reads the most recent quote rather than preserving the receipt's lines/VAT. The live receipt functions are read-only; no receipt posting worker exists. The audit has a hardcoded October/November date window and inspects the first 150 vouchers while discarding its prioritized candidates.

Read-only database inventory: 27 receipt jobs, 2 `matched_existing`, 25 `pending_review`; 5 pending jobs report missing quote/VAT. Configuration: Swish 1930, card clearing 1510, sales 3001, VAT 2611, rounding 3740, series A. `validated_at` is null and automatic posting is false. These values have not been independently validated in Fortnox.

## Implemented behavior

- `confirm_commercial_payment` locks the order and commits payment, immutable receipt snapshot, receipt queue, invoice/order status and history as one transaction, respecting user RLS. A trigger also serializes legacy direct inserts. Failed operations roll back together.
- Snapshot amounts derive from current services and parts, including fixed charges and normalized 25% VAT. The database checks the amount and rounds to whole kronor separately from VAT. Reprints use the snapshot. Historical payments remain unchanged.
- The authenticated receipt worker verifies workshop administrator membership, production company, accounting configuration, fiscal year, active accounts and voucher series. A linked/local invoice or any Fortnox invoice job blocks direct sale posting, avoiding a second revenue/VAT entry.
- The worker scans all voucher details for the payment date ±3 days, handles pagination/year boundaries, and fails closed if the bounded scan cannot complete. Only the exact `BOS-PAY-<payment UUID>` reference and complete accounting rows can automatically reconcile a voucher. Same-amount candidates block for review.
- A compare-and-set database reservation precedes the external POST. Timeout, invalid response, crash or failed database save leaves the reservation intact. Future runs read Fortnox and reconcile; they never blindly repost. There is no automatic reset of uncertain jobs.
- Card sales use the configured clearing account, not the bank account. Card posting additionally requires `zettle_sales_source='bildiagnos'`. The default `unverified` and `external` modes block sale creation because an existing Zettle integration may already post aggregated revenue/VAT.
- Client invokes the worker after a successful payment. An unavailable worker leaves the committed receipt and queue intact. The UI offers a read-only receipt check. This version does not install a background scheduler: queue recovery requires an authenticated worker invocation.
- The audit uses receipt dates, Stockholm local time, actual fiscal year boundaries and configured debit accounts. It prioritizes identified candidates and reports incomplete scans.

## Validation

`npm run test:receipts`: 23 tests cover PostgreSQL execution in PGlite, atomic rollback after an injected history failure, immutable snapshots, duplicate submissions, missing VAT, invalid amounts, whole-krona rounding in both directions, Swish/card account choice, the DPF 5600+1400=7000 example, New Year/timezone boundaries, complete pagination, inactive accounts, configuration gates, concurrent worker reservation, existing vouchers, network timeouts, failed saves, invoice overlap, Zettle source ownership, and client behavior during Fortnox outages.

Existing payment-rounding, invoice-bookkeeping, invoice-document, invoice-email and order-creation regression scripts pass. `npm run build` passes. These are offline/mocked API tests, not a Fortnox sandbox end-to-end or a real bank reconciliation. PGlite serializes database requests; worker concurrency is tested against an atomic mock reservation, not two PostgreSQL network sessions.

## Remaining live verification / rollout

1. Sign in to Bildiagnos/Fortnox. Confirm whether Zettle's existing integration posts sales, payouts and/or fees, using its integration settings and actual vouchers. The user believes it is connected and authorized checking it. Current browser session is signed out of Bildiagnos.
2. Verify the configured accounts and series in the actual fiscal year. Do not equate an active account with a correct accounting mapping. Leave automatic posting off during validation.
3. Deploy the migration and Edge Function after verification; publish the tested application by updating the pinned deployment commit. A merge to the recovered branch alone does not publish it.
4. Exercise preview with actual receipts and a Fortnox sandbox before enabling production writes. Obtain trustworthy original receipt evidence for historical jobs without snapshots; do not reconstruct their VAT from a mutable quote or today's order.
5. If Zettle already posts sales, reconcile those records and payouts instead of enabling a second sales publisher. If Bildiagnos is to own card sales, explicitly record that selection only after disabling/verifying the overlapping sales path.
6. Implement and validate the payout/bank evidence ingestion appropriate to that connection. A card payout may combine several payments and fees; gross sale, fee and net deposit must balance against a unique provider payout/bank reference. Swish bank evidence is also required to assert bank reconciliation. This implementation deliberately never sets `bank_reconciled_at` just because a voucher exists.
7. Configure an authenticated scheduled queue runner for unattended recovery before calling the integration fully automatic. No background credentials or schedules were created in this change.

Do not mark this task finished until live integration ownership, original receipt evidence, bank/payout matching, sandbox verification and rollout have been completed. Do not enable posting merely because unit tests pass.
