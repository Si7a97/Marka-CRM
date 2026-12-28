import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, setAuthToken } from '../lib/api.ts';
import {
  ghlApi,
  type GhlContactResult,
  type GhlGroupDetail,
  type GhlGroupSummary,
  type GhlStatusPayload,
} from '../lib/ghlApi.ts';
import { connectRealtime, disconnectRealtime, subscribeRealtimeEvents, type RealtimeEnvelope } from '../lib/realtime.ts';
import {
  applyStatusPatch,
  mergeOptimisticMessages,
  upsertMessage,
  type OptimisticMessage,
  type StatusPatch,
} from '../lib/chatState.ts';
import { formatClock, formatRelativeTime, isArabicText } from '../lib/format.ts';
import { Avatar } from '../components/Avatar.tsx';
import { VoiceNotePlayer } from '../components/VoiceNotePlayer.tsx';
import type { Message } from '../types.ts';

/**
 * Embedded GoHighLevel Group Inbox.
 *
 * Loaded inside the HighLevel Marketplace Custom Page iframe at `/ghl?location_id={{location.id}}`.
 * It talks only to MARKA APIs (same-origin) — GHL tokens never reach the browser.
 * All sending goes through the existing MARKA outgoingDispatcher.
 */

function readLocationId(): string {
  const params = new URLSearchParams(window.location.search);
  return (params.get('location_id') || params.get('locationId') || '').trim();
}

function isEmbeddedInIframe(): boolean {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function isAllowedGhlOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'app.gohighlevel.com' ||
      host.endsWith('.gohighlevel.com') ||
      host.endsWith('.leadconnectorhq.com') ||
      host.endsWith('.msgsndr.com') ||
      host.endsWith('.highlevel.com')
    );
  } catch {
    return false;
  }
}

function requestGhlSsoPayload(timeoutMs = 1500): Promise<string | null> {
  if (!isEmbeddedInIframe()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      window.removeEventListener('message', onMessage);
      resolve(value);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (!event.data || event.data.message !== 'RESPONSE_USER_DATA' || typeof event.data.payload !== 'string') {
        return;
      }
      if (!isAllowedGhlOrigin(event.origin)) return;
      finish(event.data.payload);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    window.addEventListener('message', onMessage);
    window.parent.postMessage({ message: 'REQUEST_USER_DATA' }, '*');
  });
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read the file.'));
    reader.readAsDataURL(file);
  });
}

