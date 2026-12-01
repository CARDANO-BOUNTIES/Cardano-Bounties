"use client";

import { useEffect, useState } from "react";
import { authFetch } from "@/lib/api";
import { shortId } from "@/lib/formatters";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { useToast } from "@/components/toast/ToastProvider";
import { InitialsAvatar } from "@/components/shared/InitialsAvatar";
import { ModalCloseButton } from "@/components/shared/ModalCloseButton";
import styles from "@/app/pages/AdminQueue.module.css";

export type AdminMessagePreset = {
  label: string;
  subject: string;
  message: string;
  actionPath?: string;
  ctaLabel?: string;
  urgent?: boolean;
};

type ReachabilityInfo = {
  userId: string;
  displayName: string | null;
  hasEmail: boolean;
  hasVerifiedEmail: boolean;
  emailNotificationsEnabled: boolean;
  maskedEmail: string | null;
};

interface AdminMessageModalProps {
  recipientId: string;
  recipientLabel?: string;
  defaultSubject?: string;
  defaultMessage?: string;
  relatedId?: string;
  actionPath?: string;
  ctaLabel?: string;
  defaultUrgent?: boolean;
  presets?: AdminMessagePreset[];
  onClose: () => void;
}

export function AdminMessageModal({
  recipientId,
  recipientLabel,
  defaultSubject = "",
  defaultMessage = "",
  relatedId,
  actionPath = "/dashboard",
  ctaLabel = "Open Dashboard",
  defaultUrgent = false,
  presets = [],
  onClose,
}: AdminMessageModalProps) {
  const toast = useToast();
  useEscapeKey(onClose);

  const [reachability, setReachability] = useState<ReachabilityInfo | null>(null);
  const [loadingReachability, setLoadingReachability] = useState(true);
  const [channel, setChannel] = useState<"both" | "email" | "in_app">("both");
  const [subject, setSubject] = useState(defaultSubject);
  const [message, setMessage] = useState(defaultMessage);
  const [currentActionPath, setCurrentActionPath] = useState(actionPath);
  const [currentCtaLabel, setCurrentCtaLabel] = useState(ctaLabel);
  const [urgent, setUrgent] = useState(defaultUrgent);
  const [isSending, setIsSending] = useState(false);

  useEffect(() => {
    let active = true;
    setLoadingReachability(true);

    authFetch(`/api/admin/messages?userId=${encodeURIComponent(recipientId)}`, {
      headers: { Accept: "application/json" },
    })
      .then(async (res) => {
        if (!res.ok) return null;
        return (await res.json()) as ReachabilityInfo;
      })
      .then((info) => {
        if (!active) return;
        setReachability(info);
        if (info && !info.hasVerifiedEmail) {
          setChannel("in_app");
        }
      })
      .catch(() => {
        if (active) setReachability(null);
      })
      .finally(() => {
        if (active) setLoadingReachability(false);
      });

    return () => {
      active = false;
    };
  }, [recipientId]);

  const displayHandle =
    recipientLabel || reachability?.displayName || shortId(recipientId);

  const applyPreset = (preset: AdminMessagePreset) => {
    setSubject(preset.subject);
    setMessage(preset.message);
    setCurrentActionPath(preset.actionPath || actionPath);
    setCurrentCtaLabel(preset.ctaLabel || ctaLabel);
    if (typeof preset.urgent === "boolean") {
      setUrgent(preset.urgent);
    }
  };

  const handleSend = async () => {
    const trimmedSubject = subject.trim();
    const trimmedMessage = message.trim();
    if (!trimmedSubject) {
      toast.error("Subject required", "Enter a subject line for your message.");
      return;
    }
    if (!trimmedMessage) {
      toast.error("Message required", "Enter the message body to send.");
      return;
    }

    setIsSending(true);
    try {
      const res = await authFetch("/api/admin/messages", {
        method: "POST",
        body: JSON.stringify({
          userId: recipientId,
          subject: trimmedSubject,
          message: trimmedMessage,
          channel,
          relatedId,
          actionPath: currentActionPath,
          ctaLabel: currentCtaLabel,
          urgent,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        inAppSent?: boolean;
        emailSent?: boolean;
        emailSkippedReason?: string;
        emailError?: string;
      };

      if (!res.ok) {
        throw new Error(payload.error || "Unable to send message.");
      }

      if (payload.emailSent && payload.inAppSent) {
        toast.success("Message delivered", "Delivered via verified email and in-app notification.");
      } else if (payload.emailSent) {
        toast.success("Email sent", "Delivered to the user's verified email address.");
      } else if (payload.inAppSent) {
        toast.success(
          "In-app notification sent",
          payload.emailSkippedReason || payload.emailError || "User will see this when they next sign in.",
        );
      }

      onClose();
    } catch (err) {
      toast.error(
        "Send failed",
        err instanceof Error ? err.message : "Unable to deliver message.",
      );
    } finally {
      setIsSending(false);
    }
  };

  const canSendEmail = Boolean(reachability?.hasVerifiedEmail);

  return (
    <div
      className={styles.modalBackdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={styles.modal}
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-message-modal-title"
        style={{ maxWidth: 580 }}
      >
        <div className={styles.modalHeader}>
          <div className={styles.modalHeaderLeft}>
            <span className={styles.modalMetaPill}>Direct Message</span>
            <span style={{ fontSize: 12, color: "var(--muted)" }}>
              {shortId(recipientId)}
            </span>
          </div>
          <ModalCloseButton onClose={onClose} size={20} />
        </div>

        <div className={styles.modalBody}>
          <h3 id="admin-message-modal-title" className={styles.modalTitle}>
            Message {displayHandle}
          </h3>

          <div className={styles.submitterInfo} style={{ marginBottom: 14 }}>
            <InitialsAvatar name={displayHandle} />
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span className={styles.handle} style={{ fontSize: 14 }}>
                {displayHandle}
              </span>
              <span style={{ fontSize: 12, color: "var(--muted)", fontFamily: "ui-monospace, monospace" }}>
                {shortId(recipientId)}
              </span>
            </div>
          </div>

          {/* Recipient email reachability banner */}
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid var(--border)",
              background: "var(--surface-muted, rgba(148,163,184,0.08))",
              marginBottom: 16,
              fontSize: 12,
              lineHeight: 1.5,
            }}
          >
            {loadingReachability ? (
              <span style={{ color: "var(--muted)" }}>Checking recipient email status...</span>
            ) : !reachability ? (
              <span style={{ color: "var(--muted)" }}>
                Could not verify email status. Message will attempt in-app and email delivery.
              </span>
            ) : reachability.hasVerifiedEmail && reachability.emailNotificationsEnabled ? (
              <span style={{ color: "var(--status-success-text, #15803d)", fontWeight: 500 }}>
                ✓ Verified email on file ({reachability.maskedEmail}) — eligible for email + in-app delivery.
              </span>
            ) : reachability.hasVerifiedEmail && !reachability.emailNotificationsEnabled ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                <span style={{ color: "#b45309", fontWeight: 500 }}>
                  ⚠ Verified email ({reachability.maskedEmail}), but user opted out of general email notifications.
                </span>
                <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer", color: "var(--foreground)" }}>
                  <input
                    type="checkbox"
                    checked={urgent}
                    onChange={(e) => setUrgent(e.target.checked)}
                  />
                  <span>Send email anyway (urgent payout / account action required)</span>
                </label>
              </div>
            ) : reachability.hasEmail ? (
              <span style={{ color: "#b45309", fontWeight: 500 }}>
                ⚠ Email on file ({reachability.maskedEmail}) is not verified yet — will deliver in-app only.
              </span>
            ) : (
              <span style={{ color: "var(--muted)" }}>
                ℹ No email address on file — will deliver as an in-app notification when the user connects.
              </span>
            )}
          </div>

          {/* Quick-fill templates */}
          {presets.length > 0 && (
            <div style={{ marginBottom: 14 }}>
              <div className={styles.contentLabel} style={{ marginBottom: 6 }}>
                Quick templates
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {presets.map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    style={{
                      padding: "5px 10px",
                      fontSize: 12,
                      borderRadius: 999,
                      border: "1px solid var(--border)",
                      background: "transparent",
                      color: "var(--foreground)",
                      cursor: "pointer",
                    }}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Delivery channel */}
          <div style={{ marginBottom: 14 }}>
            <div className={styles.contentLabel} style={{ marginBottom: 6 }}>
              Delivery channel
            </div>
            <div className={styles.tabs}>
              <button
                type="button"
                className={`${styles.tab} ${channel === "both" ? styles.tabActive : ""}`}
                onClick={() => setChannel("both")}
              >
                Email &amp; In-App
              </button>
              <button
                type="button"
                className={`${styles.tab} ${channel === "email" ? styles.tabActive : ""}`}
                disabled={!loadingReachability && !canSendEmail}
                title={!canSendEmail ? "User has no verified email address" : undefined}
                onClick={() => setChannel("email")}
              >
                Email Only
              </button>
              <button
                type="button"
                className={`${styles.tab} ${channel === "in_app" ? styles.tabActive : ""}`}
                onClick={() => setChannel("in_app")}
              >
                In-App Only
              </button>
            </div>
          </div>

          <div className={styles.adminNoteSection} style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <label className={styles.contentLabel} htmlFor="admin-msg-subject">
                Subject
              </label>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{subject.length}/140</span>
            </div>
            <input
              id="admin-msg-subject"
              type="text"
              maxLength={140}
              className={styles.adminNoteTextarea}
              style={{ minHeight: "auto", padding: "10px 12px" }}
              placeholder="e.g., Action required: Connect your wallet to receive your payout"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>

          <div className={styles.adminNoteSection}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <label className={styles.contentLabel} htmlFor="admin-msg-body">
                Message
              </label>
              <span style={{ fontSize: 11, color: "var(--muted)" }}>{message.length}/4000</span>
            </div>
            <textarea
              id="admin-msg-body"
              rows={5}
              maxLength={4000}
              className={styles.adminNoteTextarea}
              placeholder="Write a clear, actionable message for the user..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>
        </div>

        <div className={styles.modalFooter}>
          <button
            type="button"
            className={styles.rejectBtn}
            disabled={isSending}
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className={styles.approveBtn}
            disabled={isSending || !subject.trim() || !message.trim()}
            onClick={() => void handleSend()}
          >
            {isSending ? <div className={styles.spinner} /> : "Send Message"}
          </button>
        </div>
      </div>
    </div>
  );
}

