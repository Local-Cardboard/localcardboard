/** Next's own page adds a second title beside the layout's, and has no link to search. */
export default function NotFound() {
  return (
    <main>
      <h1>404</h1>
      <div>
        <p>This page could not be found.</p>
        <p>
          <a href="/">Search for cards</a>
        </p>
      </div>
    </main>
  );
}
