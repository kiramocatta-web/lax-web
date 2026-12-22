import { NextResponse } from "next/server";
import Stripe from "stripe";
import { Resend } from "resend";
import { affiliateCodeUsedEmail } from "@/lib/email/templates/affiliateCodeUsed"; 
import { renderTemplate } from "@/lib/email/templates/renderTemplate"; 
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendBookingEmail } from "@/lib/email/sendBookingEmail";
import { sendAdminBookingNotification } from "@/lib/email/sendAdminBookingNotification";
import { sendMembershipEmail } from "@/lib/email/sendMembershipEmail";
import { sendAdminPurchaseEmail } from "@/lib/email/sendAdminPurchaseEmail";
import { giftEmail } from "@/lib/email/templates/giftEmail";


export const runtime = "nodejs";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
const resend = new Resend(process.env.RESEND_API_KEY);

function addDaysISO(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString();
}

function unixToISO(value: number | null | undefined) {
  if (!value || Number.isNaN(value)) return null;
  return new Date(value * 1000).toISOString();
}

function normalizeEmail(email: string | null | undefined) {
  return String(email ?? "").trim().toLowerCase() || null;
}

function makeClaimToken() {
  return crypto.randomUUID().replaceAll("-", "");
}

function mapSubStatus(
  status: Stripe.Subscription.Status | string | null | undefined
) {
  if (!status) return "inactive";

  switch (status) {
    case "active":
      return "active";
    case "trialing":
      return "trialing";
    case "past_due":
      return "past_due";
    case "canceled":
      return "cancelled";
    case "unpaid":
      return "unpaid";
    case "incomplete":
      return "incomplete";
    case "incomplete_expired":
      return "incomplete_expired";
    case "paused":
      return "paused";
    default:
      return "inactive";
  }
}

function getSubscriptionCurrentPeriodEndISO(sub: Stripe.Subscription | null) {
  if (!sub) return null;
  return unixToISO((sub as any).current_period_end);
}

function formatAmount(
  amount: number | null | undefined,
  currency?: string | null
) {
  if (amount == null) return "—";
  const dollars = amount / 100;
  const code = (currency || "AUD").toUpperCase();
  return `${code} $${dollars.toFixed(2)}`;
}

function minutesToTimeString(startMinute: number) {
  const hh = String(Math.floor(startMinute / 60)).padStart(2, "0");
  const mm = String(startMinute % 60).padStart(2, "0");
  return `${hh}:${mm}:00`;
}

function addMinutesToTimeString(startMinute: number, duration: number) {
  return minutesToTimeString(startMinute + duration);
}

function getBookingStartDateTime(bookingDate: string, startTime: string) {
  return new Date(`${bookingDate}T${startTime}`);
}

