// Share the flasher's existing origin-wide lock with read-only CAT. Don't
// queue an operation behind another tab (especially not a live retry).
export const UNCERTAIN_WRITE_STORAGE_KEY = "ft891-flash-uncertain-write";

export function withRadioLock(action) {
  return navigator.locks.request(UNCERTAIN_WRITE_STORAGE_KEY, { ifAvailable: true }, lock => {
    if (!lock) throw new Error("Another tab is using the radio. Leave power and USB connected.");
    return action();
  });
}

// Acquire the same exclusive origin-wide radio lock and return an idempotent
// release callback so a bounded MAIN dry-run session can keep the lock held
// through explicit live-write confirmation without a gap between operations.
export function acquireRadioLock() {
  return new Promise((resolve, reject) => {
    navigator.locks.request(UNCERTAIN_WRITE_STORAGE_KEY, { ifAvailable: true }, lock => {
      if (!lock) {
        reject(new Error("Another tab is using the radio. Leave power and USB connected."));
        return;
      }
      return new Promise(release => {
        let done = false;
        resolve(() => {
          if (done) return;
          done = true;
          release();
        });
      });
    }).catch(reject);
  });
}
