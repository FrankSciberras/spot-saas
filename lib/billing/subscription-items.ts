// =============================================================================
// STRIPE — WHICH LINE OF A SUBSCRIPTION IS WHICH
// =============================================================================
// A Rovora subscription is the plan's own line plus optional add-on lines, each
// on a product with a fixed id so it can be recognised without a DB lookup:
//   rovora_extra_vehicles_<plan>  vehicles beyond what the plan includes
//                                 (./vehicle-billing)
//   rovora_gps_trackers           trackers on Rovora's own GPS server
//                                 (./gps-billing)
// No imports beyond Stripe's types, so vehicle-billing and gps-billing can
// both use it without importing each other.
// =============================================================================

import type Stripe from 'stripe';

export const EXTRA_VEHICLE_PRODUCT_PREFIX = 'rovora_extra_vehicles_';
export const GPS_TRACKER_PRODUCT_ID = 'rovora_gps_trackers';

/** The product a subscription line belongs to. */
export function itemProductId(item: Stripe.SubscriptionItem): string | null {
  const product = item.price.product;
  return (typeof product === 'string' ? product : product?.id) ?? null;
}

/** Is this line the extra-vehicles add-on? */
export function isExtraVehicleItem(item: Stripe.SubscriptionItem): boolean {
  const id = itemProductId(item);
  return !!id && id.startsWith(EXTRA_VEHICLE_PRODUCT_PREFIX);
}

/** Is this line the Rovora GPS trackers add-on? */
export function isGpsTrackerItem(item: Stripe.SubscriptionItem): boolean {
  return itemProductId(item) === GPS_TRACKER_PRODUCT_ID;
}

/** The plan's own line: the first one that isn't an add-on. */
export function planItem(sub: Stripe.Subscription): Stripe.SubscriptionItem | undefined {
  return sub.items.data.find((it) => !isExtraVehicleItem(it) && !isGpsTrackerItem(it));
}
