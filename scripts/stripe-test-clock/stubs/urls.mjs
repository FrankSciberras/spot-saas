// Stand-in for lib/urls: Checkout return links point at the local app.
export function appUrl() {
  return (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
}

export function assetUrl(p = '') {
  return `${appUrl()}${p}`;
}
