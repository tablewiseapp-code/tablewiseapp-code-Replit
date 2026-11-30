import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";
import { switchPerson } from "@/lib/account-copy";
import { useHouseholdMembersCopy, type HouseholdMembersCopyKey } from "@/lib/household-members-copy";

export type Household = { members: { id: string; email: string; name: string | null; creator: boolean }[]; you: string | null; creator: boolean };
const post = (url: string, method = "POST") => fetch(url, { method, headers: { "Content-Type": "application/json" }, body: method === "POST" ? "{}" : undefined });

/** Basic Settings → Household members: who shares this household; the creator invites and removes, a member leaves. */
export function HouseholdMembers() {
  const t = useHouseholdMembersCopy();
  const { data } = useQuery<Household>({ queryKey: ["/api/household"] });
  const [link, setLink] = useState("");
  const [status, setStatus] = useState<"" | "busy" | HouseholdMembersCopyKey>("");
  if (!data) return null;
  const busy = status === "busy";
  const run = async (action: () => Promise<Response>, after: () => unknown) => {
    setStatus("busy");
    try {
      const response = await action();
      if (!response.ok) throw new Error();
      setStatus("");
      await after();
    } catch { setStatus("failed"); }
  };
  const makeLink = async () => {
    setStatus("busy");
    try {
      const response = await post("/api/household/invites");
      if (!response.ok) throw new Error();
      setLink(`${window.location.origin}/join/${(await response.json()).token}`);
      setStatus("");
    } catch { setStatus("inviteFailed"); }
  };
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(link); setStatus("copied"); } catch { /* the link stays on screen to copy by hand */ }
  };
  const sendLink = async () => {
    try { await navigator.share({ url: link }); } catch (error) { if ((error as Error)?.name !== "AbortError") await copyLink(); }
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/household"] });

  if (!data.you) return (
    <section className="card mt-5 p-4" aria-labelledby="household-members-title" data-testid="section-household-members">
      <h2 id="household-members-title" className="text-base font-semibold text-foreground">{t("title")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("guest")}</p>
    </section>
  );
  return (
    <section className="card mt-5 p-4" aria-labelledby="household-members-title" data-testid="section-household-members">
      <h2 id="household-members-title" className="text-base font-semibold text-foreground">{t("title")}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{t("intro")}</p>
      <ul className="mt-3 divide-y hairline">
        {data.members.map(member => {
          const label = member.name || member.email;
          return (
            <li key={member.id} className="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2" data-testid={`household-member-${member.id}`}>
              <div className="min-w-0">
                <p className="break-all text-sm font-medium text-foreground">{label}{member.id === data.you ? ` (${t("you")})` : ""}</p>
                {member.creator && <p className="text-xs text-muted-foreground">{t("creator")}</p>}
              </div>
              {data.creator && member.id !== data.you && (
                <button type="button" disabled={busy} className="btn btn-text" data-testid={`button-remove-member-${member.id}`}
                  onClick={() => window.confirm(t("removeConfirm", { name: label })) && run(() => post(`/api/household/members/${member.id}`, "DELETE"), refresh)}>
                  {t("remove")}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <div className="mt-3 flex flex-wrap gap-2">
        {data.creator
          ? <button type="button" disabled={busy} onClick={makeLink} className="btn btn-secondary" data-testid="button-invite">{t(busy ? "inviting" : "invite")}</button>
          : <button type="button" disabled={busy} className="btn btn-secondary" data-testid="button-leave-household"
              onClick={() => window.confirm(t("leaveConfirm")) && run(() => post("/api/household/leave"), () => switchPerson("/settings"))}>{t("leave")}</button>}
      </div>
      {link && (
        <div className="mt-3 rounded-lg bg-muted p-3" data-testid="invite-link">
          <p className="text-sm text-muted-foreground">{t("inviteReady")}</p>
          <p className="mt-2 break-all text-sm font-medium text-foreground" dir="ltr">{link}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {typeof navigator.share === "function" && <button type="button" onClick={sendLink} className="btn btn-secondary">{t("share")}</button>}
            <button type="button" onClick={copyLink} className="btn btn-secondary" data-testid="button-copy-invite">{t("copy")}</button>
          </div>
        </div>
      )}
      <p role="status" aria-live="polite" className={`mt-2 text-sm ${status === "copied" ? "text-muted-foreground" : "font-medium text-destructive"}`}>
        {status && status !== "busy" ? t(status) : ""}
      </p>
    </section>
  );
}
