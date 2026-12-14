
import { useEffect, useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { useAuth } from "@/lib/auth/client";
import { can } from "@mqi/shared";
import { QueueTab } from "./QueueTab";
import { MyAssessments } from "./MyAssessments";
import { onMobile, runningInstalled, useOfflineReadiness } from "@/lib/offline/readiness";
import { spaceAdvice } from "@/lib/photo-limits";
import { useQueue } from "./useQueue";
import { PhotosWaitingBanner } from "./PhotosWaitingBanner";
import { SendPhotosNow } from "./SendPhotosNow";
import { usePhotosWaiting } from "@/lib/offline/photos-waiting";
import { api } from "@/lib/api";
import type { AdminUser } from "@mqi/shared";

type Tab = "start" | "incomplete" | "sync" | "mine";

/**
 * Home is two tabs. "Start" is the front door (new survey, dashboard);
 * "Queue" holds everything that used to crowd the front door — surveys still
 * being filled in (resume them) and finished ones waiting to sync (check
 * their status) — with a count on the tab so it's noticeable without
 * taking over the screen.
 */
export function HomeTabs() {
  const queue = useQueue();
  const { status, user, signOut } = useAuth();
  const [tab, setTab] = useState<Tab>("start");
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  // W111 (A1, A2): photos still on this phone, and the screen that sends them.
  const photosWaiting = usePhotosWaiting();
  const [sending, setSending] = useState(false);

  const [weak, setWeak] = useState(false);
  // "/?tab=sync" (Done screen, weak connection) and "/?tab=incomplete" open straight on that tab;
  // "?tab=queue" (older links) opens Sync Pending.
  useEffect(() => {
    queueMicrotask(() => {
      const params = new URLSearchParams(window.location.search);
      const t = params.get("tab");
      if (t === "sync" || t === "queue") setTab("sync");
      if (t === "incomplete") setTab("incomplete");
      if (t === "mine") setTab("mine");
      if (params.get("weak") === "1") setWeak(true);
    });
  }, []);

  const count = queue.drafts.length + queue.pending.length;
  const needsAttention = queue.pending.some((p) => p.status === "failed" || p.lastError?.kind === "auth" || p.lastError?.kind === "server");
  const badge = (n: number, warn: boolean, label: string) =>
    n > 0 ? (
      <span
        aria-label={`${n} ${label}`}
        className={`min-w-5 h-5 px-1.5 rounded-full text-[11px] font-bold flex items-center justify-center text-white ${warn ? "bg-band-poor" : "bg-brand"}`}
      >
        {n}
      </span>
    ) : null;

  const tabClass = (active: boolean) =>
    `flex-1 min-h-11 rounded-lg px-1 text-[12px] leading-tight text-center font-semibold flex items-center justify-center gap-1 transition-colors ${
      active ? "bg-white text-brand-deep shadow-sm" : "text-ink-soft"
    }`;

  return (
    <>
      {status === "signedIn" && user ? (
        <div className="flex items-center justify-between gap-3 mb-3 text-[12px] text-ink-soft">
          <span className="truncate">
            Signed in as <span className="font-semibold text-ink">{user.name}</span>
          </span>
          <button type="button" onClick={() => setConfirmSignOut(true)} className="shrink-0 font-semibold text-brand-deep underline">
            Sign out
          </button>
        </div>
      ) : null}

      <div role="tablist" aria-label="Home" className="flex gap-1 rounded-xl bg-border/60 p-1 mb-5">
        <button type="button" role="tab" aria-selected={tab === "start"} onClick={() => setTab("start")} className={tabClass(tab === "start")}>
          Start
        </button>
        <button type="button" role="tab" aria-selected={tab === "incomplete"} onClick={() => setTab("incomplete")} className={tabClass(tab === "incomplete")}>
          Incomplete
          {badge(queue.drafts.length, false, "incomplete")}
        </button>
        <button type="button" role="tab" aria-selected={tab === "sync"} onClick={() => setTab("sync")} className={tabClass(tab === "sync")}>
          Sync Pending
          {badge(queue.pending.length, needsAttention || queue.pending.some((p) => p.lastError), "waiting to sync")}
        </button>
        {/* W54: what this user has submitted, loaded from the server. */}
        <button type="button" role="tab" aria-selected={tab === "mine"} onClick={() => setTab("mine")} className={tabClass(tab === "mine")}>
          My assessments
        </button>
      </div>

      {tab === "start" ? (
        <div className="flex-1 flex flex-col">
          <div className="flex-[0.4]" />
          <div className="h-16 w-16 rounded-2xl bg-white border border-border flex items-center justify-center p-2 mb-5">
            <Image
              src="/tcf-logo.png"
              alt="The Citizens Foundation logo"
              width={48}
              height={48}
              style={{ objectFit: "contain" }}
              priority
            />
          </div>
          <h1 className="text-[26px] mb-1.5 text-brand-deep">MQI survey</h1>
          <p className="text-sm text-ink-soft leading-relaxed mb-7">
            TCF Repair &amp; Maintenance Programme — score a campus against the Maintenance Quality Index, on site, in
            one session.
          </p>
          {/* v2: hidden for roles that cannot submit (permission matrix); the server refuses them anyway. */}
          {!user || can(user.role, "survey") ? (
            <Link
              href="/survey/find-school"
              className="w-full min-h-11 rounded-xl px-5 py-3 text-sm font-semibold text-center bg-brand text-white"
            >
              Start new survey
            </Link>
          ) : null}
          <Link
            href="/dashboard"
            className="w-full min-h-11 rounded-xl px-5 py-3 text-sm font-semibold text-center bg-transparent text-brand-deep border border-border mt-2.5"
          >
            View dashboard
          </Link>
          {user?.role === "ADMIN" ? (
            <Link
              href="/admin"
              className="w-full min-h-11 rounded-xl px-5 py-3 text-sm font-semibold text-center bg-transparent text-brand-deep border border-border mt-2.5 inline-flex items-center justify-center gap-2"
            >
              Manage users
              <PendingRequests />
            </Link>
          ) : null}
          {/* R&M Budget (Build 1): a separate site, linked for Cost Managers and Admins only. */}
          {/* W133: Zonal and Regional Operations open the shortlist review there. */}
          {user && (can(user.role, "budget") || can(user.role, "opsReview")) && import.meta.env.VITE_BUDGET_URL ? (
            <a
              href={import.meta.env.VITE_BUDGET_URL}
              target="_blank"
              rel="noopener"
              className="w-full min-h-11 rounded-xl px-5 py-3 text-sm font-semibold text-center bg-transparent text-brand-deep border border-border mt-2.5"
            >
              {can(user.role, "budget") ? "Open R&M Budget" : "Open the R&M shortlist review"}
            </a>
          ) : user?.role === "REVIEWER" ? (
            // W91: Reviewers will use the budget later; until it is designed for them it shows as under construction (no link, no data).
            <div
              aria-disabled="true"
              className="w-full min-h-11 rounded-xl px-5 py-3 text-sm text-center border border-dashed border-border text-ink-soft mt-2.5"
            >
              <span className="font-semibold">R&amp;M Budget</span> · under construction
            </div>
          ) : null}
          <OfflineReadyLine />
          <PhotosWaitingBanner count={photosWaiting} onSend={() => setSending(true)} />
          {queue.pending.length > 0 ? (
            // v2 (W29): a standing reminder until every submitted survey has reached the server.
            <button
              type="button"
              onClick={() => setTab("sync")}
              className="mt-4 w-full rounded-xl border border-band-poor bg-band-poor-tint px-3.5 py-3 text-left text-[12.5px] leading-snug text-band-poor"
            >
              <span className="font-semibold">
                {queue.pending.length} submitted survey{queue.pending.length === 1 ? "" : "s"} still to upload.
              </span>{" "}
              Connect to good Wi-Fi so it reaches the MQI record — open Sync Pending.
            </button>
          ) : null}
          {queue.drafts.length > 0 ? (
            <button type="button" onClick={() => setTab("incomplete")} className="mt-3 text-[12.5px] text-ink-soft underline self-center">
              {queue.drafts.length} incomplete survey{queue.drafts.length === 1 ? "" : "s"} — open
            </button>
          ) : null}
          <div className="flex-1" />
        </div>
      ) : tab === "mine" ? (
        <div className="pb-8">
          <MyAssessments />
        </div>
      ) : (
        <div className="pb-8">
          {tab === "sync" ? (
            <div className="-mt-4 mb-4">
              <PhotosWaitingBanner count={photosWaiting} onSend={() => setSending(true)} />
            </div>
          ) : null}
          <QueueTab {...queue} show={tab === "incomplete" ? "drafts" : "pending"} weakConnection={tab === "sync" && weak} />
        </div>
      )}

      <ConfirmDialog
        open={confirmSignOut}
        title="Sign out?"
        message={
          photosWaiting > 0
            ? `${photosWaiting} ${photosWaiting === 1 ? "photo has" : "photos have"} not been sent yet. They stay on this phone and are sent after you sign in again on this phone. Better: send them first (Send photos now on Home). Never uninstall MQI or clear its data while photos are waiting.`
            : count > 0
              ? `You have ${count} survey${count === 1 ? "" : "s"} in the queue. Drafts stay on this phone, and finished surveys will sync after you sign in again — nothing is lost.`
              : "You'll need to sign in again, online, before using the app on this phone."
        }
        confirmLabel="Sign out"
        onConfirm={() => {
          setConfirmSignOut(false);
          void signOut();
        }}
        onCancel={() => setConfirmSignOut(false)}
      />
      {sending ? <SendPhotosNow onClose={() => setSending(false)} /> : null}
    </>
  );
}

/** v2 (W31): whether this phone can do a survey with no signal yet. */
function OfflineReadyLine() {
  const r = useOfflineReadiness();
  if (!r) return null;
  const ready = r.app && r.schools > 0;
  return (
    <p
      role="status"
      className={`mt-3 text-center text-[12px] leading-snug ${ready ? "text-brand-deep" : "text-band-poor"}`}
    >
      {ready
        ? `✓ Ready to work offline (${r.schools.toLocaleString()} campuses saved on this phone)`
        : "Preparing offline use… stay connected for a moment before going to a site with no signal."}
      {/* W53: a browser tab keeps its own copy of the app's data, apart from the installed app. */}
      {onMobile() && !runningInstalled() ? (
        <span role="alert" className="block mt-1 font-semibold text-band-poor">
          You are using MQI in a browser tab. Surveys saved here stay in this browser only and do not show in the installed MQI app (or the other way round). Always open MQI from its app icon.
        </span>
      ) : null}
      {/* W49: the two storage conditions that can cost unsent photos. */}
      {/* W67: the same wording as in a survey (lib/photo-limits.ts). */}
      {spaceAdvice(r.freeMb) ? (
        <span role="alert" className="block mt-1 font-semibold text-band-poor">
          {spaceAdvice(r.freeMb)!.text}
        </span>
      ) : null}
      {r.persisted === false ? (
        <span className="block mt-1 text-ink-soft">
          Open MQI from its installed app icon, and never clear Chrome's site data while surveys are under Incomplete or Sync Pending.
        </span>
      ) : null}
    </p>
  );
}

/**
 * W75: new account requests waiting for an administrator, as a red number on Manage users.
 * Read when Home opens with signal; nothing shows offline or when there are none.
 */
function PendingRequests() {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    api<{ users: AdminUser[] }>("admin.users.list")
      .then((r) => alive && setN(r.users.filter((u) => u.status === "PENDING").length))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (!n) return null;
  return (
    <span aria-label={`${n} new account request${n === 1 ? "" : "s"}`} data-testid="pending-requests" className="min-w-5 h-5 px-1.5 rounded-full bg-band-poor text-white text-[11px] font-bold inline-flex items-center justify-center">
      {n}
    </span>
  );
}
