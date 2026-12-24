/** Next's own page adds a second title beside the layout's, and has no link to search. */
export default function NotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center gap-5 px-4 py-6">
      <h1 className="border-e border-border pe-5 text-heading">404</h1>
      <div>
        <p>This page could not be found.</p>
        <p>
          <a href="/" className="text-content-primary underline underline-offset-4">
            Search for cards
          </a>
        </p>
      </div>
    </main>
  );
}
