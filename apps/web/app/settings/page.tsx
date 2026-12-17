"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLiveQuery } from "dexie-react-hooks";
import {
  CheckCircle2,
  CloudDownload,
  Database,
  Plug,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Trash2,
  Volume2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, Select } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import {
  clearLocalData,
  listAllSessions,
  listAllSets,
  type SessionRecord,
  type SetRecord,
} from "@/lib/offline/db";
import { getOutboxSummary, resetDeadLettersForRetry, retryOutboxNow } from "@/lib/offline/sync";
import { useSettingsStore } from "@/lib/settings";
import { useI18n } from "@/lib/i18n";
import { apiFetch, ApiError } from "@/lib/api/client";
import { buildWorkoutCompletedEvent } from "@/lib/integration";
import { usePwaStore } from "@/features/pwa/pwaStore";
import { useSpeech } from "@/features/camera/useSpeech";
import { RulesSection } from "@/features/settings/RulesSection";

export default function SettingsPage() {
  const { t, language } = useI18n();
  const prefs = useSettingsStore();
  const pwa = usePwaStore();
  const speech = useSpeech();
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetMessage, setResetMessage] = useState<string | null>(null);
  const [integrationStatus, setIntegrationStatus] = useState<string | null>(null);
  const [integrationPreview, setIntegrationPreview] = useState<string | null>(null);
  const [integrationBusy, setIntegrationBusy] = useState(false);
  const [storageInfo, setStorageInfo] = useState<string | null>(null);

  const outbox = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return null;
    try {
      const summary = await getOutboxSummary();
      return {
        pending: summary.pending,
        error: summary.error,
        dead: summary.dead,
        done: summary.done,
        items: summary.items
          .filter((i) => i.status !== "done")
          .slice(0, 5)
          .map((i) => ({
            id: i.id,
            type: i.type,
            status: i.status,
            attempts: i.attempts,
            lastError: i.lastError,
          })),
      };
    } catch {
      return null;
    }
  }, []);

  const localData = useLiveQuery(async () => {
    if (typeof indexedDB === "undefined") return { sets: [], sessions: [] };
    try {
      const [sets, sessions] = await Promise.all([listAllSets(), listAllSessions()]);
      return { sets, sessions };
    } catch {
      return { sets: [], sessions: [] };
    }
  }, []) as { sets: SetRecord[]; sessions: SessionRecord[] } | undefined;

  useEffect(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);

  useEffect(() => {
    if (typeof navigator !== "undefined" && navigator.storage?.estimate) {
      navigator.storage
        .estimate()
        .then((estimate) => {
          if (estimate.usage !== undefined && estimate.quota) {
            const usedMb = (estimate.usage / (1024 * 1024)).toFixed(1);
            const quotaMb = (estimate.quota / (1024 * 1024)).toFixed(0);
            setStorageInfo(`${usedMb} MB / ${quotaMb} MB`);
          }
        })
        .catch(() => {});
    }
  }, []);

  async function runSync(force: boolean) {
    setSyncing(true);
    setSyncMessage(t("loading"));
    try {
      if (force) await resetDeadLettersForRetry();
      const result = force ? await retryOutboxNow() : await (await import("@/lib/offline/sync")).syncOutbox({ force: true });
      const base =
        result.attempted === 0
          ? t("syncNone")
          : t("syncApplied", { applied: result.applied, duplicate: result.duplicate });
      setSyncMessage(result.message ? `${base} — ${result.message}` : base);
    } catch (error) {
      setSyncMessage(error instanceof Error ? error.message : t("error"));
    } finally {
      setSyncing(false);
    }
  }

  async function onPrepareOffline() {
    await pwa.prepareOffline();
  }

  async function onPreviewIntegration() {
    setIntegrationBusy(true);
    setIntegrationPreview(null);
    try {
      const status = await apiFetch<Record<string, unknown>>("/api/v1/integrations/status");
      setIntegrationStatus(JSON.stringify(status.data));
      const sessions = localData?.sessions ?? [];
      const completed = sessions.find((s) => s.status === "completed") ?? sessions[0];
      if (!completed) {
        setIntegrationPreview("Conclua e salve um treino para gerar uma pré-visualização.");
        return;
      }
      const event = buildWorkoutCompletedEvent(completed, localData?.sets ?? []);
      const preview = await apiFetch<Record<string, unknown>>("/api/v1/integrations/preview", {
        method: "POST",
        body: { event },
      });
      setIntegrationPreview(JSON.stringify(preview.data, null, 2));
    } catch (error) {
      if (error instanceof ApiError) {
        setIntegrationPreview(`${t("integrationUnavailable")} (${error.code}: ${error.message})`);
      } else {
        setIntegrationPreview(t("integrationUnavailable"));
      }
    } finally {
      setIntegrationBusy(false);
    }
  }

  async function onResetData() {
    try {
      await clearLocalData({});
      prefs.resetLocalState();
      setResetMessage(t("resetDone"));
      setConfirmReset(false);
      setTimeout(() => window.location.reload(), 400);
    } catch (error) {
      setResetMessage(error instanceof Error ? error.message : t("error"));
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-bold">{t("settingsTitle")}</h1>
        <p className="text-sm text-muted-foreground">{t("settingsSubtitle")}</p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("languageLabel")}</CardTitle>
        </CardHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("languageLabel")} htmlFor="language">
            <Select
              id="language"
              value={prefs.language}
              onChange={(e) => void prefs.update({ language: e.target.value as "pt-BR" | "en" })}
            >
              <option value="pt-BR">Português (Brasil)</option>
              <option value="en">English</option>
            </Select>
          </Field>
          <Field label={t("themeLabel")} htmlFor="theme">
            <Select
              id="theme"
              value={prefs.theme}
              onChange={(e) =>
                void prefs.update({ theme: e.target.value as "system" | "light" | "dark" })
              }
            >
              <option value="system">{t("themeSystem")}</option>
              <option value="light">{t("themeLight")}</option>
              <option value="dark">{t("themeDark")}</option>
            </Select>
          </Field>
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Volume2 aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("speechLabel")}
          </CardTitle>
          <CardDescription>{t("speechHint")}</CardDescription>
        </CardHeader>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">{t("speechLabel")}</span>
          <Switch
            checked={prefs.speechEnabled}
            onCheckedChange={(v) => void prefs.update({ speechEnabled: v })}
            label={t("speechLabel")}
          />
        </div>
        <Field label={t("voiceLabel")} htmlFor="voice" className="mt-3">
          <Select
            id="voice"
            value={prefs.voiceURI ?? ""}
            onChange={(e) => void prefs.update({ voiceURI: e.target.value || null })}
            disabled={!prefs.speechEnabled}
          >
            <option value="">{t("voiceDefault")}</option>
            {voices.map((voice) => (
              <option key={voice.voiceURI} value={voice.voiceURI}>
                {voice.name} ({voice.lang})
              </option>
            ))}
          </Select>
        </Field>
        <div className="mt-2 flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              prefs.update({ speechEnabled: true }).then(() => speech.speak("Teste de voz", { interrupt: true }));
            }}
            disabled={!speech.supported}
          >
            {language === "en" ? "Test voice" : "Testar voz"}
          </Button>
          {!speech.supported ? (
            <span className="text-xs text-muted-foreground">SpeechSynthesis indisponível</span>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Camera</CardTitle>
        </CardHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("cameraFacingLabel")} htmlFor="default-facing">
            <Select
              id="default-facing"
              value={prefs.defaultFacing}
              onChange={(e) =>
                void prefs.update({ defaultFacing: e.target.value as "user" | "environment" })
              }
            >
              <option value="user">{t("cameraFront")}</option>
              <option value="environment">{t("cameraRear")}</option>
            </Select>
          </Field>
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium">{t("mirrorLabel")}</p>
            <p className="text-xs text-muted-foreground">{t("mirrorHint")}</p>
          </div>
          <Switch
            checked={prefs.mirrorFront}
            onCheckedChange={(v) => void prefs.update({ mirrorFront: v })}
            label={t("mirrorLabel")}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-sm font-medium">{t("diagnosticsLabel")}</p>
          <Switch
            checked={prefs.diagnostics}
            onCheckedChange={(v) => void prefs.update({ diagnostics: v })}
            label={t("diagnosticsLabel")}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <p className="text-sm font-medium">{t("saveCalibrationLabel")}</p>
          <Switch
            checked={prefs.saveCalibration}
            onCheckedChange={(v) => void prefs.update({ saveCalibration: v })}
            label={t("saveCalibrationLabel")}
          />
        </div>
      </Card>

      <RulesSection />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <ShieldCheck aria-hidden="true" className="h-5 w-5 text-success" />
            {t("privacyTitle")}
          </CardTitle>
        </CardHeader>
        <p className="text-sm text-muted-foreground">{t("privacyBody")}</p>
        <p className="mt-2 text-xs text-muted-foreground">{t("signOutNote")}</p>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <RefreshCw aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("syncTitle")}
          </CardTitle>
          <CardDescription>
            {typeof navigator !== "undefined" && navigator.onLine === false
              ? t("syncOfflineNote")
              : "FastAPI /api/v1/sync · deduplicação por operation_id e client_set_id"}
          </CardDescription>
        </CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={outbox && outbox.pending + outbox.error > 0 ? "warning" : "success"}>
            {t("outboxStatus")}: {outbox ? outbox.pending : 0}
          </Badge>
          {outbox && outbox.error > 0 ? (
            <Badge variant="danger">{t("syncErrorNote", { n: outbox.error })}</Badge>
          ) : null}
          {outbox && outbox.dead > 0 ? (
            <Badge variant="danger">{t("syncDeadNote", { n: outbox.dead })}</Badge>
          ) : null}
          {outbox && outbox.done > 0 ? (
            <Badge variant="outline">done: {outbox.done}</Badge>
          ) : null}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => void runSync(false)} disabled={syncing}>
            {t("syncNow")}
          </Button>
          <Button variant="outline" onClick={() => void runSync(true)} disabled={syncing}>
            {t("syncRetry")}
          </Button>
        </div>
        {syncMessage ? (
          <p role="status" className="mt-2 text-xs text-muted-foreground">
            {syncMessage}
          </p>
        ) : null}
        {outbox && outbox.items.length > 0 ? (
          <ul className="mt-3 space-y-1 text-xs text-muted-foreground">
            {outbox.items.map((item) => (
              <li key={item.id}>
                {item.type} · {item.status} · attempts {item.attempts}
                {item.lastError ? ` · ${item.lastError}` : ""}
              </li>
            ))}
          </ul>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CloudDownload aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("offlineTitle")}
          </CardTitle>
          <CardDescription>
            {pwa.offlineReady ? t("offlineReady") : t("offlineNotReady")}
          </CardDescription>
        </CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={pwa.offlineReady ? "success" : "warning"}>
            {pwa.offlineReady ? t("offlineReady") : `${pwa.missing.length} assets`}
          </Badge>
          {pwa.registered ? (
            <Badge variant="outline">
              <CheckCircle2 aria-hidden="true" className="h-3 w-3" /> service worker
            </Badge>
          ) : (
            <Badge variant="warning">service worker off</Badge>
          )}
          {storageInfo ? <Badge variant="outline">{storageInfo}</Badge> : null}
        </div>
        {pwa.missing.length > 0 ? (
          <ul className="mt-2 list-inside list-disc text-xs text-muted-foreground">
            {pwa.missing.slice(0, 6).map((url) => (
              <li key={url}>{url}</li>
            ))}
          </ul>
        ) : null}
        <Button
          className="mt-3"
          variant="outline"
          onClick={() => void onPrepareOffline()}
          disabled={pwa.preparing}
        >
          {pwa.preparing ? t("offlinePreparing") : t("offlinePrepare")}
        </Button>
        <p className="mt-2 text-xs text-muted-foreground">{t("qrNotIncluded")}</p>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Smartphone aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("installTitle")}
          </CardTitle>
        </CardHeader>
        {pwa.canInstall ? (
          <Button onClick={() => void pwa.promptInstall()}>{t("installButton")}</Button>
        ) : null}
        <p className="mt-2 text-sm text-muted-foreground">
          {pwa.isIos ? t("installIosInstructions") : t("installAndroidInstructions")}
        </p>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Plug aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("integrationTitle")}
          </CardTitle>
          <CardDescription>{t("integrationBody")}</CardDescription>
        </CardHeader>
        <Button
          variant="outline"
          onClick={() => void onPreviewIntegration()}
          disabled={integrationBusy}
        >
          {t("integrationPreview")}
        </Button>
        {integrationStatus ? (
          <pre className="mt-3 max-h-32 overflow-auto rounded-lg bg-muted p-2 text-xs">
            {integrationStatus}
          </pre>
        ) : null}
        {integrationPreview ? (
          <pre className="mt-3 max-h-64 overflow-auto rounded-lg bg-muted p-2 text-xs">
            {integrationPreview}
          </pre>
        ) : null}
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Database aria-hidden="true" className="h-5 w-5 text-primary" />
            {t("dataTitle")}
          </CardTitle>
          <CardDescription>
            {localData?.sets.length ?? 0} séries · {localData?.sessions.length ?? 0} sessões locais
          </CardDescription>
        </CardHeader>
        <div className="flex flex-wrap gap-2">
          <Link href="/history">
            <Button variant="outline">{t("exportJson")} / CSV</Button>
          </Link>
          {confirmReset ? (
            <>
              <Button variant="danger" onClick={() => void onResetData()}>
                <Trash2 aria-hidden="true" className="h-4 w-4" />
                {t("confirmDelete")}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmReset(false)}>
                {t("cancel")}
              </Button>
            </>
          ) : (
            <Button variant="outline" onClick={() => setConfirmReset(true)}>
              <Trash2 aria-hidden="true" className="h-4 w-4" />
              {t("resetData")}
            </Button>
          )}
        </div>
        {confirmReset ? (
          <p role="alert" className="mt-2 rounded-lg border border-danger/50 bg-danger/10 p-2 text-xs">
            {t("resetConfirm")}
          </p>
        ) : null}
        {resetMessage ? (
          <p role="status" className="mt-2 text-xs text-success">
            {resetMessage}
          </p>
        ) : null}
      </Card>
    </div>
  );
}
