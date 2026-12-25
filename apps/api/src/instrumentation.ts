/** Next.js calls this once as the server starts. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { closeConnectionsWhenStopping } = await import("@/lib/close-when-stopping");
    closeConnectionsWhenStopping();
  }
}
