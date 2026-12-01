import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase";
import { getBountyPrizeSlots, getRankPlacementLabel } from "@/lib/bountyHelpers";
import { createNotification, notifyAdmins } from "@/lib/notifications";
import type { Bounty } from "@/types/bounty";

const POSTER_REVIEW_STATUSES = ["recommended_approval", "changes_requested", "rejected"] as const;

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const userId = req.headers.get("x-user-id");

  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await req.json();
  const status = typeof body.status === "string" ? body.status.trim() : "";
  const feedback = typeof body.feedback === "string" ? body.feedback.trim() : "";
  const rawRank = body.recommended_rank;

  if (!POSTER_REVIEW_STATUSES.includes(status as (typeof POSTER_REVIEW_STATUSES)[number])) {
    return NextResponse.json(
      { error: "status must be recommended_approval, changes_requested, or rejected" },
      { status: 400 },
    );
  }

  const { data: submission, error: fetchError } = await supabaseAdmin
    .from("submissions")
    .select(
      `
        id,
        status,
        bounty_id,
        contributor_id,
        bounties (
          id,
          title,
          created_by,
          payout_type,
          max_winners,
          reward_amount,
          prize_structure
        )
      `,
    )
    .eq("id", id)
    .single();

  const bounty = (
    Array.isArray(submission?.bounties) ? submission?.bounties[0] : submission?.bounties
  ) as (Pick<Bounty, "id" | "title" | "created_by" | "payout_type" | "max_winners" | "reward_amount" | "prize_structure"> & { status?: string }) | undefined;

  if (fetchError || !submission || !bounty) {
    return NextResponse.json({ error: "Submission not found" }, { status: 404 });
  }

  if (bounty.created_by !== userId) {
    return NextResponse.json(
      { error: "You can only review submissions for your own bounties" },
      { status: 403 },
    );
  }

  let recommendedRank: number | null = null;
  if (status === "recommended_approval" && rawRank !== undefined && rawRank !== null) {
    if (typeof rawRank !== "number" || !Number.isInteger(rawRank) || rawRank < 1) {
      return NextResponse.json(
        { error: "recommended_rank must be a positive integer" },
        { status: 400 },
      );
    }

    const validSlots = getBountyPrizeSlots(bounty as Bounty);
    if (!validSlots.some((slot) => slot.rank === rawRank)) {
      return NextResponse.json(
        { error: `recommended_rank ${rawRank} is not a valid prize slot for this bounty` },
        { status: 400 },
      );
    }

    const { data: conflicting } = await supabaseAdmin
      .from("submissions")
      .select("id")
      .eq("bounty_id", bounty.id)
      .eq("poster_recommended_rank", rawRank)
      .eq("poster_review_status", "recommended_approval")
      .neq("id", id)
      .not("status", "in", '("rejected","cancelled")')
      .maybeSingle();

    if (conflicting) {
      return NextResponse.json(
        { error: `Rank ${rawRank} is already recommended for another submission on this bounty` },
        { status: 409 },
      );
    }

    recommendedRank = rawRank;
  }

  const now = new Date().toISOString();
  const { data, error } = await supabaseAdmin
    .from("submissions")
    .update({
      poster_review_status: status,
      poster_feedback: feedback || null,
      poster_recommended_rank: status === "recommended_approval" ? recommendedRank : null,
      poster_reviewed_at: now,
      updated_at: now,
    })
    .eq("id", id)
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      return NextResponse.json(
        { error: "That rank is already recommended for another submission on this bounty" },
        { status: 409 },
      );
    }
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  const bountyTitle = bounty.title || "Bounty";
  if (status === "recommended_approval") {
    const rankLabel = recommendedRank ? ` (${getRankPlacementLabel(recommendedRank)})` : "";
    await notifyAdmins({
      type: "poster_review_submitted",
      title: "Poster Recommended Submission",
      message: `The poster for "${bountyTitle}" recommended a submission for approval${rankLabel}.${feedback ? ` Note: ${feedback}` : ""}`,
      relatedId: bounty.id,
      actionPath: "/dashboard/submissions",
    });
  } else if (submission.contributor_id) {
    await createNotification({
      userId: submission.contributor_id,
      type: "submission_changes_requested",
      title: status === "changes_requested" ? "Poster Requested Changes" : "Poster Review Update",
      message: `The poster for "${bountyTitle}" ${
        status === "changes_requested" ? "requested changes on" : "did not recommend"
      } your submission.${feedback ? ` Feedback: ${feedback}` : ""}`,
      relatedId: bounty.id,
    });
  }

  return NextResponse.json(data);
}
