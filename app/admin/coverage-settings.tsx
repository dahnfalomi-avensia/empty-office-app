"use client";

import { useState } from "react";
import type { FormEvent } from "react";
import type { NetworkScope } from "../../lib/scanner.ts";

const exampleScope: NetworkScope = { adapter: "Wi-Fi", subnet: "192.168.0.0/24", reference: "192.168.0.1" };

export function CoverageSettings({ coverage, disabled, onSave }: {
  coverage: NetworkScope[];
  disabled: boolean;
  onSave: (coverage: NetworkScope[]) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ scope: NetworkScope; index?: number }>();

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft) return;
    const replacement = draft.index === undefined
      ? [...coverage, draft.scope]
      : coverage.map((scope, index) => index === draft.index ? draft.scope : scope);
    if (await onSave(replacement)) setDraft(undefined);
  }

  return (
    <details className="coverage-settings">
      <summary>Scan coverage</summary>
      <p className="note">Add only networks this PC can reach directly. Each subnet needs its own reference IP.</p>
      <ul className="coverage-list">
        {coverage.map((scope, index) => (
          <li key={`${scope.adapter}|${scope.subnet}`}>
            <span><strong>{scope.subnet}</strong><small>{scope.adapter} · Reference {scope.reference}</small></span>
            <div>
              <button type="button" className="button-secondary" disabled={disabled || !!draft}
                aria-label={`Edit subnet ${scope.subnet}`} onClick={() => setDraft({ scope, index })}>Edit</button>
              <button type="button" className="button-secondary" disabled={disabled || !!draft}
                aria-label={`Remove subnet ${scope.subnet}`}
                onClick={() => void onSave(coverage.filter((_, item) => item !== index))}>Remove</button>
            </div>
          </li>
        ))}
      </ul>
      {draft ? (
        <form className="device-edit-form" onSubmit={save}>
          <div className="coverage-fields">
            <label>Windows interface
              <input required value={draft.scope.adapter} disabled={disabled}
                onChange={(event) => setDraft({ ...draft, scope: { ...draft.scope, adapter: event.target.value } })} />
            </label>
            <label>Subnet (CIDR)
              <input required value={draft.scope.subnet} disabled={disabled}
                onChange={(event) => setDraft({ ...draft, scope: { ...draft.scope, subnet: event.target.value } })} />
            </label>
            <label>Reference IP
              <input required value={draft.scope.reference} disabled={disabled}
                onChange={(event) => setDraft({ ...draft, scope: { ...draft.scope, reference: event.target.value } })} />
            </label>
          </div>
          <div className="admin-actions">
            <button type="submit" disabled={disabled}>Save subnet</button>
            <button type="button" className="button-secondary" disabled={disabled} onClick={() => setDraft(undefined)}>Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" className="button-secondary" disabled={disabled}
          onClick={() => setDraft({ scope: { ...(coverage[0] ?? exampleScope) } })}>Add subnet</button>
      )}
    </details>
  );
}
