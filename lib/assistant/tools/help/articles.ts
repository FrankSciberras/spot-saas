import type { PermissionResource } from '@/lib/types/database';
import type { PermissionAction } from '@/lib/permissions-config';

// =============================================================================
// ROVORA AI — the in-app help guide (looked up by the help_guide tool)
// =============================================================================
// How to do things in Rovora, written for fleet operators, with the exact page,
// tab and button names from the dashboard. Rovora AI answers "how do I…?" only
// from these, so when a page or button changes, change its article here too.
// What changed recently comes from the changelog instead (whats_new).
//
// Checked against the dashboard code on 2026-11-30.
// =============================================================================

export interface HelpArticle {
  /** kebab-case, unique. */
  id: string;
  title: string;
  /** Words and phrases people would type when asking about this. */
  keywords: string[];
  /** The main page for this task (a /fleet route — shown as the answer's link). */
  href: string;
  /** Staff can't do it — the answer tells them to ask an admin. */
  adminOnly?: boolean;
  /**
   * The Admin → Permissions switch that decides it for staff (overrides
   * adminOnly when known): the answer says whether THIS person can.
   */
  perm?: [PermissionResource, PermissionAction];
  /** lib/modules/catalog key that must be on for this page to exist. */
  module?: string;
  /** 2–6 short sentences or steps, in the UI's own words. */
  body: string;
}

