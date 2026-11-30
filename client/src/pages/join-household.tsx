import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "wouter";
import { PageContainer } from "@/components/layout/page-container";
import { setGuestChoice, switchPerson, type Me } from "@/lib/account-copy";
import { useHouseholdMembersCopy, type HouseholdMembersCopyKey } from "@/lib/household-members-copy";

const joinErrors = ["invalid", "own", "in_household", "has_members"] as const;

/** /join/:token, an invite link: a signed-in account joins that household; a guest signs in first and comes back here. */
export default function JoinHousehold() {
  const t = useHouseholdMembersCopy();
  const { token = "" } = useParams<{ token: string }>();
  const me = useQuery<Me>({ queryKey: ["/api/auth/me"] }).data;
  const [status, setStatus] = useState<"" | "busy" | HouseholdMembersCopyKey>("");
  const join = async () => {
    setStatus("busy");
    try {
      const response = await fetch("/api/household/join", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      if (response.ok) return switchPerson("/");
      const { error } = await response.json().catch(() => ({}));
      setStatus(joinErrors.includes(error) ? error : response.status === 400 ? "invalid" : "failed");
    } catch { setStatus("failed"); }
  };
  if (!me) return null;
  return (
    <PageContainer>
      <section className="card mx-auto mt-6 max-w-lg p-5" aria-labelledby="join-title" data-testid="page-join-household">
        <h1 id="join-title" className="text-xl font-semibold text-foreground">{t("joinTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("joinIntro")}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t("joinNote")}</p>
        {me.email
          ? <button type="button" disabled={status === "busy"} onClick={join} className="btn btn-primary mt-4" data-testid="button-join-household">{t(status === "busy" ? "joining" : "join")}</button>
          // Reopens the sign-in screen on this page; signing in comes back to it (sign-in.tsx).
          : <button type="button" onClick={() => { setGuestChoice(false); window.location.reload(); }} className="btn btn-primary mt-4" data-testid="button-join-sign-in">{t("joinSignIn")}</button>}
        <p role="status" aria-live="polite" className="mt-3 text-sm font-medium text-destructive" data-testid="join-message">
          {status && status !== "busy" ? t(status) : ""}
        </p>
      </section>
    </PageContainer>
  );
}
