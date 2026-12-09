import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, BackHandler, Platform, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Sentry from '@sentry/react-native';
import LocationAccessModal, { type ModalReason } from '../components/LocationAccessModal';
import {
  checkLocationAccess,
  fixLocationAccess,
  isBlocking,
  problemMessage,
  type LocationProblem,
} from '../lib/locationAccess';
import appConfig from '../app.json';
import { supabase } from '../lib/supabase';
import {
  isTracking,
  lastSendError,
  lastSentAt,
  reportDeviceHealth,
  startTracking,
  stopTracking,
  storedContext,
  trackingState,
  type TrackingContext,
} from '../lib/locationTask';
import { startMotionDetection } from '../lib/motionDetector';
import * as Notifications from 'expo-notifications';
import {
  forgetPushToken,
  getPushToken,
  registerShiftCheck,
  rememberDriver,
  setupNotifications,
} from '../lib/reminders';
import { colors } from '../lib/theme';

const PORTAL_URL = process.env.EXPO_PUBLIC_PORTAL_URL || 'https://rovora.eu/driver';
const PORTAL_ORIGIN = new URL(PORTAL_URL).origin;
const REMIND_SNOOZE_MS = 5 * 60_000;
const DAY_MS = 24 * 3600_000;

// The user id whose sign-in of the app's own we hold (see adoptSession).
const OWN_SESSION_KEY = 'rovora.ownSessionUser';
// The shift during which the driver switched sharing off themselves — the only
// time we ask before starting it again instead of just starting it.
const DRIVER_STOPPED_KEY = 'rovora.driverStoppedShift';
// "All the time" / precise location are suggestions now, not blockers: ask
// about each at most this often.
const SUGGESTION_GAP_MS: Record<'not_always' | 'approximate', number> = {
  not_always: 7 * DAY_MS,
  approximate: DAY_MS,
};

