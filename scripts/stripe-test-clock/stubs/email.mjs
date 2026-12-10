// Stand-in for lib/email: configured, but never sends anything.
export const isEmailConfigured = () => true;
export const appName = () => 'Rovora';
export const renderBrandedEmail = () => '<html></html>';
export const emailBlocks = {};
export async function sendEmail() {
  return true;
}