export function GhlGroupInboxPage() {
  const queryLocationId = useMemo(readLocationId, []);
  const [ssoLocationId, setSsoLocationId] = useState('');
  const locationId = queryLocationId || ssoLocationId;
  const [authState, setAuthState] = useState<'checking' | 'in' | 'out'>('checking');
  const [authCheckingLabel, setAuthCheckingLabel] = useState('Checking MARKA session…');
  const [ssoNotice, setSsoNotice] = useState('');
  const [pendingAuthUrl, setPendingAuthUrl] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loginError, setLoginError] = useState('');
  const [tenantId, setTenantId] = useState('');
  const [roleName, setRoleName] = useState<string>('');
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 720 : false));
  const [mobilePane, setMobilePane] = useState<'list' | 'thread'>('list');

  const ssoSuppressedRef = useRef(false);
  const ssoExchangeAttemptedRef = useRef(false);
  const ssoBindAttemptedRef = useRef(false);

  const [status, setStatus] = useState<GhlStatusPayload | null>(null);
  const [groups, setGroups] = useState<GhlGroupSummary[]>([]);
  const [whatsapp, setWhatsapp] = useState<{ connected: boolean; status: string; phoneNumber: string | null } | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [detail, setDetail] = useState<GhlGroupDetail | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [optimistic, setOptimistic] = useState<OptimisticMessage[]>([]);
  const [composer, setComposer] = useState('');
  const [sending, setSending] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [groupSearch, setGroupSearch] = useState('');
  const [tab, setTab] = useState<'thread' | 'participants' | 'settings'>('thread');

  const [contactQuery, setContactQuery] = useState('');
  const [contactResults, setContactResults] = useState<GhlContactResult[]>([]);
  const [contactSearching, setContactSearching] = useState(false);
  const [mappingBusyJid, setMappingBusyJid] = useState<string | null>(null);
  const [createPhoneByJid, setCreatePhoneByJid] = useState<Record<string, string>>({});

  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedGroupId;
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const notify = useCallback((message: string) => {
    setNotice(message);
    window.setTimeout(() => setNotice((prev) => (prev === message ? '' : prev)), 4000);
  }, []);

  // ---- Responsive viewport tracking for GHL iframe ----
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 720);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // ---- Auth bootstrap (cookie session, in-memory token, or verified GHL SSO exchange) ----
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await api.getAuthStatus();
        if (!active) return;
        if (res.authenticated && res.user) {
          setTenantId(res.user.tenantId);
          setRoleName(res.user.role);
          setAuthState('in');
          return;
        }
      } catch {
        // Fall through to optional GHL SSO exchange or sign-in form.
      }

      if (!active) return;

      if (isEmbeddedInIframe() && !ssoSuppressedRef.current && !ssoExchangeAttemptedRef.current) {
        ssoExchangeAttemptedRef.current = true;
        setAuthCheckingLabel('Verifying GoHighLevel session…');
        const payload = await requestGhlSsoPayload(1500);
        if (!active) return;
        if (payload) {
          try {
            const sso = await ghlApi.exchangeSsoSession(payload);
            if (!active) return;
            setAuthToken(sso.token);
            setTenantId(sso.user.tenantId);
            setRoleName(sso.user.role);
            if (sso.locationId && !queryLocationId) setSsoLocationId(sso.locationId);
            setSsoNotice('');
            setAuthState('in');
            return;
          } catch (err) {
            const typed = err as Error & { code?: string; activeLocation?: string };
            if (active && typed.activeLocation && !queryLocationId) {
              setSsoLocationId(typed.activeLocation);
            }
            if (active && typed.code === 'SSO_BINDING_REQUIRED') {
              setSsoNotice(
                'Sign in once to link your GoHighLevel user to your MARKA workspace. Future visits will open automatically.'
              );
            } else if (active && typed.code === 'SSO_LOCATION_UNLINKED') {
              setSsoNotice('Sign in to MARKA to connect and link this GoHighLevel location.');
            }
          }
        }
      }

      if (active) setAuthState('out');
    })();
    return () => {
      active = false;
    };
  }, [queryLocationId]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setLoginError('');
    try {
      const res = await api.login({ email: email.trim(), password });
      setAuthToken(res.token);
      setTenantId(res.user.tenantId);
      setRoleName(res.user.role);
      ssoSuppressedRef.current = false;
      setAuthState('in');
      setPassword('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'Sign in failed.');
    }
  }

  const loadStatus = useCallback(async () => {
    try {
      const res = await ghlApi.getStatus(locationId || undefined);
      setStatus(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load GoHighLevel status.');
    }
  }, [locationId]);

  const loadGroups = useCallback(async () => {
    try {
      const res = await ghlApi.getGroups(locationId || undefined);
      setGroups(res.groups);
      setWhatsapp(res.whatsapp);
      if (!selectedIdRef.current && res.groups.length > 0) {
        setSelectedGroupId(res.groups[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load WhatsApp groups.');
    }
  }, [locationId]);

  // ---- Fallback location discovery via GHL SSO when ?location_id= is omitted ----
  useEffect(() => {
    if (authState !== 'in' || queryLocationId) return;
    if (!isEmbeddedInIframe()) return;
    let active = true;
    void requestGhlSsoPayload(2000).then((payload) => {
      if (!active || !payload) return;
      void ghlApi
        .decryptSsoContext(payload)
        .then((res) => {
          if (active && res.context.activeLocation) {
            setSsoLocationId(res.context.activeLocation);
          }
        })
        .catch(() => undefined);
    });
    return () => {
      active = false;
    };
  }, [authState, queryLocationId]);

  // ---- One-time automatic binding after an MARKA sign-in inside the GHL iframe ----
  useEffect(() => {
    if (authState !== 'in' || !status?.locationLinked || !status.config?.ssoConfigured) return;
    if (!isEmbeddedInIframe() || ssoBindAttemptedRef.current || ssoSuppressedRef.current) return;
    ssoBindAttemptedRef.current = true;
    let active = true;
    void requestGhlSsoPayload(2000).then((payload) => {
      if (!active || !payload) return;
      void ghlApi
        .bindSsoUser(payload)
        .then(() => {
          if (active && ssoNotice) setSsoNotice('');
        })
        .catch(() => undefined);
    });
    return () => {
      active = false;
    };
  }, [authState, status?.locationLinked, status?.config?.ssoConfigured, ssoNotice]);

  useEffect(() => {
    if (authState !== 'in') return;
    void loadStatus();
  }, [authState, loadStatus]);

  useEffect(() => {
    if (authState !== 'in') return;
    // Wait for the status check before loading groups for a specific GHL
    // location, so an unlinked location never triggers a noisy 403.
    if (locationId && status?.activeLocation?.locationId !== locationId) return;
    void loadGroups();
  }, [authState, locationId, status?.activeLocation?.locationId, loadGroups]);

  useEffect(() => {
    if (authState !== 'in' || !tenantId) return;
    connectRealtime(tenantId);
  }, [authState, tenantId]);

  // ---- Load selected group thread + details ----
  useEffect(() => {
    if (!selectedGroupId) {
      setMessages([]);
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoadingThread(true);
    setError('');
    ghlApi
      .getGroupMessages(selectedGroupId, 60)
      .then((res) => {
        if (cancelled) return;
        setMessages(res.messages);
        void ghlApi.markGroupRead(selectedGroupId).catch(() => undefined);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load the group conversation.');
      })
      .finally(() => {
        if (!cancelled) setLoadingThread(false);
      });
    ghlApi
      .getGroupDetail(selectedGroupId, locationId || undefined)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedGroupId, locationId]);

  const visibleMessages = useMemo(
    () => mergeOptimisticMessages(messages, optimistic, selectedGroupId),
    [messages, optimistic, selectedGroupId]
  );

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visibleMessages.length]);

  // ---- Realtime updates (existing MARKA event stream) ----
  const handleRealtimeRef = useRef<(event: RealtimeEnvelope) => void>(() => undefined);
  handleRealtimeRef.current = (event: RealtimeEnvelope) => {
    const payload = (event.payload || {}) as Record<string, unknown>;
    if (event.type === 'message.created') {
      const msg = payload.message as Message | undefined;
      if (!msg || msg.tenantId !== tenantId) return;
      if (msg.conversationId === selectedIdRef.current) {
        setMessages((prev) => upsertMessage(prev, msg));
      }
      void loadGroups();
      return;
    }
    if (event.type === 'message.status') {
      const patch = payload as StatusPatch;
      if (!patch.messageId) return;
      if ((payload.conversationId as string) === selectedIdRef.current) {
        setMessages((prev) => applyStatusPatch(prev, patch));
      }
      return;
    }
    if (event.type === 'conversation.updated') {
      void loadGroups();
      const conv = payload.conversation as { id?: string } | undefined;
      if (conv?.id && conv.id === selectedIdRef.current) {
        void ghlApi
          .getGroupDetail(conv.id, locationId || undefined)
          .then((res) => setDetail(res))
          .catch(() => undefined);
      }
    }
  };

  useEffect(() => {
    return subscribeRealtimeEvents((event) => handleRealtimeRef.current(event));
  }, []);

  // ---- Sending (goes through the existing outgoingDispatcher via the standard API) ----
  async function handleSend() {
    const text = composer.trim();
    if (!text || !selectedGroupId) return;
    const conversationId = selectedGroupId;
    const idempotencyKey = `ghlui_${conversationId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    setOptimistic((prev) => [
      ...prev,
      {
        localId: `local_${idempotencyKey}`,
        conversationId,
        idempotencyKey,
        senderName: 'Agent',
        content: text,
        createdAt: new Date().toISOString(),
        status: 'queued',
      },
    ]);
    setComposer('');
    setSending(true);
    try {
      const res = await api.sendMessage(tenantId, conversationId, {
        content: text,
        senderType: 'agent',
        idempotencyKey,
      });
      setMessages((prev) => upsertMessage(prev, res.message));
      setOptimistic((prev) => prev.filter((o) => o.idempotencyKey !== idempotencyKey));
      void loadGroups();
      if (res.deliveryError || res.message.status === 'failed') {
        setError(res.deliveryError || 'Message was saved but WhatsApp delivery failed.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to send the message.';
      setOptimistic((prev) =>
        prev.map((o) => (o.idempotencyKey === idempotencyKey ? { ...o, status: 'failed', error: message } : o))
      );
      setError(message);
    } finally {
      setSending(false);
    }
  }

  async function handleAttachment(file: File) {
    if (!selectedGroupId) return;
    const maxBytes = 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      setError('File exceeds the 25 MB limit.');
      return;
    }
    setSending(true);
    try {
      const dataUrl = await fileToDataUrl(file);
      const idempotencyKey = `ghlmed_${selectedGroupId}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.sendMedia(tenantId, selectedGroupId, {
        dataUrl,
        mimeType: file.type || 'application/octet-stream',
        fileName: file.name,
        caption: composer.trim() || undefined,
        idempotencyKey,
      });
      setMessages((prev) => upsertMessage(prev, res.message));
      setComposer('');
      void loadGroups();
      if (res.deliveryError || res.message.status === 'failed') {
        setError(res.deliveryError || 'Attachment saved but WhatsApp delivery failed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send the attachment.');
    } finally {
      setSending(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  // ---- Participant → GHL contact mapping ----
  const effectiveLocationId = status?.activeLocation?.locationId || detail?.locationId || '';
  const canManageGhl = status?.canManage ?? (roleName === 'Owner' || roleName === 'Admin' || roleName === 'Manager');

  async function handleSearchContacts() {
    if (!effectiveLocationId) {
      setError('Connect and link a GoHighLevel location first.');
      return;
    }
    setContactSearching(true);
    setError('');
    try {
      const res = await ghlApi.searchContacts(effectiveLocationId, contactQuery.trim());
      setContactResults(res.contacts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GoHighLevel contact search failed.');
    } finally {
      setContactSearching(false);
    }
  }

  async function refreshDetail() {
    if (!selectedGroupId) return;
    try {
      const res = await ghlApi.getGroupDetail(selectedGroupId, effectiveLocationId || undefined);
      setDetail(res);
    } catch {
      // best-effort refresh
    }
  }

  async function mapExistingContact(participantJid: string, ghlContactId: string) {
    if (!selectedGroupId || !effectiveLocationId || !ghlContactId) return;
    setMappingBusyJid(participantJid);
    setError('');
    try {
      await ghlApi.mapParticipant({
        locationId: effectiveLocationId,
        conversationId: selectedGroupId,
        participantJid,
        ghlContactId,
      });
      notify('Participant linked to the GoHighLevel contact.');
      await refreshDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link the contact.');
    } finally {
      setMappingBusyJid(null);
    }
  }

  async function createAndMapContact(participantJid: string, participantName: string) {
    if (!selectedGroupId || !effectiveLocationId) return;
    const phone = (createPhoneByJid[participantJid] || '').trim();
    if (!phone) {
      setError('Enter a real phone number to create a GoHighLevel contact.');
      return;
    }
    setMappingBusyJid(participantJid);
    setError('');
    try {
      await ghlApi.mapParticipant({
        locationId: effectiveLocationId,
        conversationId: selectedGroupId,
        participantJid,
        createContact: true,
        firstName: participantName,
        phone,
      });
      notify('GoHighLevel contact created and linked.');
      setCreatePhoneByJid((prev) => ({ ...prev, [participantJid]: '' }));
      await refreshDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create the GoHighLevel contact.');
    } finally {
      setMappingBusyJid(null);
    }
  }

  async function unmapParticipant(mappingId: string) {
    setError('');
    try {
      await ghlApi.unmapParticipant(mappingId);
      notify('Mapping removed.');
      await refreshDetail();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove the mapping.');
    }
  }

  async function updateGroupAi(patch: { aiEnabled?: boolean; aiStatus?: 'active' | 'disabled' | 'human_handover' | 'paused' }) {
    if (!selectedGroupId) return;
    setError('');
    try {
      await ghlApi.updateConversation(selectedGroupId, patch);
      await refreshDetail();
      void loadGroups();
      notify('Group AI settings updated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update AI settings.');
    }
  }

  async function handleConnectGhl() {
    setError('');
    try {
      const res = await ghlApi.getAuthorizeUrl('inbox');
      setPendingAuthUrl(res.url);
      const popup = window.open(res.url, '_blank', 'noopener,noreferrer');
      if (!popup) {
        notify('Your browser blocked the popup. Use the "Open authorization page" link below.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'GoHighLevel OAuth is not configured on the server.');
    }
  }

  async function handleLinkPendingLocation() {
    if (!locationId) return;
    setError('');
    try {
      await ghlApi.linkLocation(locationId);
      notify('GoHighLevel location linked to this workspace.');
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to link the GoHighLevel location.');
    }
  }

  async function handleSignOut() {
    ssoSuppressedRef.current = true;
    ssoBindAttemptedRef.current = false;
    try {
      await api.logout();
    } catch {
      // The local session is cleared even if the server session already expired.
    }
    setAuthToken(null);
    disconnectRealtime();
    setAuthState('out');
  }

  const filteredGroups = useMemo(() => {
    const q = groupSearch.trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(
      (g) => g.subject.toLowerCase().includes(q) || g.lastMessagePreview.toLowerCase().includes(q)
    );
  }, [groups, groupSearch]);

  const selectedGroup = groups.find((g) => g.id === selectedGroupId) || null;

  if (authState === 'checking') {
    return (
      <div style={{ padding: 32, fontFamily: 'system-ui, sans-serif', color: 'var(--ar-text-secondary)', fontSize: 14 }}>
        {authCheckingLabel}
      </div>
    );
  }

  if (authState === 'out') {
    return (
      <div style={{ padding: 24, fontFamily: 'system-ui, sans-serif', maxWidth: 420, margin: '0 auto', boxSizing: 'border-box' }}>
        <h2 style={{ marginTop: 0 }}>MARKA · WhatsApp Group Inbox</h2>
        <p style={{ fontSize: 14, color: 'var(--ar-text-secondary)' }}>
          Sign in to your MARKA account to open the GoHighLevel group inbox.
        </p>
        {ssoNotice && (
          <div style={{ padding: '10px 12px', marginBottom: 12, borderRadius: 8, background: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', fontSize: 13, lineHeight: 1.45 }}>
            {ssoNotice}
          </div>
        )}
        <form onSubmit={handleLogin} style={{ display: 'grid', gap: 10 }}>
          <input
            type="email"
            required
            placeholder="Email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={{ padding: 8, borderRadius: 6, border: '1px solid #ccc' }}
          />
          <input
            type="password"
            required
            placeholder="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={{ padding: 8, borderRadius: 6, border: '1px solid #ccc' }}
          />
          {loginError && <div style={{ color: 'var(--ar-danger)', fontSize: 13 }}>{loginError}</div>}
          <button type="submit" style={{ padding: 10, borderRadius: 6, border: 0, background: 'var(--ar-text)', color: 'var(--ar-surface)', cursor: 'pointer' }}>
            Sign in
          </button>
        </form>
      </div>
    );
  }

  const waConnected = whatsapp?.connected || status?.whatsapp.connected || false;
  const locationLinked = Boolean(status?.locationLinked || detail?.locationId);
  const showListPane = !isNarrow || mobilePane === 'list' || !selectedGroup;
  const showThreadPane = !isNarrow || (mobilePane === 'thread' && Boolean(selectedGroup));

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', width: '100%', height: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--ar-bg)', overflow: 'hidden' }}>
      {/* Header */}
      <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '8px 12px', padding: '10px 16px', background: 'var(--ar-surface)', borderBottom: '1px solid var(--ar-border)', minWidth: 0 }}>
        <strong style={{ whiteSpace: 'nowrap' }}>MARKA · WhatsApp Groups</strong>
        <span style={{ fontSize: 12, color: waConnected ? 'var(--ar-success)' : 'var(--ar-warning)', whiteSpace: 'nowrap' }}>
          WhatsApp: {waConnected ? 'Connected' : whatsapp?.status || 'Not connected'}
        </span>
        <span style={{ fontSize: 12, color: locationLinked ? 'var(--ar-success)' : 'var(--ar-warning)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 260 }}>
          GHL location: {locationLinked ? status?.activeLocation?.locationName || status?.activeLocation?.locationId || 'Linked' : 'Not linked'}
        </span>
        <span style={{ flex: 1, minWidth: 8 }} />
        {!locationLinked && canManageGhl && (
          <button onClick={() => void handleConnectGhl()} style={{ padding: '6px 10px', borderRadius: 6, border: 0, background: 'var(--ar-accent)', color: 'var(--ar-surface)', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}>
            Connect GoHighLevel
          </button>
        )}
        <button
          onClick={() => void handleSignOut()}
          style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}
        >
          Sign out
        </button>
      </div>
      {pendingAuthUrl && !locationLinked && (
        <div style={{ padding: '8px 16px', background: 'var(--ar-primary-soft)', color: 'var(--ar-primary-ink)', fontSize: 13, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <span>Complete GoHighLevel authorization in the new tab, then reload this page.</span>
          <a
            href={pendingAuthUrl}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: 'var(--ar-accent)', fontWeight: 600, textDecoration: 'underline' }}
          >
            Open authorization page
          </a>
        </div>
      )}

      {status?.pendingLocation && !locationLinked && (
        <div style={{ padding: '8px 16px', background: 'var(--ar-warning-soft)', color: 'var(--ar-warning)', fontSize: 13, display: 'flex', gap: 10, alignItems: 'center' }}>
          <span>
            GoHighLevel location {status.pendingLocation.locationName || status.pendingLocation.locationId} is connected but not linked to this MARKA workspace.
          </span>
          {canManageGhl ? (
            <button
              onClick={() => void handleLinkPendingLocation()}
              style={{ padding: '4px 10px', borderRadius: 6, border: 0, background: 'var(--ar-warning)', color: 'var(--ar-surface)', cursor: 'pointer', fontSize: 12 }}
            >
              Link this location
            </button>
          ) : (
            <span>Ask an MARKA admin to link it.</span>
          )}
        </div>
      )}
      {locationId && status && !locationLinked && !status.pendingLocation && (
        <div style={{ padding: '8px 16px', background: 'var(--ar-warning-soft)', color: 'var(--ar-warning)', fontSize: 13 }}>
          This GoHighLevel location is not linked to your MARKA workspace.
        </div>
      )}
      {canManageGhl && status && (status.config.issues?.length || 0) > 0 && (
        <details style={{ padding: '6px 16px', background: '#f5f7ff', color: 'var(--ar-text)', fontSize: 12 }}>
          <summary style={{ cursor: 'pointer' }}>
            GoHighLevel server setup has {status.config.issues!.length} issue(s)
          </summary>
          <ul style={{ margin: '6px 0 2px 18px' }}>
            {status.config.issues!.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        </details>
      )}

      {error && (
        <div style={{ padding: '8px 16px', background: 'var(--ar-danger-soft)', color: 'var(--ar-danger)', fontSize: 13 }}>
          {error}{' '}
          <button onClick={() => setError('')} style={{ border: 0, background: 'transparent', cursor: 'pointer' }}>×</button>
        </div>
      )}
      {notice && (
        <div style={{ padding: '8px 16px', background: 'var(--ar-success-soft)', color: 'var(--ar-success)', fontSize: 13 }}>{notice}</div>
      )}

      <div style={{ flex: 1, display: 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
        {/* Group list */}
        {showListPane && (
          <div
            style={{
              width: isNarrow ? '100%' : 'clamp(240px, 30vw, 320px)',
              flexShrink: 0,
              borderRight: isNarrow ? 0 : '1px solid var(--ar-border)',
              background: 'var(--ar-surface)',
              display: 'flex',
              flexDirection: 'column',
              minWidth: 0,
              overflow: 'hidden',
            }}
          >
            <div style={{ padding: 10 }}>
              <input
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="Search groups…"
                style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid var(--ar-border)', boxSizing: 'border-box' }}
              />
            </div>
            <div style={{ flex: 1, overflowY: 'auto' }}>
              {filteredGroups.length === 0 && (
                <div style={{ padding: 16, fontSize: 13, color: 'var(--ar-text-muted)' }}>
                  No WhatsApp groups yet. Groups appear after the WhatsApp session syncs group chats.
                </div>
              )}
              {filteredGroups.map((g) => (
                <button
                  key={g.id}
                  onClick={() => {
                    setSelectedGroupId(g.id);
                    setTab('thread');
                    if (isNarrow) setMobilePane('thread');
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: 12,
                    border: 0,
                    borderBottom: '1px solid var(--ar-border-subtle)',
                    background: g.id === selectedGroupId ? 'var(--ar-primary-soft)' : 'var(--ar-surface)',
                    cursor: 'pointer',
                  }}
                >
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                    <Avatar name={g.subject} src={g.avatarUrl || undefined} size="md" />
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <span style={{ fontWeight: 600, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{g.subject}</span>
                        <span style={{ fontSize: 11, color: 'var(--ar-text-muted)', whiteSpace: 'nowrap' }}>{formatRelativeTime(g.lastMessageAt)}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ar-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {g.lastMessagePreview || '—'}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ar-text-muted)', display: 'flex', gap: 8, marginTop: 2 }}>
                        <span>{g.participantCount} members</span>
                        {g.unreadCount > 0 && <span style={{ color: 'var(--ar-accent)', fontWeight: 600 }}>{g.unreadCount} new</span>}
                        {g.aiPausedByHuman && <span>handover</span>}
                      </div>
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Main panel */}
        {showThreadPane && (
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--ar-surface)', overflow: 'hidden' }}>
          {!selectedGroup ? (
            <div style={{ padding: 32, color: 'var(--ar-text-muted)' }}>Select a WhatsApp group to view the conversation.</div>
          ) : (
            <>
              <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, padding: '10px 16px', borderBottom: '1px solid var(--ar-border-subtle)', minWidth: 0 }}>
                {isNarrow && (
                  <button
                    onClick={() => setMobilePane('list')}
                    style={{ padding: '4px 8px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer', fontSize: 12 }}
                  >
                    ← Groups
                  </button>
                )}
                <Avatar name={selectedGroup.subject} src={selectedGroup.avatarUrl || undefined} size="md" />
                <div style={{ minWidth: 0, flex: '1 1 160px' }}>
                  <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selectedGroup.subject}</div>
                  <div style={{ fontSize: 12, color: 'var(--ar-text-muted)' }}>
                    {selectedGroup.participantCount} participants · {selectedGroup.aiPausedByHuman ? 'Human handover active' : selectedGroup.aiEnabled ? 'AI enabled' : 'AI off'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {(['thread', 'participants', 'settings'] as const).map((t) => (
                    <button
                      key={t}
                      onClick={() => setTab(t)}
                      style={{
                        padding: '6px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--ar-border)',
                        background: tab === t ? 'var(--ar-text)' : 'var(--ar-surface)',
                        color: tab === t ? 'var(--ar-surface)' : 'var(--ar-text)',
                        cursor: 'pointer',
                        fontSize: 12,
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {t === 'thread' ? 'Conversation' : t === 'participants' ? 'Participants' : 'Group & AI'}
                    </button>
                  ))}
                </div>
              </div>

              {tab === 'thread' && (
                <>
                  <div ref={scrollRef} style={{ flex: 1, overflowY: 'auto', padding: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {loadingThread && <div style={{ color: 'var(--ar-text-muted)', fontSize: 13 }}>Loading conversation…</div>}
                    {!loadingThread && visibleMessages.length === 0 && (
                      <div style={{ color: 'var(--ar-text-muted)', fontSize: 13 }}>No messages in this group yet.</div>
                    )}
                    {visibleMessages.map((msg) => {
                      const outbound = msg.senderType === 'agent' || msg.senderType === 'ai';
                      const rtl = isArabicText(msg.content);
                      return (
                        <div key={msg.id} style={{ display: 'flex', flexDirection: 'column', alignItems: outbound ? 'flex-end' : 'flex-start' }}>
                          <div
                            style={{
                              maxWidth: 'min(78%, 540px)',
                              borderRadius: 12,
                              padding: '8px 12px',
                              background: outbound ? 'var(--ar-primary-soft)' : 'var(--ar-surface-muted)',
                              color: 'var(--ar-text)',
                              overflowWrap: 'anywhere',
                              boxSizing: 'border-box',
                            }}
                          >
                            <div style={{ fontSize: 11, color: outbound ? 'var(--ar-accent)' : 'var(--ar-text-muted)', marginBottom: 2 }}>
                              {msg.senderType === 'ai' ? `${msg.senderName} (AI)` : msg.senderName}
                            </div>
                            {msg.quotedMessageContent && (
                              <div style={{ fontSize: 11, color: 'var(--ar-text-secondary)', background: 'var(--ar-surface)', borderRadius: 6, padding: '4px 6px', marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {msg.quotedMessageContent}
                              </div>
                            )}
                            {msg.media && msg.media.url && msg.media.status === 'available' && (
                              <div style={{ marginBottom: 6 }}>
                                {msg.messageType === 'image' && (
                                  <img
                                    src={msg.media.url}
                                    alt={msg.media.fileName || 'image'}
                                    style={{ maxWidth: 'min(260px, 100%)', maxHeight: 240, borderRadius: 8, display: 'block' }}
                                    loading="lazy"
                                  />
                                )}
                                {msg.messageType === 'video' && (
                                  <video
                                    controls
                                    preload="metadata"
                                    src={msg.media.url}
                                    style={{ maxWidth: 'min(280px, 100%)', maxHeight: 220, borderRadius: 8, background: '#000', display: 'block' }}
                                  />
                                )}
                                {(msg.messageType === 'voice' || msg.messageType === 'audio') && (
                                  <VoiceNotePlayer
                                    src={msg.media.url}
                                    mode={msg.messageType === 'voice' || msg.media.isVoiceNote ? 'voice' : 'audio'}
                                    durationSeconds={msg.media.durationSeconds}
                                    waveform={msg.media.waveform}
                                    fileName={msg.media.fileName}
                                    isOutbound={outbound}
                                    isAr={false}
                                  />
                                )}
                                {msg.messageType === 'document' && (
                                  <a href={`${msg.media.url}?download=1`} download={msg.media.fileName || 'document'} style={{ fontSize: 12 }}>
                                    📄 {msg.media.fileName || 'Document'}
                                  </a>
                                )}
                              </div>
                            )}
                            {msg.content && (
                              <div dir={rtl ? 'rtl' : 'ltr'} style={{ fontSize: 13, whiteSpace: 'pre-wrap', lineHeight: 1.45 }}>{msg.content}</div>
                            )}
                            <div style={{ fontSize: 10, color: 'var(--ar-text-muted)', textAlign: 'right', marginTop: 4 }}>
                              {formatClock(msg.createdAt)}
                              {outbound && ` · ${msg.status}`}
                              {msg.status === 'failed' && msg.deliveryError ? ` · ${msg.deliveryError}` : ''}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {tab === 'thread' && (
                <div style={{ borderTop: '1px solid var(--ar-border-subtle)', padding: 12, display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                  <input
                    ref={fileInputRef}
                    type="file"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleAttachment(f);
                    }}
                  />
                  <button
                    onClick={() => fileInputRef.current?.click()}
                    disabled={sending}
                    style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer' }}
                    title="Attach a file"
                  >
                    📎
                  </button>
                  <textarea
                    rows={2}
                    value={composer}
                    onChange={(e) => setComposer(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        void handleSend();
                      }
                    }}
                    placeholder="Type a WhatsApp group reply (Shift+Enter for a new line)…"
                    style={{ flex: 1, padding: 8, borderRadius: 8, border: '1px solid var(--ar-border)', resize: 'none', fontFamily: 'inherit' }}
                  />
                  <button
                    onClick={() => void handleSend()}
                    disabled={sending || !composer.trim()}
                    style={{ padding: '10px 14px', borderRadius: 8, border: 0, background: 'var(--ar-text)', color: 'var(--ar-surface)', cursor: 'pointer' }}
                  >
                    {sending ? 'Sending…' : 'Send'}
                  </button>
                </div>
              )}

              {tab === 'participants' && (
                <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
                  <div style={{ fontSize: 13, color: 'var(--ar-text-secondary)', marginBottom: 10 }}>
                    Map WhatsApp participants to GoHighLevel contacts. A WhatsApp group is never treated as a contact,
                    and WhatsApp LID identifiers are never turned into phone numbers.
                  </div>
                  {!effectiveLocationId && (
                    <div style={{ fontSize: 13, color: 'var(--ar-warning)', marginBottom: 10 }}>
                      Connect and link a GoHighLevel location to enable contact mapping.
                    </div>
                  )}
                  {effectiveLocationId && (
                    <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                      <input
                        value={contactQuery}
                        onChange={(e) => setContactQuery(e.target.value)}
                        placeholder="Search GoHighLevel contacts…"
                        style={{ flex: 1, padding: 8, borderRadius: 6, border: '1px solid var(--ar-border)' }}
                      />
                      <button
                        onClick={() => void handleSearchContacts()}
                        disabled={contactSearching}
                        style={{ padding: '8px 12px', borderRadius: 6, border: 0, background: 'var(--ar-text)', color: 'var(--ar-surface)', cursor: 'pointer' }}
                      >
                        {contactSearching ? 'Searching…' : 'Search'}
                      </button>
                    </div>
                  )}
                  {(detail?.participants || []).length === 0 && (
                    <div style={{ fontSize: 13, color: 'var(--ar-text-muted)' }}>No participants found in this group yet.</div>
                  )}
                  {(detail?.participants || []).map((p) => (
                    <div key={p.jid} style={{ border: '1px solid var(--ar-border-subtle)', borderRadius: 8, padding: 10, marginBottom: 8 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{p.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--ar-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {p.jid} · {p.messageCount} messages{p.phone ? ` · ${p.phone}` : p.isLid ? ' · WhatsApp LID' : ''}
                          </div>
                        </div>
                        {p.mapping ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                            <span>Linked: {p.mapping.ghlContactName || p.mapping.ghlContactId}</span>
                            <button
                              onClick={() => void unmapParticipant(p.mapping!.id)}
                              style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer' }}
                            >
                              Unlink
                            </button>
                          </div>
                        ) : (
                          <span style={{ fontSize: 12, color: 'var(--ar-text-muted)' }}>Not linked</span>
                        )}
                      </div>
                      {!p.mapping && effectiveLocationId && (
                        <div style={{ display: 'flex', gap: 6, marginTop: 8, flexWrap: 'wrap' }}>
                          {contactResults.slice(0, 5).map((c) => (
                            <button
                              key={c.id}
                              disabled={mappingBusyJid === p.jid}
                              onClick={() => void mapExistingContact(p.jid, c.id)}
                              style={{ padding: '3px 8px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer', fontSize: 11 }}
                            >
                              Link: {c.name || c.phone || c.id}
                            </button>
                          ))}
                          <input
                            value={createPhoneByJid[p.jid] || ''}
                            onChange={(e) => setCreatePhoneByJid((prev) => ({ ...prev, [p.jid]: e.target.value }))}
                            placeholder="Phone to create new GHL contact"
                            style={{ padding: 4, borderRadius: 6, border: '1px solid var(--ar-border)', fontSize: 11 }}
                          />
                          <button
                            disabled={mappingBusyJid === p.jid}
                            onClick={() => void createAndMapContact(p.jid, p.name)}
                            style={{ padding: '3px 8px', borderRadius: 6, border: 0, background: 'var(--ar-accent)', color: 'var(--ar-surface)', cursor: 'pointer', fontSize: 11 }}
                          >
                            Create & link
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {tab === 'settings' && (
                <div style={{ flex: 1, overflowY: 'auto', padding: 16 }}>
                  <h4 style={{ marginTop: 0 }}>Group metadata</h4>
                  <ul style={{ fontSize: 13, color: 'var(--ar-text)', lineHeight: 1.7 }}>
                    <li>Group name: {selectedGroup.subject}</li>
                    <li>
                      WhatsApp JID: <code>{selectedGroup.externalChatId}</code> (a group JID is never a phone number)
                    </li>
                    <li>Participants: {selectedGroup.participantCount}</li>
                    <li>Status: {selectedGroup.status}</li>
                    <li>Linked GHL location: {effectiveLocationId || 'Not linked'}</li>
                  </ul>

                  <h4>AI &amp; Human Handover</h4>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <button
                      disabled={!canManageGhl}
                      onClick={() =>
                        void updateGroupAi({
                          aiEnabled: !selectedGroup.aiEnabled,
                          aiStatus: selectedGroup.aiEnabled ? 'disabled' : 'active',
                        })
                      }
                      style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer' }}
                    >
                      {selectedGroup.aiEnabled ? 'Disable AI for this group' : 'Enable AI for this group'}
                    </button>
                    <button
                      disabled={!canManageGhl}
                      onClick={() => void updateGroupAi({ aiStatus: selectedGroup.aiPausedByHuman ? 'active' : 'human_handover' })}
                      style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid var(--ar-border)', background: 'var(--ar-surface)', cursor: 'pointer' }}
                    >
                      {selectedGroup.aiPausedByHuman ? 'Resume AI (clear human handover)' : 'Pause AI (human handover)'}
                    </button>
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--ar-text-muted)' }}>
                    Group AI replies follow the group&apos;s existing MARKA policy (mention only / live reply / disabled).
                    Human handover always blocks automatic replies.
                  </p>

                  <h4>Native GoHighLevel Conversations</h4>
                  <p style={{ fontSize: 13, color: 'var(--ar-warning)' }}>
                    {detail?.nativeSync?.supported === false
                      ? detail.nativeSync.reason
                      : 'GoHighLevel Conversation Providers are contact-scoped; WhatsApp group conversations are delivered through this embedded Group Inbox.'}
                  </p>
                </div>
              )}
            </>
          )}
        </div>
        )}
      </div>
    </div>
  );
}







