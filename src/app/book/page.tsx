
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase/server";
import BookMembersClient from "./BookMembersClient";

function isFutureDate(value: string | null) {
  if (!value) return false;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) && ts > Date.now();
}

export default async function BookPage() {
  const supabase = await supabaseServer();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Logged out users go to single booking
  if (!user) {
    redirect("/book/single");
  }

  // Load user profile
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select(
      "is_admin,role,membership_plan,membership_status,membership_expires_at,membership_paused_until"
    )
    .eq("id", user.id)
    .single();

  if (profileError || !profile) {
    redirect("/profile");
  }

  const role = String(profile.role ?? "").toLowerCase();

  // Admin and affiliate bypass
  if (profile.is_admin || role === "affiliate") {
    return <BookMembersClient />;
  }

  // Respect membership pauses
  const pausedUntil = profile.membership_paused_until ?? null;

  if (isFutureDate(pausedUntil)) {
    redirect("/profile");
  }

  // Check membership eligibility
  const status = String(
    profile.membership_status ?? "inactive"
  ).toLowerCase();

  const membershipPlan = String(
    profile.membership_plan ?? ""
  ).toLowerCase();

  const membershipExpiry = profile.membership_expires_at ?? null;

  const hasFutureExpiry = isFutureDate(membershipExpiry);

  const notExpired =
    !membershipExpiry || hasFutureExpiry;

  const hasMembershipAccess =
    (
      ["active", "trialing", "cancellation_requested"].includes(status)
      && notExpired
    ) ||
    (
      ["cancelled", "canceled"].includes(status)
      && hasFutureExpiry
    ) ||
    (
      membershipPlan === "pass7"
      && hasFutureExpiry
    );

  // Check package credit eligibility
  const { data: packages, error: packageError } = await supabase
    .from("package_credits")
    .select("id,plan,remaining_sessions,status,expires_at")
    .eq("user_id", user.id)
    .eq("status", "active")
    .in("plan", ["pack5", "pack10"])
    .gt("remaining_sessions", 0);

  if (packageError) {
    console.error("Package eligibility error:", packageError);
  }

  const hasPackageAccess =
    !packageError &&
    (packages ?? []).some((pkg) => {
      return (
        pkg.remaining_sessions > 0 &&
        (
          !pkg.expires_at ||
          isFutureDate(pkg.expires_at)
        )
      );
    });

  // Valid unlimited membership
  if (hasMembershipAccess) {
    return (
      <BookMembersClient
        membershipExpiresAt={
          hasFutureExpiry ? membershipExpiry : null
        }
      />
    );
  }

  // Valid package credits
  if (hasPackageAccess) {
    return <BookMembersClient />;
  }

  // Do not redirect paying package holders to checkout
  // if their credits could not be loaded
  if (packageError) {
    redirect("/profile");
  }

  // No valid membership or package
  redirect("/book/single");
}
