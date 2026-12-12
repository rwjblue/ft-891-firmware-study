// Share the flasher's existing origin-wide lock with read-only CAT. Don't
// queue an operation behind another tab (especially not a live retry).
export const UNCERTAIN_WRITE_STORAGE_KEY = "ft891-flash-uncertain-write";

export function withRadioLock(action) {
  return navigator.locks.request(UNCERTAIN_WRITE_STORAGE_KEY, { ifAvailable: true }, lock => {
    if (!lock) throw new Error("Another tab is using the radio. Leave power and USB connected.");
    return action();
  });
}