async function sendAdminBookingEmail(session: Stripe.Checkout.Session) {
  const notifyTo = process.env.BOOKING_NOTIFICATION_EMAIL;
  const fromEmail = process.env.RESEND_FROM_EMAIL;

  if (!notifyTo || !fromEmail) {
    console.warn("Missing BOOKING_NOTIFICATION_EMAIL or RESEND_FROM_EMAIL");
    return;
  }

  const metadata = (session.metadata ?? {}) as Record<string, string>;

  const customerEmail = normalizeEmail(
  session.customer_details?.email ||
    session.customer_email ||
    metadata.customer_email ||
    null
);

const customerName =
  session.customer_details?.name ||
  metadata.customer_name ||
  metadata.full_name ||
  null;

const customerPhone =
  session.customer_details?.phone ||
  metadata.customer_phone ||
  null;

  

  const bookingDate = metadata.booking_date || metadata.date || "—";
  const startTime =
    metadata.start_time ||
    (metadata.start_minute
      ? minutesToTimeString(Number(metadata.start_minute))
      : "—");
  const duration = metadata.duration_minutes || metadata.duration || "—";
  const endTime =
    metadata.end_time ||
    (metadata.start_minute && metadata.duration_minutes
      ? addMinutesToTimeString(
          Number(metadata.start_minute),
          Number(metadata.duration_minutes)
        )
      : "—");
  const peopleCount = metadata.people_count || "—";
  const bookingType = metadata.booking_type || metadata.plan || session.mode || "—";

  const amountText = formatAmount(session.amount_total, session.currency);

  const subject =
    metadata.booking_date || startTime !== "—"
      ? `New booking made – ${bookingDate} ${startTime}`
      : `New checkout completed – Lax N Lounge`;

  try {
    await resend.emails.send({
      from: fromEmail,
      to: notifyTo,
      subject,
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6;">
          <h2>New booking / checkout completed</h2>
          <p><strong>Name:</strong> ${customerName}</p>
          <p><strong>Email:</strong> ${customerEmail}</p>
          <p><strong>Date:</strong> ${bookingDate}</p>
          <p><strong>Start time:</strong> ${startTime}</p>
          <p><strong>End time:</strong> ${endTime}</p>
          <p><strong>Duration:</strong> ${duration}</p>
          <p><strong>People:</strong> ${peopleCount}</p>
          <p><strong>Type:</strong> ${bookingType}</p>
          <p><strong>Amount:</strong> ${amountText}</p>
          <p><strong>Stripe session ID:</strong> ${session.id}</p>
          <hr />
          <p style="color:#666;">Sent automatically from Lax N Lounge webhook.</p>
        </div>
      `,
    });
  } catch (err) {
    console.error("Failed to send admin booking email:", err);
  }
}

async function applyAffiliateCredit(
  affiliateUserId: string,
  peopleCount: number,
  affiliateCode?: string | null
) {
  const earnedCents = peopleCount * 500;

  const { data: aff, error: affErr } = await supabaseAdmin
    .from("affiliates")
    .select("used_count,credit_cents,code")
    .eq("user_id", affiliateUserId)
    .single();

  if (affErr || !aff) {
  console.warn("No affiliates row found, continuing with profiles only:", affErr);
}

 const used = Number(aff?.used_count ?? 0);
const credit = Number(aff?.credit_cents ?? 0);

  const newUsedCount = used + 1;
  const newCreditCents = credit + earnedCents;

  if (aff) {
  const { error: updateAffiliateErr } = await supabaseAdmin
    .from("affiliates")
    .update({
      used_count: newUsedCount,
      credit_cents: newCreditCents,
    })
    .eq("user_id", affiliateUserId);

  if (updateAffiliateErr) {
    console.error("affiliate credit update failed:", updateAffiliateErr);
  }
}

  const { data: profile, error: profileErr } = await supabaseAdmin
    .from("profiles")
    .select("email,full_name,first_name,affiliate_code_used_count,affiliate_credit_cents")
    .eq("id", affiliateUserId)
    .single();

  if (profileErr || !profile) {
    console.error("affiliate profile lookup failed:", profileErr);
    return;
  }

  const newProfileUsedCount =
    Number(profile.affiliate_code_used_count ?? 0) + 1;

  const newProfileCreditCents =
    Number(profile.affiliate_credit_cents ?? 0) + earnedCents;

  const { error: updateProfileErr } = await supabaseAdmin
    .from("profiles")
    .update({
      affiliate_code_used_count: newProfileUsedCount,
      affiliate_credit_cents: newProfileCreditCents,
    })
    .eq("id", affiliateUserId);

  if (updateProfileErr) {
    console.error("affiliate profile credit update failed:", updateProfileErr);
    return;
  }

  if (!profile.email) {
    console.warn("affiliate email missing, skipping affiliate email");
    return;
  }

  const firstName =
    profile.first_name ||
    profile.full_name?.split(" ")[0] ||
    "Legend";

  const html = renderTemplate(affiliateCodeUsedEmail, {
    first_name: firstName,
    affiliate_code: affiliateCode || aff?.code || "Your code",
    credit_amount: `$${(earnedCents / 100).toFixed(2)}`,
    used_count: newUsedCount,
    total_credit: `$${(newCreditCents / 100).toFixed(2)}`,
  });

  try {
    await resend.emails.send({
      from: process.env.RESEND_FROM_EMAIL!,
      to: profile.email,
      subject: "Your affiliate code was used!",
      html,
    });
  } catch (emailErr) {
    console.error("affiliate code used email failed:", emailErr);
  }
}

async function syncProfileFromSubscription(
  sub: Stripe.Subscription,
  customerId?: string | null
) {
  const currentPeriodEnd = getSubscriptionCurrentPeriodEndISO(sub);

  const payload = {
    membership_status: mapSubStatus(sub.status),
    stripe_current_period_end: currentPeriodEnd,
    stripe_subscription_id: sub.id,
    ...(customerId ? { stripe_customer_id: customerId } : {}),
  };

  let matched = false;

  if (customerId) {
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .update(payload)
      .eq("stripe_customer_id", customerId)
      .select("id");

    if (error) {
      console.error("sync by customer_id failed:", error);
      throw new Error(error.message);
    }

    if (data && data.length > 0) matched = true;
  }

  if (!matched) {
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .update(payload)
      .eq("stripe_subscription_id", sub.id)
      .select("id");

    if (error) {
      console.error("sync by subscription_id failed:", error);
      throw new Error(error.message);
    }

    if (data && data.length > 0) matched = true;
  }

  if (!matched) {
    console.warn("No profile matched subscription sync", {
      subscription_id: sub.id,
      customer_id: customerId ?? null,
    });
  }
}

async function updateProfileByStripeIds(
  stripeCustomerId: string | null,
  stripeSubscriptionId: string | null,
  payload: Record<string, any>
) {
  let matched = false;

  if (stripeCustomerId) {
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .update(payload)
      .eq("stripe_customer_id", stripeCustomerId)
      .select("id");

    if (error) throw new Error(error.message);
    if (data && data.length > 0) matched = true;
  }

  if (!matched && stripeSubscriptionId) {
    const { data, error } = await supabaseAdmin
      .from("profiles")
      .update(payload)
      .eq("stripe_subscription_id", stripeSubscriptionId)
      .select("id");

    if (error) throw new Error(error.message);
    if (data && data.length > 0) matched = true;
  }

  if (!matched) {
    console.warn("No profile matched updateProfileByStripeIds", {
      stripeCustomerId,
      stripeSubscriptionId,
    });
  }
}

async function handleSingleBookingCheckout(session: Stripe.Checkout.Session) {
  const md = session.metadata ?? {};

  if (String(md.booking_type ?? "").toLowerCase() !== "single") return false;

  const booking_date = md.booking_date;
  const start_minute = Number(md.start_minute);
  const duration_minutes = Number(md.duration_minutes);
  const people_count = Number(md.people_count ?? "1");
  const user_id = md.user_id?.trim() || null;
  const rescheduleBookingId = Number(md.reschedule_booking_id ?? "0") || null;

  const customerEmail = normalizeEmail(
    session.customer_details?.email ||
      session.customer_email ||
      md.customer_email ||
      null
  );

  const customerName =
    session.customer_details?.name || md.customer_name || md.full_name || null;

  const customerPhone =
    session.customer_details?.phone || md.customer_phone || null;

  if (
    !booking_date ||
    !Number.isFinite(start_minute) ||
    !Number.isFinite(duration_minutes)
  ) {
    throw new Error("Missing booking metadata for single booking.");
  }

  if (!customerPhone) {
    throw new Error("Customer phone missing from checkout.");
  }

  const start_time = md.start_time || minutesToTimeString(start_minute);
  const end_time =
    md.end_time || addMinutesToTimeString(start_minute, duration_minutes);

  const { data: existing, error: existingErr } = await supabaseAdmin
    .from("bookings")
    .select("id")
    .eq("stripe_checkout_session_id", session.id)
    .maybeSingle();

  if (existingErr) {
    throw new Error(existingErr.message);
  }

  if (existing) return false;

  const insertPayload = {
    booking_type: "single",
    status: "confirmed",
    booking_date,
    start_time,
    end_time,
    duration_minutes,
    people_count,
    customer_email: customerEmail,
    customer_name: customerName,
    customer_phone: customerPhone,
    user_id,
    stripe_checkout_session_id: session.id,
    stripe_payment_intent_id:
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : session.payment_intent?.id ?? null,
    total_amount_cents: session.amount_total ?? null,
    rescheduled_from_booking_id: rescheduleBookingId || null,
  };

  const { data: inserted, error: insertErr } = await supabaseAdmin
    .from("bookings")
    .insert(insertPayload)
    .select("id")
    .single();

  if (insertErr) {
    throw new Error(insertErr.message);
  }

  console.log("SINGLE BOOKING INSERTED:", inserted.id);

  try {
    const simpleAdminEmail = await resend.emails.send({
      from:
        process.env.RESEND_FROM_EMAIL ||
        "LAX N LOUNGE <bookings@laxnlounge.com.au>",
      to:
        process.env.BOOKING_NOTIFICATION_EMAIL ||
        process.env.LAX_ADMIN_EMAIL ||
        "admin@laxnlounge.com.au",
      subject: `URGENT New single booking #${inserted.id}`,
      text: `
New single booking made.

Booking ID: ${inserted.id}
Date: ${booking_date}
Time: ${start_time} - ${end_time}
Duration: ${duration_minutes} minutes
People: ${people_count}
Email: ${customerEmail ?? "N/A"}
Phone: ${customerPhone ?? "N/A"}
Name: ${customerName ?? "N/A"}
Total: ${
        session.amount_total != null
          ? `$${(session.amount_total / 100).toFixed(2)}`
          : "N/A"
      }
      `,
    });

    console.log("SIMPLE SINGLE ADMIN EMAIL SENT:", simpleAdminEmail);
  } catch (e) {
    console.error("SIMPLE SINGLE ADMIN EMAIL FAILED:", e);
  }

  try {
    if (customerEmail) {
      await sendBookingEmail({
        to: customerEmail,
        bookingDate: booking_date,
        startTime: start_time,
        endTime: end_time,
        peopleCount: people_count,
      });
    }
  } catch (e) {
    console.warn("sendBookingEmail failed:", e);
  }

  try {
    await sendAdminBookingNotification({
      bookingId: inserted.id,
      bookingDate: booking_date,
      startTime: start_time,
      endTime: end_time,
      peopleCount: people_count,
      customerEmail,
      customerPhone,
      totalAmountCents: session.amount_total ?? null,
      rescheduled: Boolean(rescheduleBookingId),
    });
  } catch (e) {
    console.warn("sendAdminBookingNotification failed:", e);
  }

  return true;
}

