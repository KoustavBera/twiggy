// Browsers cap a single timeout at the maximum signed 32-bit integer.
const maxTimeoutMs = 2_147_483_647;

export function scheduleCooldownEnd(until: number, onEnd: () => void) {
  let timer: ReturnType<typeof setTimeout>;

  function schedule() {
    const delay = Math.max(0, Math.min(until - Date.now(), maxTimeoutMs));
    timer = setTimeout(() => {
      if (Date.now() >= until) onEnd();
      else schedule();
    }, delay);
  }

  schedule();
  return () => clearTimeout(timer);
}
