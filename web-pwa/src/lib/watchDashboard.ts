// Keep at most one request in flight for each stream and pause hidden tabs.
export function watchDashboard(update: (signal: AbortSignal) => Promise<number>) {
  let controller: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  async function run() {
    if (controller || stopped || document.hidden) return;
    clearTimeout(timer);
    const request = new AbortController();
    controller = request;
    let delay = 30_000;
    try {
      delay = await update(request.signal);
    } finally {
      controller = undefined;
      if (!stopped && !document.hidden) timer = setTimeout(run, delay);
    }
  }
  const wake = () => { if (!document.hidden) void run(); };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", wake);
  wake();
  return () => {
    stopped = true;
    controller?.abort();
    clearTimeout(timer);
    document.removeEventListener("visibilitychange", wake);
    window.removeEventListener("online", wake);
  };
}
