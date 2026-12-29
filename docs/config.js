/**
 * Runtime configuration for Universal Home Inventory v2.0.
 * During GitHub Actions deployment, these placeholders can be populated via
 * repository variables (GAS_API_URL, GOOGLE_CLIENT_ID), OR configured directly
 * inside the app's Settings / Connection panel (saved in browser localStorage).
 */
window.UHI_CONFIG = {
  gasApiUrl: '__GAS_API_URL__',
  googleClientId: '__GOOGLE_CLIENT_ID__',
};
