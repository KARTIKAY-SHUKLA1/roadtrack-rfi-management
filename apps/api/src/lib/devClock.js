// Development clock (ARCHITECTURE §15, deviation C10, BR-63; DEC-35): lets a
// demo move "now" forward so the 30-day and 48-hour rules can be shown live.
// - Only created outside production (server.js) and its route is only
//   mounted when it exists; production uses the real clock, full stop.
// - It only moves FORWARD: facts and status history must never go back in
//   time (an RFI's history refuses an earlier change, DB17).
// - Sessions (JWT expiry) keep real time; only command and report "now"
//   follow this clock.

/**
 * @param {{ realNow?: () => number }} [options] injectable real clock (tests)
 */
export function createDevClock({ realNow = Date.now } = {}) {
  let offsetMs = 0;
  return {
    /** The command clock: real time plus the offset. */
    now: () => new Date(realNow() + offsetMs),
    get offsetMs() {
      return offsetMs;
    },
    /**
     * Moves the clock to `target` (a Date). Refuses to go backwards.
     * @returns {boolean} false when target is earlier than the current clock time
     */
    setTo(target) {
      const next = target.getTime() - realNow();
      if (next < offsetMs) return false;
      offsetMs = next;
      return true;
    },
  };
}
