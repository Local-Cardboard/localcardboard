import { Preview } from "../components/Preview";
import { fixture } from "../components/examples";

export default function Page() {
  return (
    <>
      <h1>Suggestion fixture</h1>
      <Preview reply={fixture} />
    </>
  );
}
