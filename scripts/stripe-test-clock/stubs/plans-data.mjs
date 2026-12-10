// Stand-in for lib/billing/plans-data: the plan list the script sets up.
export async function getPlans() {
  if (!globalThis.__plans) throw new Error('test-clock script: plans not set up');
  return globalThis.__plans;
}

export const getPublicPlans = getPlans;
