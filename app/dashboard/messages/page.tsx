"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppWallet } from "@/components/wallet/WalletProvider";
import { useToast } from "@/components/toast/ToastProvider";
import { authFetch } from "@/lib/api";
import { formatDateTime, formatRelativeTime, shortId } from "@/lib/formatters";
import { useEscapeKey } from "@/hooks/useEscapeKey";
import { StatusPill } from "@/components/shared/StatusPill";
import { InitialsAvatar } from "@/components/shared/InitialsAvatar";
import { ModalCloseButton } from "@/components/shared/ModalCloseButton";
import { DataTable, type ColumnDef } from "@/components/shared/DataTable";
import { TableActionChevron } from "@/components/shared/TableActionChevron";
import styles from "@/app/pages/AdminQueue.module.css";

type SupportCategory = "payout_issue" | "bounty_question" | "dispute" | "general";

const CATEGORY_OPTIONS: { value: SupportCategory; label: string }[] = [
  { value: "payout_issue", label: "Payout Issue" },
  { value: "bounty_question", label: "Bounty Question" },
  { value: "dispute", label: "Dispute" },
  { value: "general", label: "General" },
];

const CATEGORY_LABELS: Record<string, string> = {
  payout_issue: "Payout Issue",
  bounty_question: "Bounty Question",
  dispute: "Dispute",
  general: "General",
};

type SupportMessage = {
  id: string;
  sender_id: string;
  bounty_id: string | null;
  category: SupportCategory;
  subject: string;
  message: string;
  status: "open" | "replied" | "resolved";
  admin_reply: string | null;
  replied_at: string | null;
  created_at: string;
  bounties?: { id: string; title: string } | null;
  sender?: {
    id: string;
    display_name: string | null;
    stake_address: string | null;
    has_email: boolean;
    has_verified_email: boolean;
    email_notifications_enabled: boolean;
    masked_email: string | null;
  } | null;
};

function getSenderName(msg: SupportMessage): string {
  return (
    msg.sender?.display_name ||
    shortId(msg.sender?.stake_address || msg.sender_id)
  );
}

