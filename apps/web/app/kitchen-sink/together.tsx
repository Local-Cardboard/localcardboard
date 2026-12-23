"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Logo } from "../../components/ui/logo";
import { ResultTile } from "../../components/ui/result-tile";
import { SearchBar } from "../../components/ui/search-bar";
import { sampleCard } from "../card-details/samples";
import { SampleModal } from "./modals";
import { results } from "./samples";

export function Together() {
  const router = useRouter();
  const card = useSearchParams().get("card");
  const shown = results.find(({ id }) => id === card);
  return (
    <div className="grid grid-cols-1 gap-4">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:gap-8">
        <Logo className="w-48 md:w-64" />
        <div className="min-w-0 grow">
          <SearchBar action="/kitchen-sink" query="lightning" />
        </div>
      </div>
      <div className="flex items-center justify-between gap-4">
        <p className="bg-accent px-2 font-semibold text-content-on-accent">
          {results.length} matches
        </p>
        <p className="text-label text-content-tertiary">Sample shops and prices only</p>
      </div>
      <p className="text-content-secondary">
        2 of 5 shops have reported stock. Stock at the others is unknown.{" "}
        <a href="#together" className="text-content-primary underline underline-offset-4">
          Show 1 match with no matching copies reported
        </a>
      </p>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {results.map(({ id, ...result }) => (
          <ResultTile
            key={id}
            {...result}
            href={sampleCard(id).status === "found" ? `/kitchen-sink?card=${id}` : undefined}
          />
        ))}
      </div>
      {shown && (
        <SampleModal
          key={shown.id}
          card={shown.id}
          onClose={() => {
            if (history.state?.fromResults) history.back();
            else router.replace("/kitchen-sink", { scroll: false });
          }}
        />
      )}
    </div>
  );
}
