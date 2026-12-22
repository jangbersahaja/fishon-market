"use client";

import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  canSubmit,
  errorKey,
  formatLongDate,
  newIdempotencyKey,
  viewFor,
  visibleBlockers,
  type DeletionOverviewDTO,
} from "@/lib/account-deletion/ui";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/**
 * Self-service account deletion for anglers and guests.
 *
 *   preview -> email a code -> enter the code and type DELETE -> request sent
 *
 * After the request the screen shows the scheduled date and a Cancel button
 * (the same screen is what the user sees whenever they come back). All state
 * lives on the server; this component only reads it and calls the API.
 */
export function DeleteAccountFlow() {
  const t = useTranslations("account.deletion");
  const locale = useLocale();

  const [overview, setOverview] = useState<DeletionOverviewDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);

  const [step, setStep] = useState<"preview" | "code">("preview");
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  // One key per attempt: a retry after a network error reuses it, so the
  // server answers with the original result instead of creating a second one.
  const keyRef = useRef<string>("");
  if (!keyRef.current) keyRef.current = newIdempotencyKey();

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/account/deletion", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      setOverview((await res.json()) as DeletionOverviewDTO);
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const showError = (body: unknown) => {
    const code = (body as { code?: unknown } | null)?.code;
    setErrorCode(errorKey(code));
  };

  async function sendCode() {
    setSending(true);
    setErrorCode(null);
    try {
      const res = await fetch("/api/account/deletion/code", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) return showError(body);
      setCodeSent(true);
      toast.success(t("code.sent"));
    } catch {
      setErrorCode("generic");
    } finally {
      setSending(false);
    }
  }

  async function submit() {
    setSubmitting(true);
    setErrorCode(null);
    try {
      const res = await fetch("/api/account/deletion", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": keyRef.current,
        },
        body: JSON.stringify({
          code: code.trim(),
          confirmation,
          reason: reason.trim() || undefined,
          source: "WEB",
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) return showError(body);

      keyRef.current = newIdempotencyKey(); // a later request is a new attempt
      setCode("");
      setConfirmation("");
      setReason("");
      setCodeSent(false);
      setStep("preview");
      toast.success(t("status.requested"));
      await load();
    } catch {
      // Network failure: keep the same key so a retry cannot double-submit.
      setErrorCode("generic");
    } finally {
      setSubmitting(false);
    }
  }

  async function cancel() {
    setCancelling(true);
    setErrorCode(null);
    try {
      const res = await fetch("/api/account/deletion/cancel", { method: "POST" });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        showError(body);
        await load(); // the state may have changed (e.g. purge started)
        return;
      }
      toast.success(t("status.cancelled"));
      await load();
    } catch {
      setErrorCode("generic");
    } finally {
      setCancelling(false);
    }
  }

  if (loading) {
    return (
      <p className="text-sm text-gray-500" role="status">
        {t("loading")}
      </p>
    );
  }
  if (loadFailed || !overview) {
    return (
      <p className="text-sm text-red-600" role="alert">
        {t("loadError")}
      </p>
    );
  }

  const view = viewFor(overview);
  const days = overview.gracePeriodDays;
  const scheduled = overview.request
    ? formatLongDate(overview.request.scheduledFor, locale)
    : "";

  const errorBox = errorCode ? (
    <p className="text-sm text-red-600" role="alert">
      {t(`errors.${errorCode}`)}
    </p>
  ) : null;

  // ---- Not eligible / nothing to do -----------------------------------------
  if (view === "unavailable") {
    return (
      <Card>
        <CardContent className="pt-6 text-sm text-gray-700">
          {t("unavailable")}
        </CardContent>
      </Card>
    );
  }

  // ---- The worker holds the request: read-only --------------------------------
  if (view === "processing") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("status.processingTitle")}</CardTitle>
          <CardDescription>{t("status.processingBody")}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  // ---- Request open: show the date and let the user cancel --------------------
  if (view === "waiting" && overview.request) {
    const onHold = overview.request.status === "AWAITING_RESOLUTION";
    const blockers = visibleBlockers(overview.request.blockers?.codes);
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            {onHold ? t("status.awaitingTitle") : t("status.waitingTitle")}
          </CardTitle>
          <CardDescription>
            {onHold
              ? t("status.awaitingBody", { date: scheduled })
              : t("status.pendingBody", { date: scheduled })}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {onHold && blockers.length > 0 && (
            <ul className="pl-5 space-y-1 text-sm text-gray-700 list-disc">
              {blockers.map((c) => (
                <li key={c}>{t(`blockers.${c}`)}</li>
              ))}
            </ul>
          )}
          <p className="text-sm text-gray-600">{t("preview.pausedBody")}</p>
          {errorBox}
          <Button
            variant="outline"
            onClick={cancel}
            disabled={cancelling}
            aria-busy={cancelling}
          >
            {cancelling ? t("status.cancelling") : t("status.cancel")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // ---- Step 1: what will happen ------------------------------------------------
  if (step === "preview") {
    const open = visibleBlockers(overview.outstanding.codes);
    return (
      <Card>
        <CardHeader>
          <CardTitle>{t("preview.heading")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <section>
            <h2 className="font-semibold text-gray-900">
              {t("preview.graceHeading")}
            </h2>
            <p className="mt-1 text-sm text-gray-700">
              {t("preview.graceBody", { days })}
            </p>
            <p className="mt-2 text-sm text-gray-700">
              {t("preview.waitBody", { days })}
            </p>
            <p className="mt-2 text-sm text-gray-700">
              {t("preview.pausedBody")}
            </p>
          </section>

          {open.length > 0 && (
            <section className="p-4 border rounded-md border-amber-200 bg-amber-50">
              <h2 className="font-semibold text-amber-900">
                {t("preview.outstandingHeading")}
              </h2>
              <ul className="pl-5 mt-1 space-y-1 text-sm list-disc text-amber-900">
                {open.map((c) => (
                  <li key={c}>{t(`blockers.${c}`)}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-amber-800">
                {t("preview.outstandingHelp")}
              </p>
            </section>
          )}

          <section>
            <h2 className="font-semibold text-gray-900">
              {t("preview.deletesHeading")}
            </h2>
            <ul className="pl-5 mt-1 space-y-1 text-sm text-gray-700 list-disc">
              {overview.deletes.map((d) => (
                <li key={d}>{t(`deletes.${d}`)}</li>
              ))}
            </ul>
          </section>

          <section>
            <h2 className="font-semibold text-gray-900">
              {t("preview.retainsHeading")}
            </h2>
            <ul className="pl-5 mt-1 space-y-1 text-sm text-gray-700 list-disc">
              {overview.retains.map((r) => (
                <li key={r.item}>
                  {t(`retains.${r.item}`)}.{" "}
                  <span className="text-gray-500">
                    {t(`reasons.${r.reason}`, {
                      days: overview.messageRetentionDays ?? 0,
                    })}
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <Button
            variant="destructive"
            onClick={() => {
              setErrorCode(null);
              setStep("code");
            }}
          >
            {t("start")}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // ---- Step 2: confirm with an emailed code ------------------------------------
  const ready = canSubmit(code, confirmation);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("code.heading")}</CardTitle>
        <CardDescription>{t("code.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div>
          <Button variant="outline" onClick={sendCode} disabled={sending}>
            {sending
              ? t("code.sending")
              : codeSent
                ? t("code.resend")
                : t("code.send")}
          </Button>
          {codeSent && (
            <p className="mt-2 text-sm text-gray-600" role="status">
              {t("code.sent")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="deletion-code">{t("code.label")}</Label>
          <Input
            id="deletion-code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            className="max-w-[12rem] tracking-widest"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="deletion-confirm">{t("code.confirmLabel")}</Label>
          <Input
            id="deletion-confirm"
            autoComplete="off"
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            className="max-w-[12rem]"
            aria-describedby="deletion-confirm-help"
          />
          <p id="deletion-confirm-help" className="text-xs text-gray-500">
            {t("code.confirmHelp")}
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="deletion-reason">{t("code.reasonLabel")}</Label>
          <Input
            id="deletion-reason"
            maxLength={500}
            placeholder={t("code.reasonPlaceholder")}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>

        {errorBox}

        <div className="flex flex-wrap gap-3">
          <Button
            variant="destructive"
            onClick={submit}
            disabled={!ready || submitting}
            aria-busy={submitting}
          >
            {submitting ? t("code.submitting") : t("code.submit")}
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setErrorCode(null);
              setStep("preview");
            }}
            disabled={submitting}
          >
            {t("code.back")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
