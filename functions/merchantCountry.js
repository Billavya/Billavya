// The country a merchant trades in decides the currency, tax labels and
// time zone of every bill it sends, and which customers' "home" or "abroad"
// view the bill lands in. It must never be guessed.

const COUNTRIES = ["India", "Canada"];

/** The merchant's country if it's one we support, else null (the bill must be refused, not guessed). */
function merchantCountry(merchant) {
  return merchant && COUNTRIES.includes(merchant.country) ? merchant.country : null;
}

/**
 * The country to save at sign-up. The two older campaign pages
 * (campaign-restaurant, campaign-groceries) are India-only and send none, so
 * an empty value means India. Anything else sent must be a supported country;
 * returns null for an unsupported one so the sign-up is refused.
 */
function signupCountry(raw) {
  const c = String(raw == null ? "" : raw).trim();
  if (!c) return "India";
  return COUNTRIES.includes(c) ? c : null;
}

module.exports = { COUNTRIES, merchantCountry, signupCountry };
