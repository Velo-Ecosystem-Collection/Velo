"use client";

import { api } from "@repo/backend/convex/_generated/api";
import { Button } from "@repo/ui/components/ui/button";
import { Card, CardContent, CardHeader } from "@repo/ui/components/ui/card";
import { Input } from "@repo/ui/components/ui/input";
import { Label } from "@repo/ui/components/ui/label";
import { useMutation, useQuery } from "convex/react";
import { useId, useState, type FormEvent } from "react";

import type { Id } from "@repo/backend/convex/_generated/dataModel";

type ContractOpsWarningSettingsProps = {
  projectId: Id<"projects">;
  canManage: boolean;
};

type WarningSettings = {
  thresholdLedgers: number | null;
  revision: number;
};

const MAX_WARNING_THRESHOLD_LEDGERS = 1_000_000;

function ContractOpsWarningSettingsForm({
  projectId,
  settings,
  canManage,
}: ContractOpsWarningSettingsProps & { settings: WarningSettings }) {
  const inputId = useId();
  const descriptionId = `${inputId}-description`;
  const errorId = `${inputId}-error`;
  const [draft, setDraft] = useState(
    settings.thresholdLedgers === null ? "" : String(settings.thresholdLedgers),
  );
  const [error, setError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [pending, setPending] = useState(false);
  const updateSettings = useMutation(api.contract_ops.mutation.updateWarningSettings);

  async function saveThreshold(thresholdLedgers: number | null) {
    if (pending) return;
    setPending(true);
    setError("");
    setFeedback("");
    try {
      await updateSettings({ projectId, thresholdLedgers });
      setDraft(thresholdLedgers === null ? "" : String(thresholdLedgers));
      setFeedback(
        thresholdLedgers === null ? "TTL warnings are disabled." : "TTL warning threshold saved.",
      );
    } catch {
      setError("The threshold could not be saved. Check your project access and try again.");
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!/^(0|[1-9]\d*)$/.test(draft)) {
      setError("Enter a whole number from 0 to 1,000,000 ledgers.");
      setFeedback("");
      return;
    }

    const thresholdLedgers = Number(draft);
    if (
      !Number.isSafeInteger(thresholdLedgers) ||
      thresholdLedgers > MAX_WARNING_THRESHOLD_LEDGERS
    ) {
      setError("Enter a whole number from 0 to 1,000,000 ledgers.");
      setFeedback("");
      return;
    }

    void saveThreshold(thresholdLedgers);
  }

  function handleClear() {
    void saveThreshold(null);
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold">TTL warning threshold</h2>
      </CardHeader>
      <CardContent className="grid gap-3">
        {canManage ? (
          <form
            className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-end"
            onSubmit={handleSubmit}
          >
            <div className="grid gap-2">
              <Label htmlFor={inputId}>Warn when remaining TTL is at or below</Label>
              <Input
                id={inputId}
                type="text"
                inputMode="numeric"
                value={draft}
                disabled={pending}
                onChange={(event) => setDraft(event.target.value)}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? `${descriptionId} ${errorId}` : descriptionId}
              />
              <p id={descriptionId} className="text-sm text-muted-foreground">
                Whole ledger count from 0 to 1,000,000. Current setting:{" "}
                {settings.thresholdLedgers === null
                  ? "disabled"
                  : `${settings.thresholdLedgers.toLocaleString("en")} ledgers`}
                .
              </p>
              {error ? (
                <p id={errorId} className="text-sm text-destructive" role="alert">
                  {error}
                </p>
              ) : null}
            </div>
            <Button type="submit" disabled={pending}>
              {pending ? "Saving…" : "Save threshold"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending || settings.thresholdLedgers === null}
              onClick={handleClear}
            >
              {pending ? "Working…" : "Clear threshold"}
            </Button>
          </form>
        ) : (
          <p className="text-sm text-muted-foreground">
            {settings.thresholdLedgers === null
              ? "TTL warnings are disabled."
              : `Warn when remaining TTL is at or below ${settings.thresholdLedgers.toLocaleString("en")} ledgers.`}
          </p>
        )}
        {pending ? (
          <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
            Saving threshold…
          </p>
        ) : null}
        {feedback ? (
          <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
            {feedback}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

export function ContractOpsWarningSettings({
  projectId,
  canManage,
}: ContractOpsWarningSettingsProps) {
  const settings = useQuery(api.contract_ops.query.getWarningSettings, { projectId });

  if (!settings) {
    return (
      <Card aria-busy="true" aria-label="Loading TTL warning settings">
        <CardHeader>
          <h2 className="text-lg font-semibold">TTL warning threshold</h2>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground" role="status" aria-live="polite">
            Loading saved threshold…
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <ContractOpsWarningSettingsForm
      projectId={projectId}
      settings={settings}
      canManage={canManage}
    />
  );
}
