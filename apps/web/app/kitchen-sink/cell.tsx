import type { ReactNode } from "react";
import type { ComponentMeta } from "../../components/ui/component-meta";

export function Component({ meta, children }: { meta: ComponentMeta; children: ReactNode }) {
  const { component, whenNotToUse, limits } = meta;
  return (
    <div className="grid grid-cols-1 gap-4 border-t border-border py-6">
      <div className="grid gap-1 text-label text-content-secondary">
        <h3 className="text-heading text-content-primary">{component}</h3>
        {whenNotToUse.map(({ when, why, instead }) => (
          <p key={when}>
            {when}? Use <code>{instead}</code>. {why}
          </p>
        ))}
        {limits?.maxLabelChars && <p>Labels: up to {limits.maxLabelChars} characters.</p>}
        {limits?.maxPerView && (
          <p>
            {limits.maxPerView.prop}=&quot;{limits.maxPerView.value}&quot;: up to{" "}
            {limits.maxPerView.max} per page.
          </p>
        )}
      </div>
      {children}
    </div>
  );
}

export function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 content-start gap-3">
      <p className="text-label text-content-tertiary">{label}</p>
      {children}
    </div>
  );
}
