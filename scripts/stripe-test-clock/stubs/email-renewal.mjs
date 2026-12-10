// Stand-in for lib/email/renewal: records each renewal reminder instead of sending it.
export async function sendRenewalReminderEmail(input) {
  (globalThis.__sentReminders ??= []).push(input);
  return true;
}

export const formatEuro = (n) => `€${Number.isInteger(n) ? n : n.toFixed(2)}`;
export const formatLongDate = (d) => d.toISOString().slice(0, 10);
