
"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { createBrowserClient } from "@supabase/ssr";

type Profile = {
  id: string;
  is_admin: boolean | null;
  role: string | null;
  membership_status: string | null;
  membership_expires_at: string | null;
};

export default function MembersGatePage() {
  const router = useRouter();

  useEffect(() => {
    const supabase = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
    );

    (async () => {
      // 1) Must be logged in
      const { data: sessionData } = await supabase.auth.getSession();
      const session = sessionData.session;

      if (!session?.user) {
        router.replace("/pricing-membership-and-packages");
        return;
      }

      // 2) Load profile
      const { data: profile, error } = await supabase
        .from("profiles")
        .select("id,is_admin,role,membership_status,membership_expires_at")
        .eq("id", session.user.id)
        .single<Profile>();

      if (error || !profile) {
        router.replace("/pricing-membership-and-packages");
        return;
      }

      const role = String(profile.role ?? "").toLowerCase();
      const status = String(
        profile.membership_status ?? ""
      ).toLowerCase();

      const now = Date.now();

      // 3) Admin bypass
      if (profile.is_admin) {
        router.replace("/book");
        return;
      }

      // 4) Affiliate bypass
      if (role === "affiliate") {
        router.replace("/book");
        return;
      }

      // 5) Check membership eligibility
      const expiry = profile.membership_expires_at
        ? new Date(profile.membership_expires_at).getTime()
        : null;

      const notExpired = expiry === null || expiry > now;
      const hasFutureExpiry = expiry !== null && expiry > now;

      const hasValidMembership =
        (
          ["active", "trialing", "cancellation_requested"].includes(status)
          && notExpired
        ) ||
        (
          ["cancelled", "canceled", "pass7"].includes(status)
          && hasFutureExpiry
        );

      if (hasValidMembership) {
        router.replace("/book");
        return;
      }

      // 6) Check package credits
      const { data: packages, error: packageError } = await supabase
        .from("package_credits")
        .select("id,plan,remaining_sessions,status,expires_at")
        .eq("user_id", session.user.id)
        .eq("status", "active")
        .in("plan", ["pack5", "pack10"])
        .gt("remaining_sessions", 0);

      if (packageError) {
        console.error("Error checking package credits:", packageError);
      }

      const hasValidPackage =
        !packageError &&
        (packages ?? []).some((pkg) => {
          const packageNotExpired =
            !pkg.expires_at ||
            new Date(pkg.expires_at).getTime() > now;

          return (
            pkg.remaining_sessions > 0 &&
            packageNotExpired
          );
        });

      // 7) Allow package holders to book
      if (hasValidPackage) {
        router.replace("/book");
        return;
      }

      // 8) No eligible membership or package
      router.replace("/pricing-membership-and-packages");
    })();
  }, [router]);

  return (
    <div className="min-h-screen bg-emerald-950 text-white flex items-center justify-center">
      <div className="text-white/80">Loading…</div>
    </div>
  );
}
