// Build-time configuration for storage and sync, read from `import.meta.env`
// (Astro exposes `PUBLIC_*` variables to the browser). Every getter has a
// safe fallback so unit tests and builds without the variables still work.
//
// The lead owns src/env.d.ts; this module deliberately reads the env through
// a cast so it type-checks whether or not that declaration exists.

type Env = Partial<Record<string, string | boolean | undefined>>;

function env(): Env {
  try {
    return (import.meta as unknown as { env?: Env }).env ?? {};
  } catch {
    return {};
  }
}

function str(name: string): string | undefined {
  const v = env()[name];
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined;
}

/** Dropbox app key (public; PKCE needs no secret). `undefined` = Dropbox disabled in this build. */
export function dropboxAppKey(): string | undefined {
  return str('PUBLIC_DROPBOX_APP_KEY');
}

/**
 * This site's own CORS proxy / OAuth worker (no trailing slash), `''` when it has none. Never a made-up
 * address: it is given tokens and journals, so whoever came to own that address would get them.
 */
export function gitProxy(): string {
  return (str('PUBLIC_GIT_PROXY') ?? '').replace(/\/+$/, '');
}

/** GitHub App client id (optional; pasted tokens work without it). Sign-in also needs the worker. */
export function githubClientId(): string | undefined {
  return str('PUBLIC_GITHUB_CLIENT_ID');
}

/** The GitHub App's name in its address, `github.com/apps/<name>`: where people choose its repositories. */
export function githubApp(): string | undefined {
  return str('PUBLIC_GITHUB_APP');
}

/** Everything sign-in needs, in one object (pass explicit values in tests). */
export interface AuthConfig {
  dropboxAppKey?: string | undefined;
  githubClientId?: string | undefined;
  /** Worker base URL for the GitHub code exchange. */
  worker?: string | undefined;
}

export function authConfig(): AuthConfig {
  return { dropboxAppKey: dropboxAppKey(), githubClientId: githubClientId(), worker: gitProxy() || undefined };
}
