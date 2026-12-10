import type { Metadata } from 'next';
import WelcomeHandoff from './WelcomeHandoff';

export const metadata: Metadata = {
  title: 'Welcome to Rovora',
  robots: { index: false, follow: false },
};

/**
 * Landing stop after a new fleet is created on the free plan (from /onboarding),
 * kept so Google Tag Manager can count the sign-up (see ../ThankYou.tsx). The
 * visitor sees it as the sign-up's loading card, not a page of its own
 * (WelcomeHandoff), then lands on the dashboard.
 * `?next=bolt` (the fleet said it works with Bolt) forwards to the dashboard
 * with the Bolt import pop-up open, so connecting brings the whole fleet in
 * without leaving the dashboard.
 * Only that one fixed value is honoured — never a free-form URL.
 */
export default async function WelcomeThankYouPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const { next } = await searchParams;
  return <WelcomeHandoff next={next === 'bolt' ? '/fleet?setup=bolt' : '/fleet'} />;
}