function AdminSupportInbox() {
  const { isAuthenticated } = useAppWallet();
  const toast = useToast();

  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState<"open" | "replied" | "resolved" | "all">("open");
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [replyText, setReplyText] = useState("");
  const [channel, setChannel] = useState<"both" | "email" | "in_app">("both");
  const [urgent, setUrgent] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadInbox = useCallback(async () => {
    if (!isAuthenticated) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setError("");
    try {
      const res = await authFetch("/api/admin/support", {
        headers: { Accept: "application/json" },
      });
      const payload = (await res.json()) as { messages?: SupportMessage[]; error?: string };
      if (!res.ok) throw new Error(payload.error || "Unable to load support inbox.");
      setMessages(payload.messages || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load support inbox.");
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadInbox();
  }, [loadInbox]);

  const counts = useMemo(
    () => ({
      open: messages.filter((m) => m.status === "open").length,
      replied: messages.filter((m) => m.status === "replied").length,
      resolved: messages.filter((m) => m.status === "resolved").length,
      all: messages.length,
    }),
    [messages],
  );

  const filtered = useMemo(() => {
    let list = statusFilter === "all" ? messages : messages.filter((m) => m.status === statusFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(
        (m) =>
          m.subject.toLowerCase().includes(q) ||
          m.message.toLowerCase().includes(q) ||
          getSenderName(m).toLowerCase().includes(q),
      );
    }
    return list;
  }, [messages, statusFilter, search]);

  const selected = useMemo(
    () => messages.find((m) => m.id === selectedId) || null,
    [messages, selectedId],
  );

  const closeModal = useCallback(() => {
    setSelectedId(null);
    setReplyText("");
    setUrgent(false);
  }, []);

  useEscapeKey(closeModal, Boolean(selected));

  const openModal = (item: SupportMessage) => {
    setSelectedId(item.id);
    setReplyText(item.admin_reply || "");
    setChannel(item.sender?.has_verified_email ? "both" : "in_app");
    setUrgent(false);
  };

  const handleUpdate = async (targetStatus: "replied" | "resolved") => {
    if (!selected) return;
    const trimmedReply = replyText.trim();
    if (targetStatus === "replied" && !trimmedReply) {
      toast.error("Reply required", "Write a reply before sending.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authFetch(`/api/admin/support/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          reply: trimmedReply || undefined,
          status: targetStatus,
          channel,
          urgent,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: SupportMessage;
        delivery?: {
          inAppSent: boolean;
          emailSent: boolean;
          emailSkippedReason?: string;
        } | null;
      };
      if (!res.ok) throw new Error(payload.error || "Unable to update ticket.");

      if (payload.message) {
        setMessages((prev) =>
          prev.map((m) => (m.id === selected.id ? { ...m, ...payload.message } : m)),
        );
      }

      if (trimmedReply && payload.delivery) {
        if (payload.delivery.emailSent && payload.delivery.inAppSent) {
          toast.success("Reply sent", "Delivered via verified email and in-app notification.");
        } else if (payload.delivery.inAppSent) {
          toast.success(
            "Reply saved (in-app)",
            payload.delivery.emailSkippedReason || "User will see your reply in their dashboard.",
          );
        } else {
          toast.success("Reply sent", "Delivered to the user.");
        }
      } else {
        toast.success("Ticket updated", `Marked as ${targetStatus}.`);
      }
      closeModal();
    } catch (err) {
      toast.error("Action failed", err instanceof Error ? err.message : "Unable to update ticket.");
    } finally {
      setIsSubmitting(false);
    }
  };

  const columns: ColumnDef<SupportMessage>[] = useMemo(
    () => [
      {
        id: "sender",
        header: "From",
        cell: (row) => (
          <div className={styles.submitter}>
            <InitialsAvatar name={getSenderName(row)} />
            <div>
              <div className={styles.handle}>{getSenderName(row)}</div>
              <div style={{ fontSize: 11, color: "var(--muted)" }}>
                {CATEGORY_LABELS[row.category] || row.category}
              </div>
            </div>
          </div>
        ),
      },
      {
        id: "subject",
        header: "Subject",
        cell: (row) => (
          <div>
            <div className={styles.bountyTitle} title={row.subject}>
              {row.subject}
            </div>
            {row.bounties?.title && (
              <div style={{ fontSize: 11, color: "var(--muted)" }}>
                Bounty: {row.bounties.title}
              </div>
            )}
          </div>
        ),
      },
      {
        id: "date",
        header: "Received",
        cell: (row) => <span className={styles.date}>{formatRelativeTime(row.created_at)}</span>,
      },
      {
        id: "status",
        header: "Status",
        align: "right",
        cell: (row) => (
          <StatusPill
            status={row.status === "resolved" ? "approved" : row.status === "replied" ? "open" : "pending"}
            label={row.status.charAt(0).toUpperCase() + row.status.slice(1)}
          />
        ),
      },
      {
        id: "actions",
        header: "Actions",
        align: "right",
        cell: () => <TableActionChevron />,
      },
    ],
    [],
  );

  return (
    <div className={styles.container}>
      <div className={styles.controls}>
        <div className={styles.tabs} role="tablist" aria-label="Filter support tickets">
          {(["open", "replied", "resolved", "all"] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab}
              className={`${styles.tab} ${statusFilter === tab ? styles.tabActive : ""}`}
              onClick={() => setStatusFilter(tab)}
            >
              {tab.charAt(0).toUpperCase() + tab.slice(1)} ({counts[tab]})
            </button>
          ))}
        </div>

        <div className={styles.search} style={{ width: "100%", maxWidth: 360 }}>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            type="text"
            placeholder="Search sender, subject, or message..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search support inbox"
          />
        </div>
      </div>

      <DataTable
        data={filtered}
        columns={columns}
        ariaLabel="Admin Support Inbox"
        onRowClick={openModal}
        isLoading={isLoading}
        error={error}
        onRetry={() => void loadInbox()}
        emptyState={{
          title: search ? "No matching messages" : `No ${statusFilter === "all" ? "" : statusFilter + " "}messages`,
          description: search
            ? "Try a different search query."
            : "Inquiries sent by posters and contributors will appear here.",
        }}
      />

      {selected && (
        <div
          className={styles.modalBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div className={styles.modal} role="dialog" aria-modal="true" aria-labelledby="support-modal-title">
            <div className={styles.modalHeader}>
              <div className={styles.modalHeaderLeft}>
                <StatusPill
                  status={selected.status === "resolved" ? "approved" : selected.status === "replied" ? "open" : "pending"}
                  label={selected.status.toUpperCase()}
                />
                <span className={styles.modalMetaPill}>
                  {CATEGORY_LABELS[selected.category] || selected.category}
                </span>
              </div>
              <ModalCloseButton onClose={closeModal} size={20} />
            </div>

            <div className={styles.modalBody}>
              <h3 id="support-modal-title" className={styles.modalTitle}>
                {selected.subject}
              </h3>

              <div className={styles.submitterInfo}>
                <InitialsAvatar name={getSenderName(selected)} />
                <div>
                  <div className={styles.handle} style={{ fontSize: 14 }}>{getSenderName(selected)}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    Sent {formatDateTime(selected.created_at)}
                  </div>
                </div>
              </div>

              {/* Sender email reachability */}
              <div
                style={{
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  background: "var(--surface-muted, rgba(148,163,184,0.08))",
                  marginBottom: 14,
                  fontSize: 12,
                }}
              >
                {selected.sender?.has_verified_email ? (
                  <span style={{ color: "var(--status-success-text, #15803d)", fontWeight: 500 }}>
                    ✓ Verified email ({selected.sender.masked_email}) — reply will be sent via email &amp; in-app.
                  </span>
                ) : (
                  <span style={{ color: "#b45309", fontWeight: 500 }}>
                    ⚠ User has no verified email — reply will be saved in-app only.
                  </span>
                )}
              </div>

              <div className={styles.contentSection}>
                {selected.bounties && (
                  <div className={styles.contentBlock}>
                    <div className={styles.contentLabel}>Related bounty</div>
                    <div className={styles.contentValue}>
                      <Link href={`/bounties/${selected.bounties.id}`} target="_blank" className={styles.contentLink}>
                        {selected.bounties.title}
                      </Link>
                    </div>
                  </div>
                )}
                <div className={styles.contentBlock}>
                  <div className={styles.contentLabel}>User message</div>
                  <div className={styles.contentValue} style={{ whiteSpace: "pre-wrap" }}>
                    {selected.message}
                  </div>
                </div>
              </div>

              <div className={styles.adminNoteSection} style={{ marginTop: 14 }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
                  <label className={styles.contentLabel} htmlFor="support-reply-input">
                    Your reply
                  </label>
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
                      className={`${styles.tab} ${channel === "in_app" ? styles.tabActive : ""}`}
                      onClick={() => setChannel("in_app")}
                    >
                      In-App Only
                    </button>
                  </div>
                </div>
                <textarea
                  id="support-reply-input"
                  rows={4}
                  maxLength={4000}
                  className={styles.adminNoteTextarea}
                  placeholder="Write a clear response for the user..."
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                />
                {selected.sender?.has_verified_email && !selected.sender.email_notifications_enabled && (
                  <label style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 8, fontSize: 12, cursor: "pointer" }}>
                    <input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} />
                    <span>Send email anyway (user opted out of general emails)</span>
                  </label>
                )}
              </div>
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.rejectBtn}
                disabled={isSubmitting}
                onClick={() => void handleUpdate("resolved")}
              >
                Mark Resolved
              </button>
              <button
                type="button"
                className={styles.approveBtn}
                disabled={isSubmitting || !replyText.trim()}
                onClick={() => void handleUpdate("replied")}
              >
                {isSubmitting ? <div className={styles.spinner} /> : "Send Reply"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function UserContactAdminView() {
  const { isAuthenticated } = useAppWallet();
  const toast = useToast();

  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const [hasVerifiedEmail, setHasVerifiedEmail] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [category, setCategory] = useState<SupportCategory>("general");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const loadMessages = useCallback(async () => {
    if (!isAuthenticated) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const res = await authFetch("/api/support", {
        headers: { Accept: "application/json" },
      });
      const payload = (await res.json()) as {
        messages?: SupportMessage[];
        hasVerifiedEmail?: boolean;
      };
      if (res.ok) {
        setMessages(payload.messages || []);
        setHasVerifiedEmail(Boolean(payload.hasVerifiedEmail));
      }
    } finally {
      setIsLoading(false);
    }
  }, [isAuthenticated]);

  useEffect(() => {
    void loadMessages();
  }, [loadMessages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedSubject = subject.trim();
    const trimmedMessage = message.trim();
    if (!trimmedSubject || !trimmedMessage) {
      toast.error("Missing fields", "Please provide both a subject and a message.");
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authFetch("/api/support", {
        method: "POST",
        body: JSON.stringify({
          category,
          subject: trimmedSubject,
          message: trimmedMessage,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        message?: SupportMessage;
      };
      if (!res.ok) throw new Error(payload.error || "Unable to send message.");

      if (payload.message) {
        setMessages((prev) => [payload.message!, ...prev]);
      }
      setSubject("");
      setMessage("");
      toast.success(
        "Message sent to admin",
        hasVerifiedEmail
          ? "You will receive replies both here and at your verified email."
          : "You can check back here for the admin's reply.",
      );
    } catch (err) {
      toast.error("Send failed", err instanceof Error ? err.message : "Unable to send message.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className={styles.container} style={{ display: "grid", gap: 24 }}>
      <div
        style={{
          padding: 20,
          borderRadius: 14,
          border: "1px solid var(--border)",
          background: "var(--surface)",
        }}
      >
        <h2 style={{ fontSize: 18, fontWeight: 700, margin: "0 0 6px" }}>Contact Platform Admin</h2>
        <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 16px" }}>
          Have a question about a bounty, payout, or submission review? Send a direct message to the Cardano Bounties admin team.
        </p>

        {hasVerifiedEmail === false && (
          <div
            style={{
              padding: "10px 12px",
              borderRadius: 10,
              border: "1px solid rgba(217,119,6,0.35)",
              background: "rgba(217,119,6,0.08)",
              fontSize: 12,
              marginBottom: 16,
            }}
          >
            ℹ You don&apos;t have a verified email yet — admin replies will still appear below in your dashboard.{" "}
            <Link href="/dashboard/settings" style={{ color: "var(--blue)", fontWeight: 600 }}>
              Verify an email in Profile Settings
            </Link>{" "}
            to also get notified by email.
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} style={{ display: "grid", gap: 14 }}>
          <div>
            <div className={styles.contentLabel} style={{ marginBottom: 6 }}>Topic</div>
            <div className={styles.tabs}>
              {CATEGORY_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`${styles.tab} ${category === opt.value ? styles.tabActive : ""}`}
                  onClick={() => setCategory(opt.value)}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className={styles.contentLabel} htmlFor="contact-admin-subject">
              Subject
            </label>
            <input
              id="contact-admin-subject"
              type="text"
              maxLength={140}
              className={styles.adminNoteTextarea}
              style={{ minHeight: "auto", padding: "10px 12px" }}
              placeholder="Brief summary of your question or issue"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>

          <div>
            <label className={styles.contentLabel} htmlFor="contact-admin-message">
              Message
            </label>
            <textarea
              id="contact-admin-message"
              rows={5}
              maxLength={4000}
              className={styles.adminNoteTextarea}
              placeholder="Include any relevant bounty title, submission details, or wallet context..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>

          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="submit"
              className={styles.approveBtn}
              disabled={isSubmitting || !subject.trim() || !message.trim()}
            >
              {isSubmitting ? <div className={styles.spinner} /> : "Send Message to Admin"}
            </button>
          </div>
        </form>
      </div>

      <div
        style={{
          padding: 20,
          borderRadius: 14,
          border: "1px solid var(--border)",
          background: "var(--surface)",
        }}
      >
        <h3 style={{ fontSize: 16, fontWeight: 700, margin: "0 0 12px" }}>My Sent Messages</h3>
        {isLoading ? (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>Loading your messages...</p>
        ) : messages.length === 0 ? (
          <p style={{ fontSize: 13, color: "var(--muted)" }}>
            You haven&apos;t sent any messages to the admin team yet.
          </p>
        ) : (
          <div style={{ display: "grid", gap: 12 }}>
            {messages.map((item) => (
              <div
                key={item.id}
                style={{
                  padding: 14,
                  borderRadius: 10,
                  border: "1px solid var(--border)",
                  display: "grid",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <strong style={{ fontSize: 14 }}>{item.subject}</strong>
                    <span className={styles.modalMetaPill}>
                      {CATEGORY_LABELS[item.category] || item.category}
                    </span>
                  </div>
                  <StatusPill
                    status={item.status === "resolved" ? "approved" : item.status === "replied" ? "open" : "pending"}
                    label={item.status.charAt(0).toUpperCase() + item.status.slice(1)}
                  />
                </div>
                <p style={{ margin: 0, fontSize: 13, whiteSpace: "pre-wrap" }}>{item.message}</p>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>
                  Sent {formatDateTime(item.created_at)}
                </div>
                {item.admin_reply && (
                  <div
                    style={{
                      marginTop: 4,
                      padding: "10px 12px",
                      borderRadius: 8,
                      background: "rgba(1, 81, 194, 0.06)",
                      borderLeft: "3px solid var(--blue)",
                    }}
                  >
                    <div style={{ fontSize: 11, fontWeight: 700, color: "var(--blue)", marginBottom: 4 }}>
                      Admin Reply {item.replied_at ? `· ${formatDateTime(item.replied_at)}` : ""}
                    </div>
                    <div style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>{item.admin_reply}</div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default function DashboardMessagesPage() {
  const { role } = useAppWallet();
  if (role === "admin") {
    return <AdminSupportInbox />;
  }
  return <UserContactAdminView />;
}

