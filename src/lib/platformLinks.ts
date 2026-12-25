/**
 * Posting straight to TikTok needs TikTok's extra audit. Until the team applies for
 * it (decided 14 Dec 2026: inbox drafts only), New post doesn't offer it.
 */
export const TIKTOK_DIRECT_POST: boolean = false;

/** Official pages YouTube and TikTok require the app to link to (docs/platform-audits.md). */
export const LINKS = {
  youtubeTerms: "https://www.youtube.com/t/terms",
  googlePrivacy: "https://policies.google.com/privacy",
  googlePermissions: "https://security.google.com/settings/security/permissions",
  tiktokMusicUsage: "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en",
  tiktokBrandedContent: "https://www.tiktok.com/legal/page/global/bc-policy/en",
  tiktokTerms: "https://www.tiktok.com/legal/page/global/terms-of-service/en",
  tiktokApps: "https://support.tiktok.com/en/safety-hc/account-and-user-safety/connect-to-third-party-apps",
} as const;