export const HELP_ARTICLES: HelpArticle[] = [
  // ───────────────────────────── Drivers ─────────────────────────────
  {
    id: 'add-driver',
    title: 'Add a driver',
    keywords: ['driver', 'add driver', 'new driver', 'create driver', 'register driver', 'hire', 'onboard driver'],
    href: '/fleet/drivers',
    perm: ['drivers', 'create'],
    adminOnly: true,
    body: 'Go to Operations → Drivers and click "Add driver" (or "New" → "New driver" in the top bar). Under User Account choose "Invite New Driver" and enter their "Email Address" (or "Link Existing User" if shown). Fill in "Full Name" and any phone, ID and licence details, optionally pick an "Assigned Vehicle" and press +, then click "Create Driver". Document photos can be uploaded on the driver\'s page after saving. Admins can add drivers, and so can staff if the fleet allows it in Admin → Permissions; if your plan\'s driver limit is reached you\'ll be asked to upgrade.',
  },
  {
    id: 'invite-driver-app',
    title: 'Give a driver a login for the driver app',
    keywords: ['invite', 'login', 'log in', 'password', 'driver app', 'access', 'sign in', 'account', 'reset password', 'app access', 'cannot log in', 'can not log in', 'forgot password', 'locked out'],
    href: '/fleet/drivers',
    adminOnly: true,
    body: 'A driver gets a login when you add them: Operations → Drivers → "Add driver" → "Invite New Driver", enter their email and "Create Driver". Rovora emails them an invite to set their own password. If that email already has a Rovora account they get an invitation instead and join once they accept — see "Invitations" on the Drivers page ("Cancel" withdraws it). A driver already in your list without a login (e.g. imported from Bolt): open their page and use "Invite to the Driver App" → "Send invite". For a driver who already has a login, an admin can set a new password under "Account Security" → "Reset Password".',
  },
  {
    id: 'archive-restore-driver',
    title: 'Archive or restore a driver who left',
    keywords: ['archive', 'restore', 'driver left', 'remove driver', 'deactivate', 'former driver', 'unarchive', 'delete driver'],
    href: '/fleet/drivers',
    perm: ['drivers', 'delete'],
    adminOnly: true,
    body: 'Open the driver (Operations → Drivers), scroll to "Archive Driver" at the bottom and click "Archive driver" → "Yes, archive". They can no longer sign in, any open shift is ended and their vehicles are freed, but their shifts, earnings, settlements and stats stay in your reports and they stop counting toward your plan\'s driver limit. To bring them back, open the "Archived" tab on Drivers, open the driver and click "Restore driver" → "Yes, restore". "Remove Driver" deletes permanently.',
  },

  // ───────────────────────────── Vehicles ─────────────────────────────
  {
    id: 'add-vehicle',
    title: 'Add a vehicle',
    keywords: ['vehicle', 'car', 'add vehicle', 'new vehicle', 'register car', 'add car', 'plate', 'registration'],
    href: '/fleet/vehicles',
    perm: ['vehicles', 'create'],
    adminOnly: true,
    body: 'Go to Operations → Vehicles and click "Add vehicle" (or "New" → "New vehicle" in the top bar). Enter "Registration Number", "Make" and "Model" (required), plus year, colour, "Current Mileage (km)" and status. Add the insurance and road licence expiry dates, optionally choose an "Assigned Driver" and press +, then click "Create Vehicle". Document files can be uploaded once the vehicle is saved. Admins can add vehicles, and so can staff if the fleet allows it in Admin → Permissions.',
  },
  {
    id: 'assign-driver-vehicle',
    title: 'Assign a driver to a vehicle',
    keywords: ['assign', 'assign driver', 'assign vehicle', 'link car', 'which car', 'driver car', 'unassign'],
    href: '/fleet/drivers',
    perm: ['drivers', 'edit'],
    adminOnly: true,
    body: 'Open the driver (Operations → Drivers → click their name). In "Assigned Vehicles" choose a car in "Select vehicle to add...", click "Add", then "Save Assignments". Remove one with ✕ and save again. A driver can have more than one car. You can also pick an "Assigned Driver" when adding a vehicle, or an "Assigned Vehicle" when adding a driver. For day-by-day planning use Rosters instead.',
  },

  // ───────────────────────────── Bolt ─────────────────────────────
  {
    id: 'import-from-bolt',
    title: 'Import drivers and cars from Bolt',
    keywords: ['bolt', 'import', 'connect bolt', 'bolt api', 'client id', 'client secret', 'fleet portal', 'bring drivers', 'import cars'],
    href: '/fleet/bolt',
    adminOnly: true,
    body: 'Click "Import from Bolt" on the dashboard checklist — a pop-up walks you through it (or use Financial → Bolt, or Admin → Integrations → Bolt → "Open"). First get a key: in the Bolt Fleet Portal (fleets.bolt.eu) open Settings → Fleet API keys (v2), click "Create API key" (leave Companies and Endpoints on All) and copy the "Client ID" and "Client secret". Paste both, click "Connect Bolt", then "Import everything" or "Let me choose". Drivers get the car they drive on Bolt. No key to hand? "I\'ll do this later".',
  },
  {
    id: 'bolt-new-members-undo',
    title: 'New Bolt drivers ("Ask me first") and undoing an import',
    keywords: ['bolt', 'ask me first', 'new on bolt', 'undo import', 'undo', 'automatically', 'new bolt driver', 'bolt joiners'],
    href: '/fleet/bolt',
    adminOnly: true,
    module: 'bolt',
    body: 'On Financial → Bolt, "When someone new joins your Bolt fleet" decides what happens later: "Ask me first" (recommended) notifies admins and lists them under "New on Bolt" to "Add" or "Don’t add"; "Add them automatically" adds them within the hour; "Do nothing" leaves it to you. To take an import back, click "Undo this import" (or "Undo" by "Last import") within 24 hours. Imported drivers have no Rovora login yet — invite each one from their page ("Invite to the Driver App").',
  },
  {
    id: 'bolt-rides-earnings',
    title: 'Bolt rides and earnings page',
    keywords: ['bolt', 'rides', 'bolt earnings', 'fares', 'tips', 'acceptance rate', 'online now', 'bolt trips', 'sync', 'suspended'],
    href: '/fleet/bolt',
    adminOnly: true,
    module: 'bolt',
    body: 'Financial → Bolt shows your Bolt account in Rovora, refreshed every hour ("Sync now" updates it straight away). Tabs: Overview (headline numbers, who is online on Bolt now, fares by day), Drivers (rides, acceptance, fares, tips), Revenue (by day and hour, how riders paid), Trips (every ride offer) and Vehicles (per car, plus anything Bolt suspended). Pick "Today", "7 days", "4 weeks" or your own dates and click "Show". Fares are before Bolt\'s commission and don\'t fill settlements automatically.',
  },

  // ───────────────────────────── Rosters & shifts ─────────────────────────────
  {
    id: 'create-roster',
    title: 'Create and publish a weekly roster',
    keywords: ['roster', 'schedule', 'rota', 'weekly roster', 'publish roster', 'plan week', 'notify drivers', 'copy roster'],
    href: '/fleet/rosters',
    perm: ['rosters', 'create'],
    adminOnly: false,
    module: 'rostering',
    body: 'Open Operations → Rosters and click "New roster" (or "New" → "New roster" in the top bar). Pick "Week Starting", add a "Title" and optional notes. In the grid choose a driver for each vehicle and day; + in a cell adds a second driver. "Save Draft" keeps it private; "Save & Publish" publishes it and notifies the drivers on it, who see it under "My Roster" in the driver app. A published roster shows "Republish & Notify" after edits. "Copy to next week" on a roster card starts next week from it.',
  },
  {
    id: 'who-is-on-shift',
    title: 'See who is on shift',
    keywords: ['shift', 'on shift', 'clocked in', 'who is working', 'live shifts', 'shift history', 'clock in', 'hours'],
    href: '/fleet/shifts',
    adminOnly: false,
    module: 'rostering',
    body: 'Operations → Shifts lists every clock-in and clock-out. Choose "Today", "This week" or "Last 14d", filter by driver or by "Live" / "Completed", and open a shift with "View shift details" (vehicle, starting mileage, pre-shift checks, photos). Live shifts are marked LIVE. You can also use the "On shift" tab on Operations → Drivers, or the Live Map. Set which period Shifts opens on in Settings → Preferences ("Shifts opens on").',
  },
  {
    id: 'start-end-shift-mileage',
    title: 'Start or end a shift and record mileage',
    keywords: ['start shift', 'end shift', 'go online', 'mileage', 'odometer', 'km', 'forgot to end shift', 'edit shift', 'clock out'],
    href: '/fleet/shifts',
    adminOnly: false,
    module: 'rostering',
    body: 'Drivers start in the driver app with "Start Shift": pick the vehicle, enter "Current Mileage", tick the "Pre-Shift Checklist", add photos and tap "Start Shift". To finish they tap "End shift", enter "Odometer now (km)" and tap "End shift". If a driver forgets, open the shift on Operations → Shifts, click "Edit Shift", fill in "End Time" and the ending mileage, then "Save Changes". Admins choose checks, photos and whether end mileage is required in Settings → Shifts.',
  },

  // ───────────────────────────── Tracking ─────────────────────────────
  {
    id: 'live-map',
    title: 'Live map and driver tracking',
    keywords: ['live map', 'tracking', 'gps', 'where are drivers', 'location', 'map', 'zones', 'geofence', 'speeding', 'route', 'who is online', 'live now'],
    href: '/fleet/tracking',
    adminOnly: false,
    module: 'tracking',
    body: 'Tracking → Live Map shows drivers sharing their location from the driver app during a shift, with speed, battery and today\'s route ("Show today\'s route"). Tabs: Drivers, Zones and Activity (speeding, signal and battery alerts), plus Cars once GPS trackers are connected. Admins add zones with "+ New zone": click the map, name it, choose enter/leave alerts and "Save zone". Location sharing, the speed limit and the map\'s start view are in Settings → Live Map. For a quick look without leaving the dashboard, the "Live now" card (next to Earnings) shows a small map, who\'s on shift and what they\'re doing, drivers who need attention, the latest alerts, today\'s totals and, for admins with Bolt connected, who\'s on a ride; click a driver to find them on the map, or "Live map" to open this page.',
  },
  {
    id: 'trips',
    title: 'View driver trips',
    keywords: ['trips', 'journeys', 'trip history', 'distance', 'km driven', 'where did driver go', 'routes'],
    href: '/fleet/trips',
    adminOnly: false,
    module: 'tracking',
    body: 'Tracking → Trips rebuilds journeys from each driver\'s GPS trail. Pick a day and a driver (or "All drivers") to see the trips, distance driven and time spent driving and waiting. Trips are compiled once an hour, so the latest journeys can take up to an hour to appear.',
  },
  {
    id: 'safety-scores',
    title: 'Driver safety scores',
    keywords: ['safety', 'safety score', 'harsh braking', 'speeding', 'driving behaviour', 'acceleration', 'cornering', 'weekly safety report'],
    href: '/fleet/safety',
    adminOnly: false,
    module: 'tracking',
    body: 'Tracking → Safety scores each driver out of 100 for the last 7 days, from GPS speeding and the driver app\'s motion sensor (sharp braking, rapid acceleration, sharp cornering), weighted per 100 km. Lowest scores are listed first; click a driver ("Details →") to see each event on a map. Admins set the "Good" and "Fair" thresholds and the Monday "Weekly safety report" in Settings → Live Map → Safety scores. Harsh-driving detection needs the mobile driver app.',
  },
  {
    id: 'gps-trackers',
    title: 'Connect GPS trackers',
    keywords: ['gps tracker', 'gps trackers', 'connect gps', 'telematics', 'traccar', 'flespi', 'wialon', 'navixy', 'samsara', 'geotab', 'mapon', 'teltonika', 'tracker', 'trackers'],
    href: '/fleet/gps',
    adminOnly: true,
    body: 'Admins open Admin → Integrations and click "Open" on their GPS platform\'s card (Traccar, flespi, Wialon, Navixy, Samsara, Geotab or Mapon; Teltonika trackers work through flespi, Traccar or Wialon). Enter the details it asks for ("Where do I find this?" explains) and click "Connect …". Trackers are matched to cars by number plate; change any in the "In vehicle" column. Cars then show on the Live Map, and "GPS Trackers" appears under Tracking in the sidebar.',
  },

  // ───────────────────────────── Maintenance ─────────────────────────────
  {
    id: 'log-service',
    title: 'Log a service or repair',
    keywords: ['service', 'maintenance', 'repair', 'oil change', 'log service', 'schedule service', 'next service', 'garage'],
    href: '/fleet/services',
    perm: ['services', 'create'],
    adminOnly: false,
    module: 'maintenance',
    body: 'Open Maintenance → Services and click "Schedule service" (or "New" → "New service", or "+ Add Service" on a vehicle\'s Service tab). Choose the "Vehicle", "Service Date", "Service Type" and "Mileage at Service (km)", then optionally "Next Service Mileage (km)", "Next Service Date", cost, provider, description and parts replaced, and click "Add Service". The Services page shows overdue, scheduled and completed jobs and a "Due soon" list by distance to the next service.',
  },
  {
    id: 'service-due-km',
    title: 'Set when a service counts as due soon',
    keywords: ['service due', 'due soon', 'service km', 'service interval', 'service warning', 'mileage threshold'],
    href: '/fleet/settings',
    perm: ['settings', 'edit'],
    adminOnly: true,
    module: 'maintenance',
    body: 'Go to Settings → Maintenance → Servicing → "Service due soon within" (default 2,000 km, from 100 to 20,000). When a vehicle is this close to its "Next Service Mileage" it turns amber on Services and its profile, and the start-of-shift check warns. Enter the number and click "Save". The gear icon in the top bar on the Services page opens the same tab.',
  },
  {
    id: 'report-damage',
    title: 'Report and track a damage',
    keywords: ['damage', 'scratch', 'dent', 'accident', 'report damage', 'repair cost', 'bodywork'],
    href: '/fleet/damages',
    perm: ['damages', 'create'],
    adminOnly: false,
    module: 'maintenance',
    body: 'Open Maintenance → Damages and click the vehicle (or "Damages" on a vehicle\'s page). Click a zone on the car diagram or "+ Add Damage", choose the "Zone" and "Severity", describe it, set the status (Open, Monitoring or Repaired), add a repair cost, notes and photos, and click "Add Damage". Use "Edit" on a damage card to update it, e.g. mark it Repaired. Drivers can also attach damage photos when they start a shift.',
  },
  {
    id: 'parts-inventory',
    title: 'Track spare parts (inventory)',
    keywords: ['parts', 'inventory', 'stock', 'spare parts', 'low stock', 'restock', 'tyres', 'filters'],
    href: '/fleet/parts',
    adminOnly: false,
    module: 'parts',
    body: 'Maintenance → Parts ("Parts & Inventory") is your spare-parts stock list. Click "Add part", fill in "Name", part number, category, "Quantity in stock", "Low-stock alert at", unit cost, supplier and storage location, then "Save part". Click "Use" on a part to log what was taken ("Quantity used", optional vehicle and note → "Log usage"), and "Add stock" to restock. Parts at or below their alert level show under "Low stock".',
  },

  // ───────────────────────────── Documents & reminders ─────────────────────────────
  {
    id: 'documents-expiry',
    title: 'Driver and vehicle documents and expiry dates',
    keywords: ['documents', 'expiry', 'licence', 'license', 'id card', 'police conduct', 'insurance', 'road licence', 'expiring', 'upload document'],
    href: '/fleet/drivers',
    perm: ['drivers', 'edit'],
    adminOnly: true,
    body: 'On a driver\'s page, click a date under "ID & License" to set ID card, licence, police conduct or TAG licence expiry, and upload photos under "Documents & Attachments". For a vehicle, open its "Documents" tab for insurance and road licence expiry and files. Documents turn amber as expiry nears and red when urgent or expired, and appear under "Expiring soon" on the dashboard. Only admins can change the dates (staff can view them); the warning window is in Settings → Documents.',
  },
  {
    id: 'document-warning-days',
    title: 'Change when document expiry warnings start',
    keywords: ['warning days', 'expiry warning', 'document reminder', 'days before expiry', 'expiring soon', 'urgent'],
    href: '/fleet/settings',
    perm: ['settings', 'edit'],
    adminOnly: true,
    body: 'Go to Settings → Documents → Document expiry. "Warn before a document expires" (default 30 days, 7–180) sets when ID cards, licences, police conduct, insurance and road licences turn amber and show in "Expiring soon". "Urgent when this close" (default 7) turns them red, and "Keep alerting about expired documents for" (default 90) stops alerts for long-expired ones. Enter a number and click "Save".',
  },
  {
    id: 'reminders',
    title: 'Reminders and to-dos',
    keywords: ['reminder', 'to-do', 'todo', 'task', 'recurring task', 'assign task', 'due date'],
    href: '/fleet/reminders',
    perm: ['reminders', 'create'],
    adminOnly: false,
    module: 'reminders',
    body: 'Admin → Reminders is your to-do list. Click "Add reminder", enter a "Title" and optionally a description, "Due date", "Remind me at", "Priority", who to "Assign to" and a "Recurring" schedule (Daily, Weekly, Monthly or Yearly), then click "Create". Tick the circle to mark it done. Staff see reminders they created or are assigned; what they can add or edit follows Admin → Permissions → Reminders.',
  },

  // ───────────────────────────── Communication ─────────────────────────────
  {
    id: 'messages',
    title: 'Chat with drivers (Messages)',
    keywords: ['message', 'chat', 'whatsapp', 'group chat', 'announcement', 'talk to driver', 'dm'],
    href: '/fleet/messages',
    adminOnly: false,
    module: 'messaging',
    body: 'Open Messages (top of the sidebar, or the chat icon in the top bar). Click "New chat" (+), then "Message someone" for a one-to-one chat, or "New group": give it a "Group name", tick "Announcements only" if only managers should post, pick people ("Add all drivers" selects every driver) and click "Create group". You can send photos and files. Whether drivers may message each other privately is set in Settings → Messages.',
  },
  {
    id: 'notify-drivers',
    title: 'Send a notification to drivers',
    keywords: ['notify', 'notification', 'push', 'broadcast', 'send message to all', 'email drivers', 'alert drivers', 'notification rules'],
    href: '/fleet/notifications',
    perm: ['notifications', 'create'],
    adminOnly: true,
    module: 'reminders',
    body: 'Admins open Admin → Notify. On "Send Notification" enter a "Title" and "Message", an optional link, tick the channels (Dashboard Notification, Push Notification, Email) and choose "Recipients" — All Active Drivers, All Admins & Staff, Everyone or Specific Drivers — then click "Send Notification". "Automated Rules" → "+ Add Rule" sets up automatic alerts for document expiry, services due, shift reminders and roster changes; "History" shows what was sent.',
  },

  // ───────────────────────────── Settlements & money ─────────────────────────────
  {
    id: 'settlement-setup',
    title: 'Set up how you pay drivers',
    keywords: ['pay drivers', 'pay setup', 'settlement setup', 'commission', 'split', 'hourly wage', 'weekly wage', 'rent', 'payslip', 'guided setup'],
    href: '/fleet/settlements/setup',
    adminOnly: true,
    module: 'settlements',
    body: 'Open Financial → Settlements and click "Set up how I pay drivers" (or "Set up pay" on the dashboard checklist). The guided setup asks "How do you pay your drivers?" — "Share of earnings", "Hourly wage", "Fixed weekly wage" or "Wage + commission" — then platforms, tips, cash, tax and weekly charges, and shows an "Example payslip". Click "Continue →" through the steps and "Finish setup". Change it later under "Settlement rules", where "✨ Guided setup" runs it again.',
  },
  {
    id: 'settlement-rules',
    title: 'Edit settlement rules, presets and platforms',
    keywords: ['settlement rules', 'preset', 'driver share', 'platform fee', 'add platform', 'recurring deduction', 'weekly rent', 'tax', 'uber', 'freenow'],
    href: '/fleet/settlements/settings',
    adminOnly: true,
    module: 'settlements',
    body: 'Open Financial → Settlements → "Settlement rules" (or Settings → Settlements → "Open settlement rules"). "Presets" set the driver share, platform fee, tips, campaigns, tax and weekly rent ("+ New preset", "Save preset"); "Driver assignment" picks each driver\'s preset and the fleet default; "Platforms" adds ride platforms ("+ Add platform"); "Recurring deductions & bonuses" ("+ New rule") adds charges or bonuses to every settlement.',
  },
  {
    id: 'run-settlement',
    title: 'Run a weekly settlement',
    keywords: ['settlement', 'run settlement', 'pay week', 'driver balance', 'payout', 'finalize', 'mark paid', 'payslip pdf'],
    href: '/fleet/settlements',
    adminOnly: true,
    module: 'settlements',
    body: 'Open Financial → Settlements and pick a month and week — or click "New Week", use "Quick pick" or set "Starts"/"Ends", and click "Continue". Choose a driver, enter each platform\'s gross, tips, cash and campaigns (hours fill in from shifts on hourly pay), check the balance, then "Save Draft" or "Save & Finalize". Tick "Paid" once paid, or select several and "Mark paid". "Export PDF" makes payslips. Drivers see a settlement in their app once it\'s finalized.',
  },
  {
    id: 'import-earnings-csv',
    title: 'Import driver earnings from a CSV',
    keywords: ['import earnings', 'csv', 'upload earnings', 'bolt csv', 'uber csv', 'platform export', 'import settlements'],
    href: '/fleet/settlements',
    adminOnly: true,
    module: 'settlements',
    body: 'In Financial → Settlements open the week and click "Import CSV". Choose the "Platform" (your fleet\'s platforms; by default Bolt, Uber and Ecabs), upload the weekly per-driver CSV export from that platform\'s fleet portal and set "Which column is which?" (driver name and gross fare required; tips, cash and campaigns optional). Check each row is matched to a driver, click "Stage …", then "Create N drafts". Nothing is saved until the drafts are created.',
  },
  {
    id: 'adjustments',
    title: 'Add a bonus, deduction or other adjustment',
    keywords: ['adjustment', 'bonus', 'deduction', 'fine', 'reimbursement', 'expense', 'compensation', 'one-off'],
    href: '/fleet/adjustments',
    adminOnly: true,
    module: 'settlements',
    body: 'Financial → Adjustments holds one-off amounts for drivers. Click "New adjustment", choose the "Driver" and "Type" (Bonus, Deduction, Expense, Reimbursement, Compensation or Other), enter "Amount", "Date" and "Description" (plus an optional internal note) and click "Add adjustment". "Settlement impact" shows whether it adds to or takes from pay, and which settlement week it goes on (the week that covers its date). If that week is already saved but not paid, the settlement updates straight away; if it is already paid, the adjustment is not counted, so pick a date in an unpaid week. Repeating charges or bonuses go under Settlements → "Settlement rules" → "Recurring deductions & bonuses".',
  },
  {
    id: 'bookkeeping',
    title: 'Record income and expenses (Bookkeeping)',
    keywords: ['bookkeeping', 'expense', 'income', 'ledger', 'receipt', 'cost', 'add expense', 'accountant', 'csv export'],
    href: '/fleet/earnings',
    adminOnly: true,
    module: 'bookkeeping',
    body: 'Financial → Bookkeeping is your running ledger. Click "Add expense" or "Income" (or "New" in the top bar), enter the amount, pick "When", choose the category under "What was it?", and optionally add a description, receipt photo, vehicle and driver, then "Save expense" / "Save income" (or "Save & add another"). Filter by period, type or category, search, and click "CSV" to download what\'s listed for your accountant.',
  },
  {
    id: 'bookkeeping-categories',
    title: 'Manage income and expense categories',
    keywords: ['category', 'categories', 'expense category', 'income category', 'fuel', 'hide category'],
    href: '/fleet/earnings',
    adminOnly: true,
    module: 'bookkeeping',
    body: 'In Financial → Bookkeeping click "Categories" (or "Manage categories" in the add form). Under Income or Expenses type a new name ("Name it — e.g. Fuel") and click "Add", or one-click a suggestion under "Common categories". "Hide" removes a category from new transactions without changing past ones; "Show" brings it back.',
  },
  {
    id: 'recurring-costs',
    title: 'Set up recurring vehicle costs',
    keywords: ['recurring cost', 'vehicle cost', 'lease', 'insurance payment', 'road tax', 'monthly cost', 'overhead', 'repeating expense'],
    href: '/fleet/earnings',
    adminOnly: true,
    module: 'bookkeeping',
    body: 'In Financial → Bookkeeping click "Recurring costs" → "+ Add". Choose a "Vehicle" (or "Whole fleet (overhead)"), the expense category it "Books to", the amount and how often it\'s "Charged" (per week, month or year), the "First due date" and an optional end date, then "Add cost". Rovora posts an expense line on every due date by itself — marked "Auto" in the ledger — and upcoming ones show under "Coming up". A vehicle\'s "Costs" tab lists its bookkeeping lines.',
  },
  {
    id: 'financials',
    title: 'Financial reports and accounting exports',
    keywords: ['financials', 'profit', 'report', 'p&l', 'xero', 'quickbooks', 'export', 'margin', 'driver performance'],
    href: '/fleet/financials',
    adminOnly: true,
    module: 'bookkeeping',
    body: 'Financial → Financials charts your money over time. "Fleet" is built from your Bookkeeping ledger (income vs expenses, profit, margins, expense mix); "Drivers" compares drivers\' gross, net and payout from settlements. Set the date range and "Group By" (Weekly, Monthly, Quarterly, Yearly or All time). Buttons export "Export Summary CSV", "Export Journal CSV", and bank-format "Xero CSV" and "QuickBooks CSV" files to import into your accounting software.',
  },

  // ───────────────────────────── Team & access ─────────────────────────────
  {
    id: 'add-staff',
    title: 'Add a staff member',
    keywords: ['staff', 'add staff', 'invite staff', 'manager', 'dispatcher', 'team member', 'user', 'role'],
    href: '/fleet/staff',
    adminOnly: true,
    body: 'Admins go to Operations → Staff and click "Invite member" (or "New" → "New staff member"). Choose "Invite new staff member", enter their "Email Address" and name and click "Create Staff" — they get an email to set their own password. Or choose "Use existing driver account" and "Grant Staff Access" to make a driver a manager too (also on the driver\'s page under "Staff Access"). Staff run day-to-day operations but don\'t see admin areas like Bookkeeping, Settlements, Integrations or Settings.',
  },
  {
    id: 'staff-permissions',
    title: 'Set what staff and drivers can do (Permissions)',
    keywords: ['permissions', 'roles', 'access', 'what staff can see', 'restrict', 'rights'],
    href: '/fleet/permissions',
    adminOnly: true,
    body: 'Admins open Admin → Permissions ("Role Permissions"). Pick the "Staff" or "Driver" role, then switch View, Create, Edit and Delete on or off for each area (Dashboard, Drivers, Vehicles, Shifts, Rosters, Services, Damages, Notifications, Reports, Settings, Reminders). "Enable All" / "Disable All" change everything at once. Locked cells show "Always" or a dash (hover for why). Click "Save Changes" — it takes effect straight away, everywhere (pages, buttons, the menu and Rovora AI). Admins always have full access; logins, passwords, billing and money pages stay with admins.',
  },

  // ───────────────────────────── Modules, integrations, API ─────────────────────────────
  {
    id: 'modules-on-off',
    title: 'Turn modules on or off',
    keywords: ['modules', 'turn off', 'turn on', 'enable', 'disable', 'features', 'hide menu', 'apps'],
    href: '/fleet/integrations',
    adminOnly: true,
    body: 'Admins open Admin → Integrations ("Modules & integrations"). Under "Your modules" flip the switch on Settlements, Bookkeeping, Rostering, Messages, Live Tracking, Maintenance, Parts & Inventory, Reminders or Rovora AI. Turning one off hides its pages for everyone; nothing is deleted and you can switch it back any time. Dashboard, Drivers, Vehicles, Staff, Settings and Billing are always included. Bolt and GPS trackers switch on when you connect them.',
  },
  {
    id: 'integrations-list',
    title: 'Which integrations are available',
    keywords: ['integrations', 'connect', 'xero', 'quickbooks', 'google', 'uber', 'gps', 'bolt', 'third party'],
    href: '/fleet/integrations',
    adminOnly: true,
    body: 'Admin → Integrations → "Third-party integrations" lists what works today: GPS & telematics (Wialon, Traccar, flespi, Teltonika trackers, Navixy, Samsara, Geotab, Mapon), Bolt, Xero and QuickBooks CSV exports, CSV download, the Rovora API, Google sign-in and email notifications. Click "Open" on a card to set it up. Need something else? Use "Tell us which one" or see the roadmap.',
  },
  {
    id: 'api-keys',
    title: 'Create an API key (Rovora API)',
    keywords: ['api', 'api key', 'rest api', 'developer', 'integration', 'token', 'openapi'],
    href: '/fleet/api',
    adminOnly: true,
    body: 'Admins open Admin → API and click "Create an API key". Give it a "Name", tick Read/Write "Permissions" per area, choose when it "Expires" (90 days, 1 year or Never) and optionally "Allowed IPs", then "Create key". Copy the key straight away — it is only shown once. "Revoke" stops a key immediately and "Read the docs" opens the API reference. The API is only on plans that include it — not during the free period.',
  },

  // ───────────────────────────── Settings ─────────────────────────────
  {
    id: 'fleet-name-details',
    title: 'Change your fleet name and business details',
    keywords: ['fleet name', 'company name', 'rename', 'vat', 'address', 'contact details', 'business details'],
    href: '/fleet/settings',
    perm: ['settings', 'edit'],
    adminOnly: true,
    body: 'Admins go to Settings → General → Fleet details. Change "Fleet name" (shown across the dashboard and driver app), and optionally the legal name and VAT number printed on settlement PDFs, plus the office email, phone, website and address shown to drivers. Click "Save fleet details". Your sign-in address doesn\'t change. A fleet whose owner pressed "Skip for now" at sign-up is called "Default Fleet" until renamed here — the dashboard checklist shows "Give your fleet a name" until then.',
  },
  {
    id: 'branding',
    title: 'Add your logo and brand colour',
    keywords: ['logo', 'branding', 'brand colour', 'color', 'colours', 'customise', 'white label'],
    href: '/fleet/settings',
    perm: ['settings', 'edit'],
    adminOnly: true,
    body: 'Admins go to Settings → Branding. Under "Logo" click "Upload logo" (PNG, JPG, WebP or SVG, up to 2 MB); it shows at the top-left of every page. Use "Replace logo" or "Remove" to change it. Under "Brand colour" pick a colour or type a hex code and click "Save colour" ("Reset" goes back to the default). The colour is used for buttons, links and highlights.',
  },
  {
    id: 'currency-number-format',
    title: 'Change currency and number format',
    keywords: ['currency', 'euro', 'pound', 'dollar', 'money format', 'decimal', 'number style', 'symbol'],
    href: '/fleet/settings',
    perm: ['settings', 'edit'],
    adminOnly: true,
    body: 'Admins go to Settings → General → Money. "Currency" sets the currency for settlements, payslip PDFs, bookkeeping, adjustments and the dashboard; "Number style" sets the thousands and decimal marks and where the symbol goes (e.g. €1,234.56 or 1.234,56 €). Changes save as soon as you pick. Changing currency only changes the symbol — amounts already recorded aren\'t converted.',
  },
  {
    id: 'theme-preferences',
    title: 'Switch light or dark mode and other preferences',
    keywords: ['dark mode', 'light mode', 'theme', 'appearance', 'preferences', 'start page', 'email alerts'],
    href: '/fleet/settings',
    adminOnly: false,
    body: 'Go to Settings → Preferences → Appearance → "Theme" and choose "Dark", "Light" or "System". It only changes Rovora for you and follows you to any device. Quick switch: click your avatar (top right) and use the sun/moon toggle by "Appearance". Preferences also sets your "Start page", alert emails and push, and how lists open. Staff reach Preferences from the gear icon on pages like Drivers or Shifts.',
  },
  {
    id: 'page-settings-gear',
    title: 'Find the settings for a page',
    keywords: ['settings', 'gear', 'configure', 'options', 'where is setting', 'page settings'],
    href: '/fleet/settings',
    adminOnly: false,
    body: 'On pages that have settings (e.g. Live Map, Shifts, Rosters, Drivers, Services, Settlements, Bookkeeping), click the gear icon in the top bar to jump to that page\'s tab in Settings, with a "Back to …" link to return. Admins can also open Admin → Settings: tabs General, Branding, Documents, Maintenance, Live Map, Shifts, Messages, Notifications, Settlements and Preferences (some only show when their module is on). Staff only get Preferences.',
  },

  // ───────────────────────────── Billing ─────────────────────────────
  {
    id: 'free-period',
    title: 'Free period: how long it lasts and what happens when it ends',
    keywords: ['free trial', 'trial', 'free period', 'trial ends', 'expired', 'days left', 'locked', 'free', 'card', 'charged', 'cancel'],
    href: '/fleet/billing',
    adminOnly: false,
    body: 'New fleets start with a free period, usually 30 days, and nothing is charged during it. A strip at the top of the screen counts the free days left, and Billing and plan shows the end date; admins also get an email a few days before it ends. What happens at the end depends on how the fleet signed up. If a card was added at sign-up, the plan picked then is charged automatically when the free period ends; to avoid that, an admin cancels from Billing and plan any time before the end date and pays nothing (the plan can also be switched there during the free period). If no card was added, nothing is charged: the dashboard is locked behind "Your free period has ended" until an admin chooses a plan, and the API switches off. Admins open it from the avatar menu → "Billing and plan".',
  },
  {
    id: 'choose-upgrade-plan',
    title: 'Choose, upgrade or change your plan',
    keywords: ['billing', 'plan', 'upgrade', 'subscription', 'pricing', 'invoice', 'payment method', 'card', 'cancel'],
    href: '/fleet/billing',
    adminOnly: true,
    body: 'Click your avatar (top right) → "Billing and plan", then "Choose a plan" (or "Change plan"); "Choose a plan →" in the top strip goes there too. Click "Choose …" on a plan — the recommended one fits your fleet, and plans that can\'t hold it say "Too small for your fleet". "Manage payment method" (or "Manage billing · update card or cancel") updates your card or cancels. Invoices are listed on Billing and plan. Staff can view it but only admins can change the plan.',
  },

  // ───────────────────────────── Getting around ─────────────────────────────
  {
    id: 'getting-started-checklist',
    title: 'Getting-started checklist on the dashboard',
    keywords: ['getting started', 'checklist', 'setup', 'onboarding', 'first steps', 'import from bolt'],
    href: '/fleet',
    adminOnly: true,
    body: 'New fleets see "Get your fleet up and running" at the top of the Dashboard (admins only). It ticks itself off as you go: "Add your first driver", "Add your first vehicle", "Set up how you pay drivers" and "Run your first settlement" (the last two only with Settlements on). An empty fleet also gets "Import from Bolt" to add every Bolt driver and car at once. Close it with ✕; once dismissed it stays hidden in that browser.',
  },
  {
    id: 'replay-tour',
    title: 'Watch the welcome video or replay the dashboard tour',
    keywords: ['tour', 'help', 'walkthrough', 'guide', 'tutorial', 'help and tour', 'video', 'demo', 'how it works', 'welcome video'],
    href: '/fleet',
    adminOnly: false,
    body: 'Click your avatar (top right) and choose "Help and tour". It opens the one-minute welcome video (the dashboard, adding drivers and cars, planning the roster and the driver app) — press "Watch the 1-minute tour". Under it, "Or click through a guided tour of the dashboard" steps through the real sidebar instead; close that with the ✕ ("Skip tour"). New admins are offered the video once, right after creating their fleet ("Skip for now" closes it).',
  },
  {
    id: 'command-palette',
    title: 'Search and jump anywhere (⌘K)',
    keywords: ['search', 'find driver', 'find plate', 'cmd k', 'ctrl k', 'command palette', 'jump to page', 'shortcut'],
    href: '/fleet',
    adminOnly: false,
    body: 'Press ⌘K (Mac) or Ctrl+K (Windows), or click "Search drivers, plates, settlements…" in the top bar (the magnifier icon on a phone). Type a driver\'s name, a number plate or a page name and press Enter to jump there. With Rovora AI switched on, a row offers "Ask Rovora AI" with what you typed.',
  },
  {
    id: 'quick-buttons',
    title: 'Pin quick buttons to the top bar',
    keywords: ['quick button', 'shortcut', 'pin', 'favourite', 'top bar', 'new button'],
    href: '/fleet',
    adminOnly: false,
    body: 'On a computer, click "Add quick button" at the left of the top bar and pick up to four shortcuts, such as Add an expense, New roster, Add a driver, Log a service, Driver balances or Live Map. They\'re saved to your account, so they follow you to other devices; once you have one, a small dashed + changes them. The "New" button in the top bar also creates drivers, vehicles, rosters, services, staff and bookkeeping entries.',
  },
  {
    id: 'switch-fleet',
    title: 'Switch between fleets',
    keywords: ['switch fleet', 'another fleet', 'multiple fleets', 'change company', 'organisation', 'org switcher'],
    href: '/fleet',
    adminOnly: false,
    body: 'If you belong to more than one fleet, click your fleet\'s name at the top of the sidebar and pick another under "Your fleets". You can\'t switch while on a shift with another fleet — end that shift first. An invitation to join another fleet shows as a banner on your dashboard ("Review →"). Creating an extra fleet yourself isn\'t available yet ("Add another fleet" is marked Soon).',
  },

  // ───────────────────────────── Driver app & support ─────────────────────────────
  {
    id: 'driver-app',
    title: 'What drivers can do in the driver app',
    keywords: ['driver app', 'mobile app', 'android', 'iphone', 'go online', 'my earnings', 'my roster', 'driver portal'],
    href: '/fleet/drivers',
    adminOnly: false,
    body: 'Drivers sign in with the login from their invite — on Android in the Rovora Driver app from Google Play, on iPhone at rovora.eu in the browser. They can "Start Shift" (vehicle, mileage, checks, photos) and "End shift", see "My Shifts", "My Roster" and their vehicles, check "My Earnings" and finalized "Settlements" (with PDF export), read "Notifications", chat in Messages, and update their phone, address and documents under "My Profile".',
  },
  {
    id: 'contact-support',
    title: 'Contact Rovora support',
    keywords: ['support', 'help', 'contact', 'email', 'problem', 'bug', 'talk to someone', 'human'],
    href: '/fleet',
    adminOnly: false,
    body: 'Email support@rovora.eu with your fleet name and what you were trying to do. For billing or plan questions use "Talk to us" on the billing page (hello@rovora.eu); to request a new integration use "Tell us which one" on Admin → Integrations. You can also reach the team at rovora.eu/contact.',
  },
]
