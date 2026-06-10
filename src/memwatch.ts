import { logError, logInfo, logWarn } from './output';

import type { WSClient } from './api';

// Self-instrumentation for the OOM family of incidents (2026-06: twice,
// 200–300GB attributed to a VSCode process in Activity Monitor while
// per-process stats were unreadable). Every minute, log the extension
// host's own memory plus WS traffic accounting to the ycode output
// channel. If the host balloons again, the channel names the event
// types and byte volume that did it — the forensic that was missing
// both times.
//
// Thresholds are deliberately loud: an extension host past ~1.5GB RSS
// is already abnormal; past 4GB it is the incident.

const SAMPLE_INTERVAL_MS = 60_000;
const WARN_RSS = 1.5 * 1024 ** 3;
const ERROR_RSS = 4 * 1024 ** 3;
const WARN_MSGS_PER_SAMPLE = 10_000;

export function startMemWatch(ws: WSClient): { dispose(): void } {
  const timer = setInterval(() => {
    const m = process.memoryUsage();
    const stats = ws.drainStats();
    const mb = (n: number): number => Math.round(n / 1048576);
    const topTypes = [...stats.counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([k, v]) => `${k}=${v}`)
      .join(' ');
    const line =
      `extension-host rss=${mb(m.rss)}MB heap=${mb(m.heapUsed)}/${mb(m.heapTotal)}MB ` +
      `external=${mb(m.external)}MB | ws msgs=${stats.msgs} bytes=${mb(stats.bytes)}MB ` +
      `reconnects=${stats.reconnects}${topTypes ? ` | ${topTypes}` : ''}`;

    if (m.rss > ERROR_RSS) {
      logError(`memwatch: HOST BALLOONING — ${line}`);
    } else if (m.rss > WARN_RSS || stats.msgs > WARN_MSGS_PER_SAMPLE) {
      logWarn(`memwatch: ${line}`);
    } else if (stats.msgs > 0) {
      logInfo(`memwatch: ${line}`);
    }
    // Quiet when idle and healthy — no log spam for a dormant window.
  }, SAMPLE_INTERVAL_MS);

  return { dispose: (): void => clearInterval(timer) };
}
