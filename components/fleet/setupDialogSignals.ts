/**
 * How a set-up pop-up on the dashboard (BoltSetupDialog) tells the dashboard
 * tour to wait its turn. Kept in its own tiny file so the tour, which loads on
 * every fleet page, doesn't pull the Bolt pop-up's code in with it.
 */

/** Set on <body> (as data-setup-dialog-open) while a set-up pop-up is open. */
export const SETUP_DIALOG_FLAG = 'setupDialogOpen';

/** Fired on window when the set-up pop-up closes — the tour offer can show after it. */
export const SETUP_DIALOG_CLOSED_EVENT = 'rovora:setup-dialog-closed';
