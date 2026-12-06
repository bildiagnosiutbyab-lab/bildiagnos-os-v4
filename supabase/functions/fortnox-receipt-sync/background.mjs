// Bounded background engine. The store is a server-side adapter with atomic
// leases, due-time queries and a UNIQUE(workshop_id, job_id, error_code) outbox.
// No UI session or per-receipt consent belongs in this engine.
export async function runBackground({store, processReceipt, readiness, now = Date.now(), limit = 10}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('invalid_batch_size');
  if (!readiness.ready) return {status:'blocked', blockers:readiness.blockers, processed:0};
  const jobs = await store.due(now, limit);
  let processed = 0;
  for (const job of jobs) {
    if (job.historical || !job.snapshotVerified || ['matched_existing','posted','reconciled'].includes(job.status)) continue;
    const lease = await store.claim(job.id, now, now + 60000);
    if (!lease) continue;
    try {
      // An attempted accounting POST is never retried; the underlying worker
      // must first find and verify it by reference and all accounting rows.
      const result = await processReceipt(job);
      await store.finish(job.id, lease, result);
      if (['uncertain','needs_review'].includes(result.status)) await store.alertOnce(job.id, result.reason);
      processed++;
    } catch (error) {
      const code = /^[a-z][a-z0-9_]{0,100}$/.test(error?.message || '') ? error.message : 'receipt_background_failed';
      const attempt = Math.max(0, job.attempts || 0) + 1;
      // Backoff applies only to safe reads. Permanent accounting discrepancies
      // and ambiguous POST results go to exceptions and never loop blindly.
      const transient = !job.attempted_at && ['provider_unavailable','bank_feed_unavailable','fortnox_http_429','fortnox_http_503'].includes(code);
      await store.fail(job.id, lease, {code, attempts:attempt, nextAttemptAt:transient ? now + Math.min(3600000, 30000 * 2 ** Math.min(attempt, 7)) : null});
      await store.alertOnce(job.id, code);
    } finally {
      await store.release(job.id, lease);
    }
  }
  return {status:'completed',processed};
}
