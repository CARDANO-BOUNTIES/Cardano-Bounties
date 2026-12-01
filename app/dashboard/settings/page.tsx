"use client";

import { useEffect, useState } from "react";
import { authFetch } from "@/lib/api";
import type { UserProfile } from "@/types/bounty";
import styles from "./page.module.css";


export default function SettingsPage() {
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [bio, setBio] = useState("");
  const [email, setEmail] = useState("");
  const [emailNotificationsEnabled, setEmailNotificationsEnabled] = useState(true);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [successMsg, setSuccessMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("email_verified") === "1") {
        setSuccessMsg("Your notification email has been verified.");
      } else if (params.get("email_error")) {
        setErrorMsg("Email verification link is invalid or expired. Save your email again to resend.");
      }
    }

    async function fetchProfile() {
      try {
        setLoading(true);
        const res = await authFetch("/api/users/profile");
        if (!res.ok) {
          throw new Error("Failed to load profile settings.");
        }
        const data = (await res.json()) as UserProfile;
        setProfile(data);
        setDisplayName(data.display_name || "");
        setBio(data.bio || "");
        setEmail(data.email || "");
        setEmailNotificationsEnabled(data.email_notifications_enabled !== false);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "An error occurred.");
      } finally {
        setLoading(false);
      }
    }
    fetchProfile();
  }, []);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSuccessMsg("");
    setErrorMsg("");

    try {
      const res = await authFetch("/api/users/profile", {
        method: "PUT",
        body: JSON.stringify({
          display_name: displayName,
          bio,
          email,
          email_notifications_enabled: emailNotificationsEnabled,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to update profile settings.");
      }

      setProfile(data as UserProfile);
      setSuccessMsg(
        data.verification_sent
          ? "Settings saved. Check your inbox for a verification link."
          : "Profile settings updated successfully.",
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "An error occurred.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className={styles.settingsContainer}>
      <div className={styles.settingsCard}>
        <div className={styles.titleSection}>
          <h2>Profile Settings</h2>
          <p>Manage your public profile identity associated with your wallet stake key.</p>
        </div>

        {loading ? (
          <p>Loading profile details...</p>
        ) : (
          <form onSubmit={handleSave}>
            {successMsg && (
              <div className={`${styles.feedbackMessage} ${styles.successMessage}`}>
                {successMsg}
              </div>
            )}
            {errorMsg && (
              <div className={`${styles.feedbackMessage} ${styles.errorMessage}`}>
                {errorMsg}
              </div>
            )}

            <div className={styles.formGroup}>
              <label>Wallet Stake Key</label>
              <div className={styles.infoBlock}>
                <span>Connected address</span>
                <code>{profile?.stake_address}</code>
              </div>
            </div>

            <div className={styles.formGroup}>
              <label htmlFor="display_name">Display Name</label>
              <input
                id="display_name"
                type="text"
                placeholder="Enter display name"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={50}
                disabled={saving}
              />
            </div>

            <div className={styles.formGroup}>
              <label htmlFor="bio">Profile Bio</label>
              <textarea
                id="bio"
                placeholder="Tell us about yourself or your organization..."
                value={bio}
                onChange={(e) => setBio(e.target.value)}
                maxLength={500}
                disabled={saving}
              />
            </div>

            <div className={styles.formGroup}>
              <label htmlFor="notification_email">
                Notification Email{" "}
                {profile?.email && (
                  <span
                    style={{
                      marginLeft: 6,
                      fontSize: 11,
                      fontWeight: 600,
                      color: profile.email_verified_at ? "var(--status-success-text)" : "var(--status-warning-text)",
                    }}
                  >
                    {profile.email_verified_at ? "✓ Verified" : "Pending verification"}
                  </span>
                )}
              </label>
              <input
                id="notification_email"
                type="email"
                placeholder="you@example.com (optional — for payout & review alerts)"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                maxLength={254}
                disabled={saving}
              />
            </div>

            <div className={styles.formGroup}>
              <label style={{ display: "flex", alignItems: "center", gap: 8, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={emailNotificationsEnabled}
                  onChange={(e) => setEmailNotificationsEnabled(e.target.checked)}
                  disabled={saving}
                />
                <span>Receive email notifications for bounty reviews, submissions, and payouts</span>
              </label>
            </div>

            <div className={styles.actions}>
              <button type="submit" className={styles.saveButton} disabled={saving}>
                {saving ? "Saving Changes..." : "Save Settings"}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
