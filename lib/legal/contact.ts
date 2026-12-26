/**
 * Single source of truth for the public contact address and dates shown on
 * Voom's legal pages (Privacy Policy, Terms of Service, Data Deletion).
 *
 * Existing published contact. Staffing and absence coverage require owner sign-off.
 */
export const SUPPORT_EMAIL = "pavjassehgal@gmail.com";

/** Date the legal pages were last materially updated (shown on every page). */
export const LEGAL_LAST_UPDATED = "October 31, 2026";

/**
 * The versions a new customer is shown, stored with their account so Voom can
 * say later which text applied. Each must equal the date on its page
 * (tests/legal-acceptance.test.mjs).
 */
export const TERMS_VERSION = LEGAL_LAST_UPDATED;
export const PRIVACY_VERSION = "December 14, 2026";
