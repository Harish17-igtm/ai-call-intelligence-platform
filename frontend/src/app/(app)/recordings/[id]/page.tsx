"use client";

/**
 * Recording detail and temporary playback (Day 4, C16 -> backend C14).
 *
 * The details come from GET /api/recordings/:id; a recording the user may not see answers 404, exactly
 * like a missing one. Playback asks the server for a short-lived link (POST .../playback-url) and
 * hands it straight to the audio player. The link lives only in this page's memory: it is never
 * stored, logged or shown, and the page never learns where the file is kept.
 */
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, AudioLines, Clock3, FileText } from "lucide-react";
import type { ApiPlayback, ApiRecordingDetail } from "@/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, PageTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { ApiError, describeRequestError } from "@/services/api";
import { formatCallDate, formatFileSize, getRecordingDetail, requestPlaybackUrl } from "@/services/recordings";

const STATUS_BADGES = {
  uploaded: { label: "Uploaded", tone: "green" },
  uploading: { label: "Uploading", tone: "amber" },
  failed: { label: "Upload failed", tone: "red" },
} as const;

function formatDateTime(value: string | null): string {
  if (value === null) return "-";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "-" : date.toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function RecordingDetailPage() {
  const params = useParams<{ id: string }>();
  const recordingId = typeof params.id === "string" ? params.id : "";
  const [recording, setRecording] = useState<ApiRecordingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState("");
  const [playback, setPlayback] = useState<ApiPlayback | null>(null);
  const [playbackBusy, setPlaybackBusy] = useState(false);
  const [playbackError, setPlaybackError] = useState("");
  const requestToken = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError("");
    setPlayback(null);
    setPlaybackError("");
    getRecordingDetail(recordingId)
      .then((detail) => {
        if (!cancelled) setRecording(detail);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setRecording(null);
        // 400 (a malformed id) and 404 (missing, hidden or deleted) look the same to the user.
        if (reason instanceof ApiError && (reason.status === 404 || reason.status === 400)) {
          setNotFound(true);
        } else {
          setError(describeRequestError(reason));
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      requestToken.current += 1;
    };
  }, [recordingId]);

  async function play() {
    const token = (requestToken.current += 1);
    setPlaybackBusy(true);
    setPlaybackError("");
    setPlayback(null);
    try {
      const grant = await requestPlaybackUrl(recordingId);
      if (token === requestToken.current) setPlayback(grant);
    } catch (reason: unknown) {
      if (token === requestToken.current) {
        setPlaybackError(
          reason instanceof ApiError && reason.status === 409
            ? "This recording is not ready for playback."
            : reason instanceof ApiError && reason.status === 404
              ? "This recording is no longer available."
              : describeRequestError(reason),
        );
      }
    } finally {
      if (token === requestToken.current) setPlaybackBusy(false);
    }
  }

  const back = (
    <Link href="/recordings" className="mb-5 inline-flex items-center gap-2 text-sm font-semibold text-brand-700">
      <ArrowLeft size={16} /> Back to recordings
    </Link>
  );

  if (loading) {
    return (
      <>
        {back}
        <LoadingState label="Loading recording" />
      </>
    );
  }
  if (notFound) {
    return (
      <>
        {back}
        <Card>
          <EmptyState title="Recording not found" description="This recording does not exist, or it is not available to you." />
        </Card>
      </>
    );
  }
  if (error !== "" || recording === null) {
    return (
      <>
        {back}
        <ErrorState message={error || "The recording could not be loaded."} />
      </>
    );
  }

  const badge = STATUS_BADGES[recording.uploadStatus];
  const minutes = playback === null ? 0 : Math.max(1, Math.round(playback.expiresInSeconds / 60));

  return (
    <>
      {back}
      <PageTitle
        title={recording.originalFilename}
        description={`${recording.categoryName} · ${recording.productServiceName} · ${formatCallDate(recording.recordingDate)}`}
        action={<Badge tone={badge.tone}>{badge.label}</Badge>}
      />
      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-5">
          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 font-semibold">
              <AudioLines size={18} className="text-brand-700" /> Playback
            </h2>
            {!recording.canPlay ? (
              <p className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-5 text-amber-900">
                This recording was not uploaded successfully, so it cannot be played.
              </p>
            ) : (
              <>
                <p className="mt-1 text-sm text-slate-500">Playback uses a temporary private link that expires after a few minutes.</p>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  <Button type="button" onClick={() => void play()} loading={playbackBusy}>
                    {playback === null ? "Play recording" : "Get a new link"}
                  </Button>
                  {playback !== null && <span className="text-xs text-slate-500">Link valid for about {minutes} minutes</span>}
                </div>
                {playback !== null && (
                  <audio
                    key={playback.expiresAt}
                    controls
                    autoPlay
                    preload="none"
                    src={playback.url}
                    className="mt-4 w-full"
                    onError={() => setPlaybackError("The audio could not be played. The link may have expired: get a new link and try again.")}
                  >
                    Your browser does not support audio playback.
                  </audio>
                )}
                {playbackError !== "" && (
                  <div className="mt-4">
                    <ErrorState message={playbackError} />
                  </div>
                )}
              </>
            )}
          </Card>
          <Card className="p-5 sm:p-6">
            <h2 className="flex items-center gap-2 font-semibold">
              <FileText size={18} className="text-brand-700" /> Call details
            </h2>
            <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-slate-500">Employee</dt>
                <dd className="font-medium">
                  {recording.employee.fullName} <span className="text-slate-500">({recording.employee.employeeCode})</span>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">Customer reference</dt>
                <dd className="font-medium">{recording.customerReference ?? "-"}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Call outcome</dt>
                <dd className="font-medium">{recording.callOutcome ?? "-"}</dd>
              </div>
              <div>
                <dt className="text-slate-500">Description</dt>
                <dd className="font-medium">{recording.description ?? "-"}</dd>
              </div>
            </dl>
          </Card>
        </div>
        <Card className="h-fit p-5">
          <h2 className="flex items-center gap-2 font-semibold">
            <Clock3 size={18} className="text-brand-700" /> Status and file
          </h2>
          <dl className="mt-4 space-y-4 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Upload</dt>
              <dd>
                <Badge tone={badge.tone}>{badge.label}</Badge>
              </dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Uploaded</dt>
              <dd className="font-medium">{formatDateTime(recording.uploadedAt)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Duration</dt>
              <dd className="font-medium">{recording.durationSeconds === null ? "Not available yet" : `${Math.round(recording.durationSeconds)} s`}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Size</dt>
              <dd className="font-medium">{formatFileSize(recording.fileSizeBytes)}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-slate-500">Consent</dt>
              <dd className="font-medium">
                {recording.consentVersion} · {formatDateTime(recording.consentDeclaredAt)}
              </dd>
            </div>
          </dl>
        </Card>
      </div>
    </>
  );
}
