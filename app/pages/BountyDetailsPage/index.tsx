"use client";

import Link from "next/link";
import { Footer } from "@/components/landing/Footer";
import { Header } from "@/components/landing/Header";
import { useBountyDetails } from "./useBountyDetails";
import { BountyHero } from "./BountyHero";
import { BriefTab, InstructionsTab, ContributionsTab, SubmitWorkTab, BountyMetaTab } from "./BountyTabs";
import { getBountyPrizeSlots, getPayoutTypeLabel, getRankMedal, getRankPlacementLabel } from "@/lib/bountyHelpers";
import { formatAda } from "@/lib/formatters";
import styles from "../BountyDetailsPage.module.css";

export function BountyDetailsPage({ bountyId }: { bountyId: string }) {
  const {
    address,
    connected,
    isAuthenticated,
    paymentAddressVerified,
    reauthenticate,
    isAdmin,
    bounty,
    isLoading,
    error,
    contributionLink,
    setContributionLink,
    contributionNotes,
    setContributionNotes,
    submissionError,
    submissionSuccess,
    isSubmitting,
    activeTab,
    setActiveTab,
    linkError,
    setLinkError,
    briefSections,
    instructionSections,
    submissions,
    acceptsContributions,
    detailTabs,
    handleTabKeyDown,
    handleContributionSubmit,
  } = useBountyDetails(bountyId);

  return (
    <main className={`page ${styles.detailsPage}`}>
      <Header />

      {isLoading ? (
        <section className={styles.stateSection}>
          <div className={`container ${styles.stateCard}`}>
            <span>Loading bounty</span>
            <h1>Fetching bounty details...</h1>
            <p>We are loading the current brief, reward, and deadline.</p>
          </div>
        </section>
      ) : error || !bounty ? (
        <section className={styles.stateSection}>
          <div className={`container ${styles.stateCard}`}>
            <span>Bounty unavailable</span>
            <h1>{error || "Bounty not found"}</h1>
            <p>This bounty may have been closed, cancelled, or removed from the public board.</p>
            <Link href="/explore">Back to bounties</Link>
          </div>
        </section>
      ) : (
        <>
          <BountyHero
            bounty={bounty}
            briefExcerpt={briefSections[0] || bounty.description || ""}
            acceptsContributions={acceptsContributions}
            setActiveTab={setActiveTab}
          />

          {(bounty.payout_type === "manual_split" || bounty.payout_type === "equal_split") && (() => {
            const prizeSlots = [...getBountyPrizeSlots(bounty)].sort((a, b) => a.rank - b.rank);
            if (prizeSlots.length === 0) return null;
            const totalLovelace = prizeSlots.reduce((sum, slot) => sum + slot.amount_lovelace, 0);

            return (
              <section className={styles.prizeSection} aria-label="Prize breakdown">
                <div className="container">
                  <div className={styles.prizeCard}>
                    <div className={styles.prizeCardHeader}>
                      <div>
                        <span className={styles.prizeEyebrow}>{getPayoutTypeLabel(bounty.payout_type)}</span>
                        <h2>Prize Breakdown</h2>
                      </div>
                      <div className={styles.prizeSummaryMeta}>
                        <span>{prizeSlots.length} {prizeSlots.length === 1 ? "winner" : "winners"}</span>
                        <strong>{formatAda(bounty.reward_amount)}</strong>
                      </div>
                    </div>

                    <div className={styles.prizeTableWrap}>
                      <table className={styles.prizeTable}>
                        <thead>
                          <tr>
                            <th scope="col">Placement</th>
                            <th scope="col">Pool Share</th>
                            <th scope="col" className={styles.prizeAlignRight}>Prize</th>
                          </tr>
                        </thead>
                        <tbody>
                          {prizeSlots.map((slot) => {
                            const medal = getRankMedal(slot.rank);
                            const sharePct = totalLovelace > 0
                              ? ((slot.amount_lovelace / totalLovelace) * 100).toFixed(1)
                              : "0.0";
                            const formattedAda = slot.amount_ada.toLocaleString("en-US", {
                              maximumFractionDigits: 6,
                            });

                            return (
                              <tr key={slot.rank}>
                                <td>
                                  <div className={styles.prizeRankCell}>
                                    <span className={styles.prizeRankBadge} aria-hidden="true">
                                      {medal || `#${slot.rank}`}
                                    </span>
                                    <strong>{getRankPlacementLabel(slot.rank)}</strong>
                                  </div>
                                </td>
                                <td>
                                  <span className={styles.prizeSharePill}>{sharePct}%</span>
                                </td>
                                <td className={styles.prizeAlignRight}>
                                  <strong className={styles.prizeAmountValue}>{formattedAda} ADA</strong>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </section>
            );
          })()}

          <section className={styles.detailsBody} id="bounty-details-tabs">
            <div className={`container ${styles.tabShell}`}>
              <div className={styles.tabList} role="tablist" aria-label="Bounty details">
                {detailTabs.map((tab, index) => (
                  <button
                    aria-controls={activeTab === tab.id ? `bounty-panel-${tab.id}` : undefined}
                    aria-selected={activeTab === tab.id}
                    className={activeTab === tab.id ? styles.activeTab : undefined}
                    id={`bounty-tab-${tab.id}`}
                    key={tab.id}
                    role="tab"
                    tabIndex={activeTab === tab.id ? 0 : -1}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    onKeyDown={(event) => handleTabKeyDown(event, index)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div
                aria-labelledby={`bounty-tab-${activeTab}`}
                className={styles.tabPanel}
                id={`bounty-panel-${activeTab}`}
                role="tabpanel"
                tabIndex={0}
              >
                {activeTab === "brief" && (
                  <BriefTab sections={briefSections} fallback={bounty.description} />
                )}

                {activeTab === "instructions" && (
                  <InstructionsTab sections={instructionSections} />
                )}

                {activeTab === "contributions" && (
                  <ContributionsTab submissions={submissions} />
                )}

                {activeTab === "submit" && (
                  <SubmitWorkTab
                    acceptsContributions={acceptsContributions}
                    isAdmin={isAdmin}
                    connected={connected}
                    isAuthenticated={isAuthenticated}
                    paymentAddressVerified={paymentAddressVerified}
                    reauthenticate={reauthenticate}
                    address={address}
                    isSubmitting={isSubmitting}
                    submissionSuccess={submissionSuccess}
                    submissionError={submissionError}
                    contributionLink={contributionLink}
                    setContributionLink={setContributionLink}
                    contributionNotes={contributionNotes}
                    setContributionNotes={setContributionNotes}
                    linkError={linkError}
                    setLinkError={setLinkError}
                    handleContributionSubmit={handleContributionSubmit}
                  />
                )}

                {activeTab === "details" && <BountyMetaTab bounty={bounty} />}
              </div>
            </div>
          </section>
        </>
      )}

      <Footer />
    </main>
  );
}

export default BountyDetailsPage;
