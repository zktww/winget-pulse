// Shared by the public heartbeat and the dependency-free GitHub watchdog.
// Evaluate at actual observation time, even when a scheduled run arrives late.
const minute = 60_000;
const hour = 60 * minute;

export function monitorTiming(lastSuccess: string | null, consecutiveFailures: number, now: number) {
  const start = Math.floor(now / hour) * hour;
  const last = lastSuccess ? Date.parse(lastSuccess) : NaN;
  const passedThisHour = last >= start && last <= now;
  // Both goals matter: a full pass this UTC hour and no rolling 60-minute gap.
  const needsRecovery = !Number.isFinite(last) || consecutiveFailures > 0 ||
    now - last >= 40 * minute || (!passedThisHour && now - start >= 25 * minute);
  return { passedThisHour, needsRecovery,
    nextPassDueAt: Number.isFinite(last) ? new Date(last + hour).toISOString() : null };
}
