import * as Crypto from 'expo-crypto';
import { create } from 'zustand';

import { availableBandColors, colorForAuthorSeed } from '../domain/bandColors';
import { createId } from '../domain/library';
import { DEMO_ACCOUNT, isDemoAccount } from '../auth/demoAccount';
import { saveGoogleAuth } from '../auth/googleToken';
import {
  normalizeSessionUser,
  primaryUsage,
  slugFromName,
  type AuthProvider,
  type DriveLink,
  type SessionUser,
  type UsageType,
  type UserBand,
} from '../domain/session';
import {
  accountsWithoutUser,
  clearGoogleToken,
  loadLocalAccounts,
  loadSessionSnapshot,
  saveLocalAccounts,
  saveSessionSnapshot,
  type LocalAccount,
} from '../files/sessionPersist';

/** If the user never picked a color, assign a stable random one and keep it. */
function ensurePersonalBandColor(user: SessionUser): SessionUser {
  const normalized = normalizeSessionUser(user);
  if (normalized.bandColor?.trim()) {
    return normalized;
  }
  const color = colorForAuthorSeed(normalized.id || normalized.displayName || normalized.email);
  if (normalized.bands.length > 0) {
    const bands = normalized.bands.map((band, index) =>
      index === 0 && !band.color?.trim() ? { ...band, color } : band,
    );
    return normalizeSessionUser({
      ...normalized,
      bands,
      bandColor: color,
    });
  }
  return normalizeSessionUser({
    ...normalized,
    bandColor: color,
  });
}
export type SessionState = {
  hydrated: boolean;
  user: SessionUser | null;
  reservedColors: string[];
};

export type SessionActions = {
  hydrate: () => Promise<void>;
  signInEmail: (email: string, password: string) => Promise<void>;
  registerEmail: (email: string, password: string, displayName: string) => Promise<void>;
  signInSocial: (input: {
    provider: AuthProvider;
    id: string;
    email: string;
    displayName: string;
    accessToken?: string;
    refreshToken?: string;
    clientId?: string;
    expiresIn?: number;
    scope?: string;
    driveConnected?: boolean;
  }) => Promise<void>;
  attachGoogleDrive: (input: {
    accessToken: string;
    refreshToken?: string;
    clientId?: string;
    expiresIn?: number;
    scope?: string;
  }) => Promise<void>;
  completeOnboarding: (input: {
    usageType?: UsageType;
    usageTypes: UsageType[];
    bands?: UserBand[];
    driveLink?: DriveLink;
    bandColor?: string | null;
    markersEditableByOthers?: boolean;
  }) => void;
  setUsageTypes: (usageTypes: UsageType[]) => void;
  upsertBand: (band: UserBand) => void;
  removeBand: (bandId: string) => void;
  setActiveBand: (bandId: string) => void;
  connectDrive: (link: DriveLink) => void;
  markDriveUnlinked: () => void;
  logout: () => Promise<void>;
  deleteAccount: (opts?: { purgeLibrary?: boolean }) => Promise<void>;
};

export type SessionStore = SessionState & SessionActions;

function persist(state: SessionState) {
  void saveSessionSnapshot({
    user: state.user,
    reservedColors: state.reservedColors,
  }).catch(() => undefined);
}

async function reloadLibrary() {
  const { useLibraryStore } = await import('./libraryStore');
  await useLibraryStore.getState().hydrate();
}

async function flushLibraryBeforeOwnerChange() {
  try {
    const { flushLibraryPersist } = await import('./libraryStore');
    await flushLibraryPersist();
  } catch {
    // persist already idle
  }
}

/** Stop Drive sync + native audio before swapping library user data. */
async function releaseSessionRuntime() {
  try {
    const { settleCloudSync } = await import('../cloud/syncEngine');
    await settleCloudSync();
  } catch {
    // sync already gone
  }
  try {
    const { unloadPlayerForSessionEnd } = await import('./playerStore');
    await unloadPlayerForSessionEnd();
  } catch {
    // player already gone
  }
  try {
    const { useNotificationStore } = await import('./notificationStore');
    useNotificationStore.getState().reset();
  } catch {
    // notifications already gone
  }
}

/** Bumps on every account transition so a stale hydrate/logout tail cannot win. */
let sessionOpGeneration = 0;

function makeUser(input: {
  id: string;
  email: string;
  displayName: string;
  provider: AuthProvider;
  driveConnected?: boolean;
  driveLink?: DriveLink;
}): SessionUser {
  return {
    id: input.id,
    email: input.email.trim().toLowerCase(),
    displayName: input.displayName.trim() || input.email.split('@')[0] || 'Utente',
    authorSlug: slugFromName(input.displayName || input.email),
    provider: input.provider,
    onboarded: false,
    usageType: null,
    usageTypes: [],
    driveConnected: input.driveConnected === true,
    driveLink: input.driveLink ?? null,
    bands: [],
    activeBandId: null,
    bandColor: null,
    markersEditableByOthers: false,
  };
}

async function hashPassword(email: string, password: string): Promise<string> {
  return Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    `${email.trim().toLowerCase()}:${password}`,
  );
}

