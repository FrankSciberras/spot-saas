// Stand-in for lib/billing/billing-events: the Admin Console billing history.
// The real module needs Next's request headers and the database's upsert; the
// script doesn't check the history, so nothing is recorded.

export async function recordBillingEvent() {
  return true;
}

export async function requestDevice() {
  return null;
}