export async function POST(req: Request) {
  try {
    const stripeSignature = req.headers.get("stripe-signature");
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!stripeSignature || !webhookSecret) {
      return NextResponse.json(
        { error: "Missing stripe signature or webhook secret" },
        { status: 400 }
      );
    }

    const rawBody = await req.text();

    let event: Stripe.Event;

    try {
      event = stripe.webhooks.constructEvent(
        rawBody,
        stripeSignature,
        webhookSecret
      );
    } catch (err: any) {
      console.error("Webhook signature verification failed:", err?.message);
      return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
    }

    if (event.type === "checkout.session.completed") {
      const session = event.data.object as Stripe.Checkout.Session;

      const userId = String(session.metadata?.user_id ?? "").trim() || null;
      const plan = String(session.metadata?.plan ?? "").trim() || null;
      const affiliateUserId =
        String(session.metadata?.affiliate_user_id ?? "").trim() || null;

      const expanded = await stripe.checkout.sessions.retrieve(session.id, {
        expand: ["customer", "subscription", "payment_intent"],
      });

      // Finalise casual bookings before any generic purchase notifications.
      const isSingleBooking =
        expanded.mode === "payment" &&
        String(expanded.metadata?.booking_type ?? "").toLowerCase() === "single";

      if (isSingleBooking) {
        try {
          const newlyInserted = await handleSingleBookingCheckout(expanded);

          // A replay of a session we already saved must not award affiliate credit again.
          if (newlyInserted && affiliateUserId) {
            await applyAffiliateCredit(
              affiliateUserId,
              Number(expanded.metadata?.people_count ?? 1),
              expanded.metadata?.discount_code ||
                expanded.metadata?.affiliate_code ||
                null
            );
          }

          return NextResponse.json({ received: true });
        } catch (singleErr: any) {
          console.error("single booking webhook finalisation failed:", singleErr);
          return NextResponse.json(
            { error: singleErr?.message || "Single booking finalisation failed" },
            { status: 500 }
          );
        }
      }

      const customerId =
        typeof expanded.customer === "string"
          ? expanded.customer
          : expanded.customer?.id ?? null;

      const customerEmail =
        expanded.customer_details?.email ||
        expanded.customer_email ||
        null;

        const flow = String(expanded.metadata?.flow ?? "").trim();

        const customerName = expanded.customer_details?.name || null;
const customerPhone = expanded.customer_details?.phone || null;

await sendAdminPurchaseEmail({
  name: customerName,
  email: customerEmail,
  phone: customerPhone,
  plan,
  amount:
    typeof expanded.amount_total === "number"
      ? `$${(expanded.amount_total / 100).toFixed(2)}`
      : null,
  stripeCustomerId: customerId,
  stripeSubscriptionId:
    typeof expanded.subscription === "string"
      ? expanded.subscription
      : expanded.subscription?.id ?? null,
});

if (flow === "package_gift") {
  const giftPlan = String(expanded.metadata?.plan ?? "").trim();
  const recipientEmail = normalizeEmail(expanded.metadata?.recipient_email);
  const recipientName = String(expanded.metadata?.recipient_name ?? "").trim();
  const giftMessage = String(expanded.metadata?.gift_message ?? "").trim();

  if (!recipientEmail) {
    return NextResponse.json(
      { error: "Gift recipient email missing." },
      { status: 400 }
    );
  }

  const totalSessions =
    giftPlan === "pack5" ? 5 : giftPlan === "pack10" ? 10 : null;

  const claimToken = makeClaimToken();

  const { error: giftErr } = await supabaseAdmin.from("package_gifts").insert({
    recipient_email: recipientEmail,
    recipient_name: recipientName || null,
    gift_message: giftMessage || null,
    plan: giftPlan,
    total_sessions: totalSessions,
    remaining_sessions: totalSessions,
    claim_token: claimToken,
    stripe_checkout_session_id: expanded.id,
    status: "unclaimed",
  });

  if (giftErr) {
    console.error("gift insert failed:", giftErr);
    return NextResponse.json({ error: "Gift insert failed" }, { status: 500 });
  }

  const siteUrl = (
    process.env.NEXT_PUBLIC_SITE_URL || "https://www.laxnlounge.com.au"
  ).trim();

  const claimUrl = `${siteUrl}/gift/claim?token=${claimToken}`;

  const giftPlanLabel =
    giftPlan === "pack5"
      ? "a 5 Pack"
      : giftPlan === "pack10"
        ? "a 10 Pack"
        : giftPlan === "monthly"
          ? "Monthly Unlimited"
          : giftPlan === "pass7"
            ? "a 7-Day Pass"
            : "a Recovery Package";

  const html = renderTemplate(giftEmail, {
    CLAIM_URL: claimUrl,
    gift_plan_label: giftPlanLabel,
    gift_message: giftMessage || "No message included — just good recovery vibes.",
  });

  await resend.emails.send({
    from: process.env.RESEND_FROM_EMAIL!,
    to: recipientEmail,
    subject: "Someone gifted you recovery 🎁",
    html,
  });

  return NextResponse.json({ received: true });
}

      if (userId && expanded.mode === "subscription") {
        let subscription: Stripe.Subscription | null = null;

        if (typeof expanded.subscription === "string") {
          subscription = await stripe.subscriptions.retrieve(expanded.subscription);
        } else if (
          expanded.subscription &&
          !("deleted" in expanded.subscription)
        ) {
          subscription = expanded.subscription as Stripe.Subscription;
        }

        const subscriptionId = subscription?.id ?? null;
        const subStatus = subscription?.status ?? null;
        const currentPeriodEnd = getSubscriptionCurrentPeriodEndISO(subscription);

        const { error } = await supabaseAdmin
          .from("profiles")
          .update({
            stripe_customer_id: customerId,
            stripe_subscription_id: subscriptionId,
            membership_plan: plan || "weekly",
            membership_status: mapSubStatus(subStatus),
            membership_expires_at: null,
            stripe_current_period_end: currentPeriodEnd,
          })
          .eq("id", userId);

        if (error) {
          console.error("profile update on checkout.session.completed failed:", error);
          return NextResponse.json(
            { error: "DB update failed" },
            { status: 500 }
          );
        }

        const isWeeklyMembership =
  plan === "weekly" ||
  plan === "secret_weekly_15";

if (customerEmail && isWeeklyMembership) {
  try {
    await sendMembershipEmail({
      to: customerEmail,
      plan: "weekly",
    });
  } catch (e) {
    console.error(
      "weekly membership email failed:",
      e
    );
  }
}

        if (subscription) {
          try {
            await syncProfileFromSubscription(subscription, customerId);
          } catch (syncErr: any) {
            console.error("subscription sync after checkout failed:", syncErr);
          }
        }
      }

      if (
        userId &&
        expanded.mode === "payment" &&
        (plan === "pass7" || plan === "monthly")
      ) {
        const expiresAt =
          plan === "monthly" ? addDaysISO(28) : addDaysISO(7);

        const { error } = await supabaseAdmin
          .from("profiles")
          .update({
            stripe_customer_id: customerId,
            stripe_subscription_id: null,
            membership_plan: plan,
            membership_status: "active",
            membership_expires_at: expiresAt,
            stripe_current_period_end: null,
          })
          .eq("id", userId);

        if (error) {
          console.error(`profile update for ${plan} failed:`, error);
          return NextResponse.json(
            { error: "DB update failed" },
            { status: 500 }
          );
        }

        if (customerEmail) {
          try {
            await sendMembershipEmail({
              to: customerEmail,
              plan,
            });
          } catch (emailError) {
            console.error(`${plan} email failed:`, emailError);
          }
        }
      }

      if (
        userId &&
        expanded.mode === "payment" &&
        (plan === "pack5" || plan === "pack10")
      ) {
        const totalSessions = plan === "pack5" ? 5 : 10;

        if (customerId) {
          const { error: customerUpdateError } = await supabaseAdmin
            .from("profiles")
            .update({
              stripe_customer_id: customerId,
            })
            .eq("id", userId);

          if (customerUpdateError) {
            console.error(
              "Stripe customer ID update for package failed:",
              customerUpdateError
            );
          }
        }

        const { data: existingPackage, error: existingPackageError } =
          await supabaseAdmin
            .from("package_credits")
            .select("id")
            .eq("stripe_checkout_session_id", expanded.id)
            .maybeSingle();

        if (existingPackageError) {
          console.error(
            "Package duplicate check failed:",
            existingPackageError
          );
          return NextResponse.json(
            { error: "Package lookup failed" },
            { status: 500 }
          );
        }

        if (!existingPackage) {
          const { error: packageError } = await supabaseAdmin
            .from("package_credits")
            .insert({
              user_id: userId,
              plan,
              total_sessions: totalSessions,
              remaining_sessions: totalSessions,
              stripe_checkout_session_id: expanded.id,
              status: "active",
            });

          if (packageError) {
            console.error("Package credit insert failed:", packageError);
            return NextResponse.json(
              { error: "Package credit insert failed" },
              { status: 500 }
            );
          }
        }

        if (customerEmail) {
          try {
            await sendMembershipEmail({
              to: customerEmail,
              plan,
            });
          } catch (emailError) {
            console.error(`${plan} email failed:`, emailError);
          }
        }
      }

      if (affiliateUserId) {
  const peopleCount = Number(expanded.metadata?.people_count ?? 1);

  const affiliateCode =
    expanded.metadata?.discount_code ||
    expanded.metadata?.affiliate_code ||
    null;

  await applyAffiliateCredit(
    affiliateUserId,
    peopleCount,
    affiliateCode
  );
}

      await sendAdminBookingEmail(expanded);

      return NextResponse.json({ received: true });
    }

    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated"
    ) {
      const sub = event.data.object as Stripe.Subscription;

      const customerId =
        typeof sub.customer === "string"
          ? sub.customer
          : sub.customer?.id ?? null;

      try {
        await syncProfileFromSubscription(sub, customerId);
        return NextResponse.json({ received: true });
      } catch (err: any) {
        console.error("subscription sync event failed:", err);
        return NextResponse.json(
          { error: err?.message || "DB update failed" },
          { status: 500 }
        );
      }
    }

    if (event.type === "customer.subscription.deleted") {
      const sub = event.data.object as Stripe.Subscription;

      const customerId =
        typeof sub.customer === "string"
          ? sub.customer
          : sub.customer?.id ?? null;

      try {
        const { data: matchedProfile, error: profileErr } = await supabaseAdmin
          .from("profiles")
          .select("id,membership_expires_at,membership_status")
          .or(
            [
              customerId ? `stripe_customer_id.eq.${customerId}` : null,
              `stripe_subscription_id.eq.${sub.id}`,
            ]
              .filter(Boolean)
              .join(",")
          )
          .limit(1)
          .maybeSingle();

        if (profileErr) {
          throw new Error(profileErr.message);
        }

        const hasFutureExpiry =
          !!matchedProfile?.membership_expires_at &&
          new Date(matchedProfile.membership_expires_at).getTime() > Date.now();

        await updateProfileByStripeIds(customerId, sub.id, {
          membership_status: "cancelled",
          stripe_subscription_id: null,
          stripe_current_period_end: null,
          membership_expires_at: hasFutureExpiry
            ? matchedProfile?.membership_expires_at
            : null,
        });

        return NextResponse.json({ received: true });
      } catch (err: any) {
        console.error("subscription delete sync failed:", err);
        return NextResponse.json(
          { error: err?.message || "DB update failed" },
          { status: 500 }
        );
      }
    }

    return NextResponse.json({ received: true });
  } catch (err: any) {
    console.error("webhook route error:", err);
    return NextResponse.json(
      { error: err?.message || "Webhook handler failed" },
      { status: 500 }
    );
  }
}