export const useSessionStore = create<SessionStore>((set, get) => ({
  hydrated: true,
  user: null,
  reservedColors: [],

  async hydrate() {
    const op = ++sessionOpGeneration;
    try {
      const snapshot = await loadSessionSnapshot();
      // Fast login while disk hydrate was in flight: keep the live session.
      if (op !== sessionOpGeneration) {
        return;
      }
      if (get().user != null && snapshot.user && get().user!.id !== snapshot.user.id) {
        return;
      }
      if (get().user != null && !snapshot.user) {
        return;
      }
      const nextUser = snapshot.user ? ensurePersonalBandColor(snapshot.user) : null;
      set({
        user: nextUser,
        reservedColors: snapshot.reservedColors,
      });
      if (nextUser?.bandColor && !snapshot.user?.bandColor?.trim()) {
        persist(get());
      }
    } catch {
      if (op !== sessionOpGeneration) {
        return;
      }
      if (get().user != null) {
        return;
      }
      set({ user: null, reservedColors: [] });
    }
  },

  async signInEmail(email, password) {
    sessionOpGeneration += 1;
    const normalized = email.trim().toLowerCase();
    if (isDemoAccount(normalized, password)) {
      await clearGoogleToken().catch(() => undefined);
      const existing = get().user?.email === DEMO_ACCOUNT.email ? get().user : null;
      const user = existing
        ? { ...existing, onboarded: true, driveConnected: false, driveLink: null }
        : {
            ...makeUser({
              id: 'user-app-review',
              email: DEMO_ACCOUNT.email,
              displayName: DEMO_ACCOUNT.displayName,
              provider: 'email',
            }),
            onboarded: true,
            usageType: 'creator' as const,
            usageTypes: ['creator' as const],
            driveConnected: false,
            driveLink: null,
          };
      set({ user: ensurePersonalBandColor(user) });
      persist(get());
      await reloadLibrary();
      return;
    }
    const accounts = await loadLocalAccounts();
    const account = accounts.find((item) => item.email === normalized);
    if (!account) {
      throw new Error(
        'Su questo telefono non c’è ancora un account con questa email. Creane uno, o entra con Google.',
      );
    }
    const hash = await hashPassword(normalized, password);
    if (hash !== account.passwordHash) {
      throw new Error('Password non corretta');
    }
    const existing = get().user?.email === normalized ? get().user : null;
    const user =
      existing ??
      makeUser({
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        provider: 'email',
      });
    if (!existing) {
      await clearGoogleToken().catch(() => undefined);
    }
    set({ user: ensurePersonalBandColor(user) });
    persist(get());
    await reloadLibrary();
  },

  async registerEmail(email, password, displayName) {
    sessionOpGeneration += 1;
    const normalized = email.trim().toLowerCase();
    if (isDemoAccount(normalized, password) || normalized === DEMO_ACCOUNT.email) {
      await get().signInEmail(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password);
      return;
    }
    if (!normalized.includes('@') || password.length < 6) {
      throw new Error('Email valida e password di almeno 6 caratteri');
    }
    const accounts = await loadLocalAccounts();
    if (accounts.some((item) => item.email === normalized)) {
      throw new Error('Questa email è già registrata su questo dispositivo');
    }
    const account: LocalAccount = {
      id: createId('user'),
      email: normalized,
      passwordHash: await hashPassword(normalized, password),
      displayName: displayName.trim() || normalized.split('@')[0] || 'Utente',
    };
    await saveLocalAccounts([...accounts, account]);
    const user = makeUser({
      id: account.id,
      email: account.email,
      displayName: account.displayName,
      provider: 'email',
    });
    set({ user: ensurePersonalBandColor(user) });
    persist(get());
    await reloadLibrary();
  },

  async signInSocial(input) {
    sessionOpGeneration += 1;
    const driveOk =
      input.provider === 'google' && input.driveConnected === true && Boolean(input.accessToken);
    if (driveOk && input.accessToken) {
      await saveGoogleAuth({
        accessToken: input.accessToken,
        refreshToken: input.refreshToken,
        clientId: input.clientId,
        scope: input.scope,
        expiresAt: input.expiresIn
          ? Date.now() + Math.max(30, input.expiresIn - 60) * 1000
          : Date.now() + 50 * 60 * 1000,
      });
    }
    const existing = get().user;
    const same = existing && existing.id === input.id;
    const user = same
      ? {
          ...existing,
          email: input.email || existing.email,
          displayName: input.displayName || existing.displayName,
          provider: input.provider,
          driveConnected: input.provider === 'google' ? driveOk : existing.driveConnected,
          driveLink: input.provider === 'google' ? (driveOk ? 'google' : existing.driveLink) : existing.driveLink,
        }
      : makeUser({
          id: input.id,
          email: input.email,
          displayName: input.displayName,
          provider: input.provider,
          driveConnected: driveOk,
          driveLink: driveOk ? 'google' : null,
        });
    set({ user: ensurePersonalBandColor(user) });
    persist(get());
    await reloadLibrary();
  },

  async attachGoogleDrive(input) {
    await saveGoogleAuth({
      accessToken: input.accessToken,
      refreshToken: input.refreshToken,
      clientId: input.clientId,
      scope: input.scope,
      expiresAt: input.expiresIn
        ? Date.now() + Math.max(30, input.expiresIn - 60) * 1000
        : Date.now() + 50 * 60 * 1000,
    });
    get().connectDrive('google');
    const { useSyncStore } = await import('./syncStore');
    useSyncStore.getState().finish({
      lastSyncedAt: Date.now(),
      needsFileRefresh: false,
      message: null,
    });
  },

  completeOnboarding(input) {
    const { user, reservedColors } = get();
    if (!user) {
      return;
    }
    const usageTypes = input.usageTypes.length > 0
      ? input.usageTypes
      : input.usageType
        ? [input.usageType]
        : [];
    const usageType = primaryUsage(usageTypes);
    const asBand = usageTypes.includes('band');
    const bands = asBand ? input.bands ?? user.bands ?? [] : user.bands ?? [];
    const bandColor = asBand
      ? bands[0]?.color ?? input.bandColor ?? null
      : user.bandColor;
    const nextReserved = Array.from(
      new Set([...reservedColors, ...bands.map((band) => band.color)]),
    );
    const driveLink = asBand ? input.driveLink ?? user.driveLink : user.driveLink;
    set({
      reservedColors: nextReserved,
      user: ensurePersonalBandColor({
        ...user,
        onboarded: true,
        usageType,
        usageTypes,
        bands,
        activeBandId: bands[0]?.id ?? null,
        driveLink,
        driveConnected: asBand ? driveLink != null || user.driveConnected : user.driveConnected,
        bandColor,
        markersEditableByOthers: asBand ? input.markersEditableByOthers === true : true,
      }),
    });
    persist(get());
  },

  setUsageTypes(usageTypes) {
    const { user } = get();
    if (!user) {
      return;
    }
    set({
      user: ensurePersonalBandColor({
        ...user,
        usageTypes,
        usageType: primaryUsage(usageTypes),
      }),
    });
    persist(get());
  },

  upsertBand(band) {
    const { user, reservedColors } = get();
    if (!user) {
      return;
    }
    const trimmed = { ...band, name: band.name.trim() };
    if (!trimmed.name) {
      return;
    }
    const exists = user.bands.some((item) => item.id === trimmed.id);
    const bands = exists
      ? user.bands.map((item) => (item.id === trimmed.id ? trimmed : item))
      : [...user.bands, trimmed];
    set({
      reservedColors: Array.from(new Set([...reservedColors, trimmed.color])),
      user: normalizeSessionUser({
        ...user,
        bands,
        activeBandId: user.activeBandId ?? trimmed.id,
      }),
    });
    persist(get());
  },

  removeBand(bandId) {
    const { user } = get();
    if (!user) {
      return;
    }
    const bands = user.bands.filter((band) => band.id !== bandId);
    set({
      user: normalizeSessionUser({
        ...user,
        bands,
        activeBandId: user.activeBandId === bandId ? bands[0]?.id ?? null : user.activeBandId,
      }),
    });
    persist(get());
  },

  setActiveBand(bandId) {
    const { user } = get();
    if (!user || !user.bands.some((band) => band.id === bandId)) {
      return;
    }
    set({
      user: normalizeSessionUser({
        ...user,
        activeBandId: bandId,
      }),
    });
    persist(get());
  },

  connectDrive(link) {
    const { user } = get();
    if (!user) {
      return;
    }
    set({
      user: {
        ...user,
        driveConnected: true,
        driveLink: link,
      },
    });
    persist(get());
  },

  markDriveUnlinked() {
    const { user } = get();
    if (!user) {
      return;
    }
    if (!user.driveConnected && user.driveLink == null) {
      return;
    }
    set({
      user: {
        ...user,
        driveConnected: false,
        driveLink: null,
      },
    });
    persist(get());
  },

  async logout() {
    const op = ++sessionOpGeneration;
    await flushLibraryBeforeOwnerChange();
    await releaseSessionRuntime();
    if (op !== sessionOpGeneration) {
      return;
    }
    await clearGoogleToken().catch(() => undefined);
    set({ user: null });
    persist(get());
    await reloadLibrary();
  },

  async deleteAccount(opts) {
    const { user } = get();
    if (!user) {
      return;
    }
    const op = ++sessionOpGeneration;
    await flushLibraryBeforeOwnerChange();
    await releaseSessionRuntime();
    if (op !== sessionOpGeneration) {
      return;
    }
    if (opts?.purgeLibrary === true) {
      const { purgeUserLibraryData } = await import('../files/purgeUserData');
      await purgeUserLibraryData(user.id);
    }
    const accounts = await loadLocalAccounts();
    await saveLocalAccounts(accountsWithoutUser(accounts, user));
    await clearGoogleToken().catch(() => undefined);
    if (op !== sessionOpGeneration) {
      return;
    }
    set({ user: null });
    persist(get());
    await reloadLibrary();
  },
}));

export function unusedBandColors(): string[] {
  return availableBandColors(useSessionStore.getState().reservedColors);
}