/** Whether to show the "all the time" / precise suggestion now (and note that we did). */
async function suggestionDue(problem: 'not_always' | 'approximate'): Promise<boolean> {
  const key = `rovora.suggested.${problem}`;
  try {
    const last = Number(await AsyncStorage.getItem(key)) || 0;
    if (Date.now() - last < SUGGESTION_GAP_MS[problem]) return false;
    await AsyncStorage.setItem(key, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

const isSuggestion = (reason: ModalReason | null): reason is 'not_always' | 'approximate' =>
  reason === 'not_always' || reason === 'approximate';

/**
 * The whole driver experience is the Rovora web portal in a WebView.
 * This native shell only adds what the web can't do:
 *  - background location tracking (commanded by the web page via postMessage)
 *  - the web page hands over its Supabase session, which the native client
 *    swaps for a sign-in of its own as the same user (adoptSession) — the
 *    driver signs in once, but the two halves never share tokens.
 */
export default function PortalScreen() {
  const insets = useSafeAreaInsets();
  const webViewRef = useRef<WebView>(null);
  const canGoBackRef = useRef(false);
  // Which driver row is active, as told by the web portal with the session. A
  // driver who works for two fleets has two driver rows; a bare user_id lookup
  // can't tell them apart (and .single() errors on two rows).
  const driverCtxRef = useRef<{ driverId: string; organizationId: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  // The location modal: a location-access problem (a start is then pending
  // until the driver fixes it — re-checked when they come back from Settings),
  // or 'sharing_off' (on shift, access is fine, but sharing isn't running).
  const [modalReason, setModalReason] = useState<ModalReason | null>(null);
  const modalReasonRef = useRef<ModalReason | null>(null);
  const [fixing, setFixing] = useState(false);
  const pendingStartRef = useRef(false);
  const fixingRef = useRef(false);
  const verifyingRef = useRef(false);
  const nagRunningRef = useRef(false);
  // "Not now" / a manual stop quiets the on-shift reminder for a few minutes.
  const snoozeUntilRef = useRef(0);
  // The fleet's "Live location during shifts" setting, sent by the portal with
  // the session. Off = no on-shift reminders (the portal also won't start
  // sharing at shift start). Defaults to on for older portal builds.
  const liveTrackingRef = useRef(true);
  // Sent with the status to the portal, which passes it to the fleet's Live
  // Map so they can see WHY a driver isn't sharing: the last location check's
  // result, and when the driver last tapped "Not now" (cleared once sharing).
  const lastAccessRef = useRef<{ access: LocationProblem | 'ok'; at: string } | null>(null);
  const promptDismissedAtRef = useRef<string | null>(null);
  // When sharing last restarted by itself after the phone had stopped it.
  const autoRestartedAtRef = useRef<string | null>(null);

  const showModal = useCallback((reason: ModalReason | null) => {
    modalReasonRef.current = reason;
    setModalReason(reason);
  }, []);

  // ---- Notifications → open the page they point at (e.g. a chat) ----------
  const portalLoadedRef = useRef(false);
  const pendingPathRef = useRef<string | null>(null);
  const openPortalPath = useCallback((path: unknown) => {
    // Same-site paths only ("/driver/messages?c=…"), never another site.
    if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) return;
    if (!portalLoadedRef.current) {
      pendingPathRef.current = path;
      return;
    }
    webViewRef.current?.injectJavaScript(`window.location.assign(${JSON.stringify(path)}); true;`);
  }, []);

  useEffect(() => {
    const sub = Notifications.addNotificationResponseReceivedListener((response) => {
      openPortalPath(response.notification.request.content.data?.url);
    });
    // Opened from a notification while the app was closed.
    void Notifications.getLastNotificationResponseAsync()
      .then((response) => {
        if (!response) return;
        openPortalPath(response.notification.request.content.data?.url);
        return Notifications.clearLastNotificationResponseAsync();
      })
      .catch(() => {});
    return () => sub.remove();
  }, [openPortalPath]);

  /** Link this phone to the signed-in account for instant chat notifications. */
  const registerPush = useCallback(async () => {
    const token = await getPushToken();
    if (!token) return; // this build has no push credentials yet
    // Posted from inside the portal so the website's own sign-in identifies the user.
    const body = JSON.stringify({ token, platform: Platform.OS });
    webViewRef.current?.injectJavaScript(
      `fetch('/api/push/device', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(body)} }).catch(function () {}); true;`
    );
  }, []);

  const sendStatus = useCallback(async (extraError?: string) => {
    // 'stalled' (registered but nothing arriving) counts as not sharing, so the
    // portal offers "Turn on" and the Live Map doesn't show a false "sharing".
    const state = await trackingState();
    const status = {
      tracking: state === 'on',
      stalled: state === 'stalled',
      lastSentAt: (await lastSentAt())?.toISOString() ?? null,
      error: extraError || (await lastSendError()),
      access: lastAccessRef.current?.access ?? null,
      accessCheckedAt: lastAccessRef.current?.at ?? null,
      promptDismissedAt: promptDismissedAtRef.current,
      autoRestartedAt: autoRestartedAtRef.current,
      appVersion: appConfig.expo.version,
      platform: Platform.OS,
    };
    // Double-stringify: the web side receives a JSON string in event.detail.
    webViewRef.current?.injectJavaScript(
      `window.dispatchEvent(new CustomEvent('rovora-native', { detail: ${JSON.stringify(JSON.stringify(status))} })); true;`
    );
  }, []);

  // While tracking, keep the web UI's "last update" fresh.
  useEffect(() => {
    const interval = setInterval(async () => {
      if (await isTracking()) void sendStatus();
    }, 5_000);
    return () => clearInterval(interval);
  }, [sendStatus]);

  // Device health: re-check GPS/permission whenever the app comes back to the
  // foreground, and once a minute while tracking. Also (re)start harsh-driving
  // detection — it doesn't survive an app restart on its own.
  useEffect(() => {
    const check = async () => {
      if (await isTracking()) {
        void reportDeviceHealth();
        void startMotionDetection();
      }
    };
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void check();
    });
    const interval = setInterval(() => void check(), 60_000);
    void check();
    return () => {
      sub.remove();
      clearInterval(interval);
    };
  }, []);

  // Android hardware/gesture back navigates the portal history first.
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (canGoBackRef.current) {
        webViewRef.current?.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, []);

  /**
   * Sign the app in from the portal's hand-over — with a sign-in of its OWN.
   * Sharing the portal's tokens (app ≤ 1.0.4) meant both halves refreshed one
   * sign-in: the phone refreshed it in the background during a shift, the
   * portal's copy was then used up, Supabase saw the reuse as a stolen token
   * and signed the driver out everywhere — which also stopped sharing.
   * The portal's tokens are now only used to fetch our own sign-in once
   * (/api/driver/app-session); we keep it, and its refreshes, to ourselves.
   * Falls back to the portal's tokens when that isn't possible (older portal
   * or server), as before.
   */
  const sessionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const mintPausedUntilRef = useRef(0);
  const adoptSession = useCallback(async (webAccess: string, webRefresh: string, userId: string | null) => {
    if (userId) {
      if ((await AsyncStorage.getItem(OWN_SESSION_KEY)) === userId) {
        // Refreshes our own sign-in if it's expired; null if it's been ended.
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user.id === userId) return;
      }
      if (Date.now() >= mintPausedUntilRef.current) {
        try {
          const res = await fetch(`${PORTAL_ORIGIN}/api/driver/app-session`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${webAccess}` },
          });
          if (res.ok) {
            const own = (await res.json()) as { access_token?: string; refresh_token?: string; user_id?: string };
            if (own.access_token && own.refresh_token && own.user_id === userId) {
              const { error } = await supabase.auth.setSession({
                access_token: own.access_token,
                refresh_token: own.refresh_token,
              });
              if (!error) {
                await AsyncStorage.setItem(OWN_SESSION_KEY, userId);
                return;
              }
            }
          } else if (res.status !== 401) {
            // No such endpoint yet, not a driver, rate limited… don't keep asking.
            mintPausedUntilRef.current = Date.now() + 10 * 60_000;
          }
        } catch {
          mintPausedUntilRef.current = Date.now() + 60_000; // offline — try again soon
        }
      }
    }
    await AsyncStorage.removeItem(OWN_SESSION_KEY);
    await supabase.auth.setSession({ access_token: webAccess, refresh_token: webRefresh });
  }, []);

  const resolveContext = useCallback(async (): Promise<TrackingContext | string> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) return 'Still connecting — try again in a few seconds.';
    // Prefer the active fleet's driver row (sent by the portal); fall back to
    // the first row for this login so a legacy portal build still works.
    const known = driverCtxRef.current;
    const driverQuery = supabase.from('drivers').select('id, organization_id');
    const { data: driver } = known
      ? await driverQuery.eq('id', known.driverId).maybeSingle()
      : await driverQuery.eq('user_id', session.user.id).limit(1).maybeSingle();
    if (!driver) return 'No driver profile found for this account.';
    const { data: shift } = await supabase
      .from('driver_shifts')
      .select('id')
      .eq('driver_id', driver.id)
      .is('end_time', null)
      .order('start_time', { ascending: false })
      .limit(1)
      .maybeSingle();
    return { driverId: driver.id, organizationId: driver.organization_id, shiftId: shift?.id ?? null };
  }, []);

  /**
   * Start sharing, from scratch (see startTracking's `fresh`). false = no
   * driver/session yet (status says why). Throws if the phone refused — the
   * reason is kept as the last error for the portal and the Live Map.
   */
  const beginTracking = useCallback(
    async (known?: TrackingContext): Promise<boolean> => {
      const ctx = known ?? (await resolveContext());
      if (typeof ctx === 'string') {
        void sendStatus(ctx);
        return false;
      }
      await startTracking(ctx, { fresh: true });
      await AsyncStorage.removeItem(DRIVER_STOPPED_KEY);
      promptDismissedAtRef.current = null;
      if (modalReasonRef.current === 'sharing_off') showModal(null);
      void sendStatus();
      return true;
    },
    [resolveContext, sendStatus, showModal]
  );

  // Start sharing (going online sends this too). Only location switched off or
  // not allowed at all stops it — then the modal, until it's fixed or the
  // driver taps "Not now". Anything else starts straight away, no taps; a
  // missing "all the time" / precise location is suggested afterwards, rarely.
  const handleStart = useCallback(async () => {
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    try {
      const problem = await checkLocationAccess();
      lastAccessRef.current = { access: problem ?? 'ok', at: new Date().toISOString() };
      if (isBlocking(problem)) {
        pendingStartRef.current = true;
        showModal(problem);
        void sendStatus();
        return;
      }
      pendingStartRef.current = false;
      showModal(null);
      const started = await beginTracking();
      if (started && problem && (await suggestionDue(problem))) showModal(problem);
    } catch (e) {
      pendingStartRef.current = false;
      Sentry.captureException(e);
      // Tell the driver rather than fail silently; the button tries again.
      showModal('sharing_off');
      void sendStatus();
    } finally {
      verifyingRef.current = false;
    }
  }, [beginTracking, sendStatus, showModal]);

  // On shift but not sharing → put it right: when the portal hands over the
  // session, whenever the app comes back to the foreground, and every minute
  // while it stays open. Sharing that never started, that the phone stopped,
  // or that silently stalled is simply started again — no question asked.
  // Only location switched off / not allowed, or the driver having switched
  // sharing off themselves this shift, gets the modal instead.
  const remindIfOnShift = useCallback(async () => {
    if (AppState.currentState !== 'active' || !driverCtxRef.current || !liveTrackingRef.current) return;
    if (nagRunningRef.current || modalReasonRef.current || verifyingRef.current || fixingRef.current) return;
    if (Date.now() < snoozeUntilRef.current) return;
    nagRunningRef.current = true;
    try {
      let state = await trackingState();
      if (state === 'stalled') {
        // Locations the phone held back while dozing arrive within seconds of
        // the app opening — give them a moment before calling it stalled.
        await new Promise((resolve) => setTimeout(resolve, 5_000));
        state = await trackingState();
      }
      if (state === 'on') return;
      const ctx = await resolveContext();
      if (typeof ctx === 'string' || !ctx.shiftId) return;
      const problem = await checkLocationAccess();
      lastAccessRef.current = { access: problem ?? 'ok', at: new Date().toISOString() };
      // A start (or the modal) may have begun while we were checking.
      if (modalReasonRef.current || verifyingRef.current || fixingRef.current) return;
      if ((await trackingState()) === 'on') return;

      if (isBlocking(problem)) {
        void sendStatus();
        pendingStartRef.current = true;
        showModal(problem);
        return;
      }
      if ((await AsyncStorage.getItem(DRIVER_STOPPED_KEY)) === ctx.shiftId) {
        void sendStatus();
        showModal('sharing_off');
        return;
      }
      try {
        await beginTracking(ctx);
        autoRestartedAtRef.current = new Date().toISOString();
        if (state === 'stalled') Sentry.captureMessage('Location sharing had stalled; restarted', 'warning');
      } catch (e) {
        Sentry.captureException(e);
        showModal('sharing_off');
      }
      void sendStatus();
    } catch {
      // best effort — the next foreground or tick tries again
    } finally {
      nagRunningRef.current = false;
    }
  }, [beginTracking, resolveContext, sendStatus, showModal]);

  // Back from Settings with a suggestion ("all the time" / precise) open:
  // close it once that's sorted, and restart sharing so it takes effect.
  const recheckSuggestion = useCallback(async () => {
    const reason = modalReasonRef.current;
    if (!isSuggestion(reason)) return;
    const problem = await checkLocationAccess();
    lastAccessRef.current = { access: problem ?? 'ok', at: new Date().toISOString() };
    if (problem === reason) return; // unchanged — "Not now" closes it
    showModal(null);
    if (!isBlocking(problem) && (await isTracking())) {
      try {
        await beginTracking();
      } catch (e) {
        Sentry.captureException(e);
      }
    }
    void sendStatus();
  }, [beginTracking, sendStatus, showModal]);

  const handleFix = useCallback(async () => {
    const reason = modalReasonRef.current;
    if (!reason || fixingRef.current) return;
    if (reason === 'sharing_off') return void handleStart();
    fixingRef.current = true;
    setFixing(true);
    try {
      await fixLocationAccess(reason);
    } catch {
      // the re-check below shows what's still missing
    } finally {
      fixingRef.current = false;
      setFixing(false);
    }
    if (pendingStartRef.current) await handleStart();
    else await recheckSuggestion();
  }, [handleStart, recheckSuggestion]);

  const handleNotNow = useCallback(() => {
    const reason = modalReasonRef.current;
    showModal(null);
    // A suggestion: sharing is already running, nothing else to do.
    if (isSuggestion(reason)) return;
    promptDismissedAtRef.current = new Date().toISOString();
    pendingStartRef.current = false;
    snoozeUntilRef.current = Date.now() + REMIND_SNOOZE_MS;
    if (!reason || reason === 'sharing_off') return void sendStatus();
    void sendStatus(problemMessage(reason));
  }, [sendStatus, showModal]);

  // Back from Settings or a system prompt: re-check, and start if it's fixed
  // now. Otherwise make sure an on-shift driver is sharing — on every return
  // to the app and once a minute while it's open.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      // Tell the portal the driver is back — answers "Are you still on shift?".
      if (state === 'active') {
        webViewRef.current?.injectJavaScript("window.dispatchEvent(new Event('rovora:app-resumed')); true;");
      }
      if (state !== 'active' || fixingRef.current) return;
      if (pendingStartRef.current) void handleStart();
      else if (isSuggestion(modalReasonRef.current)) void recheckSuggestion();
      else void remindIfOnShift();
    });
    const interval = setInterval(() => void remindIfOnShift(), 60_000);
    return () => {
      sub.remove();
      clearInterval(interval);
    };
  }, [handleStart, recheckSuggestion, remindIfOnShift]);

  /** `byDriver`: they switched it off themselves — don't switch it back on this shift without asking. */
  const handleStop = useCallback(
    async (byDriver = false) => {
      pendingStartRef.current = false;
      snoozeUntilRef.current = Date.now() + REMIND_SNOOZE_MS;
      showModal(null);
      try {
        if (byDriver) {
          const saved = await storedContext();
          const shiftId = saved?.shiftId ?? (await resolveContext().then((c) => (typeof c === 'string' ? null : c.shiftId)));
          if (shiftId) await AsyncStorage.setItem(DRIVER_STOPPED_KEY, shiftId);
        }
        const known = driverCtxRef.current;
        if (known) {
          await stopTracking(known.driverId);
          return void sendStatus();
        }
        const { data: { session } } = await supabase.auth.getSession();
        if (session) {
          const { data: driver } = await supabase
            .from('drivers')
            .select('id')
            .eq('user_id', session.user.id)
            .limit(1)
            .maybeSingle();
          if (driver) {
            await stopTracking(driver.id);
            return void sendStatus();
          }
        }
        // No session/driver — still stop the local task.
        await stopTracking('');
        void sendStatus();
      } catch (e) {
        void sendStatus(e instanceof Error ? e.message : 'Failed to stop tracking.');
      }
    },
    [resolveContext, sendStatus, showModal]
  );

  const onMessage = useCallback(
    async (event: WebViewMessageEvent) => {
      try {
        // Only the Rovora portal may drive the shell. Any other page that ends up
        // in the WebView (a link the driver tapped) could otherwise post a
        // 'session' and redirect GPS uploads to someone else's account.
        const portalOrigin = new URL(PORTAL_URL).origin;
        let senderOrigin = '';
        try {
          senderOrigin = new URL(event.nativeEvent.url).origin;
        } catch {
          return;
        }
        if (senderOrigin !== portalOrigin) return;

        const msg = JSON.parse(event.nativeEvent.data) as Record<string, string | null>;
        switch (msg.type) {
          case 'session':
            if (msg.access_token && msg.refresh_token) {
              const webAccess = msg.access_token;
              const webRefresh = msg.refresh_token;
              const userId = typeof msg.user_id === 'string' ? msg.user_id : null;
              // One hand-over at a time (the portal can send several in a row).
              sessionQueueRef.current = sessionQueueRef.current
                .then(() => adoptSession(webAccess, webRefresh, userId))
                .catch(() => {});
              await sessionQueueRef.current;
            }
            // Remember which driver row the portal says is active (see driverCtxRef).
            if (msg.driver_id) {
              driverCtxRef.current = {
                driverId: msg.driver_id,
                organizationId: msg.organization_id ?? null,
              };
              // Background shift checks (reminders, fleet alerts) need it too.
              void rememberDriver(msg.driver_id, msg.organization_id ?? null);
              void setupNotifications().then(registerShiftCheck).then(registerPush);
            }
            {
              const liveTracking = (msg as Record<string, unknown>).live_tracking;
              if (typeof liveTracking === 'boolean') liveTrackingRef.current = liveTracking;
              if (!liveTrackingRef.current && modalReasonRef.current === 'sharing_off') showModal(null);
            }
            void remindIfOnShift();
            break;
          case 'signed-out':
            await forgetPushToken(portalOrigin);
            await handleStop();
            await AsyncStorage.removeItem(OWN_SESSION_KEY);
            // Only this phone's sign-in. The default ('global') also ended the
            // driver's other sign-ins — including the one they'd just made.
            await supabase.auth.signOut({ scope: 'local' });
            break;
          case 'start-tracking':
            void handleStart();
            break;
          case 'stop-tracking':
            // "Stop sharing" on the Share Location page, or ending the shift.
            void handleStop(true);
            break;
          case 'get-status':
            void sendStatus();
            break;
          case 'check-access': {
            // The portal's go-online page asks before starting a shift when the
            // fleet requires location (answers on the 'rovora-native-access' event).
            // Only a problem that stops sharing blocks going online (1.0.5+).
            const problem = await checkLocationAccess();
            lastAccessRef.current = { access: problem ?? 'ok', at: new Date().toISOString() };
            const reply = JSON.stringify({
              requestId: msg.requestId ?? null,
              problem: isBlocking(problem) ? problem : null,
              suggestion: isBlocking(problem) ? null : problem,
            });
            webViewRef.current?.injectJavaScript(
              `window.dispatchEvent(new CustomEvent('rovora-native-access', { detail: ${JSON.stringify(reply)} })); true;`
            );
            break;
          }
        }
      } catch {
        // ignore malformed messages
      }
    },
    [adoptSession, handleStart, handleStop, remindIfOnShift, sendStatus, showModal, registerPush]
  );

  return (
    <View style={[styles.page, { paddingTop: insets.top, paddingBottom: insets.bottom }]}>
      <WebView
        ref={webViewRef}
        source={{ uri: PORTAL_URL }}
        style={styles.web}
        onLoadEnd={() => {
          setLoading(false);
          portalLoadedRef.current = true;
          const pending = pendingPathRef.current;
          if (pending) {
            pendingPathRef.current = null;
            openPortalPath(pending);
          }
        }}
        onNavigationStateChange={(nav) => {
          canGoBackRef.current = nav.canGoBack;
        }}
        onMessage={onMessage}
        applicationNameForUserAgent="RovoraDriverApp/1.0"
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        domStorageEnabled
        allowsBackForwardNavigationGestures
        pullToRefreshEnabled
      />
      {loading && (
        <View style={styles.loader}>
          <ActivityIndicator color={colors.accent} size="large" />
        </View>
      )}
      <LocationAccessModal
        reason={modalReason}
        fixing={fixing}
        onFix={() => void handleFix()}
        onDismiss={handleNotNow}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  web: { flex: 1, backgroundColor: colors.bg },
  loader: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.bg,
  },
});
