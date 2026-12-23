/** Next's own page says the same, but adds a second title beside the layout's. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center gap-5 px-4 py-6">
      <h1 className="border-e border-border pe-5 text-heading">404</h1>
      <p>This page could not be found.</p>
    </main>
  );
}
