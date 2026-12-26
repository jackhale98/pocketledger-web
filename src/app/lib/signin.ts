// Leaving for a provider's sign-in page and coming back to the settings.
import { availableSignIns, beginSignIn, type SignInProvider } from '$lib/auth';
import { authConfig } from '$lib/config';

export const canSignIn = (provider: SignInProvider) => availableSignIns(authConfig()).includes(provider);

/** `vaultId`: signing in again for a journal that is already here; otherwise a new one is being connected. */
export function signIn(provider: SignInProvider, vaultId?: string) {
  const base = new URL(import.meta.env.BASE_URL.replace(/\/?$/, '/'), location.origin);
  return beginSignIn(provider, authConfig(), {
    redirectUri: new URL('auth/callback/', base).href,
    returnTo: `${base.pathname}app/#/settings${vaultId ? '' : `?connect=${provider}`}`,
    ...(vaultId ? { vaultId } : {}),
  });
}
