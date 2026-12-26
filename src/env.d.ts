/// <reference types="astro/client" />
interface ImportMetaEnv {
  readonly PUBLIC_GIT_PROXY?: string;
  readonly PUBLIC_DROPBOX_APP_KEY?: string;
  readonly PUBLIC_GITHUB_CLIENT_ID?: string;
  readonly PUBLIC_GITHUB_APP?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}
declare const __ENGINE__: {
  file: string;
  size: number;
  sha256: string;
  hledger: string;
  flavor: string;
  reactor: { file: string; size: number; jsffi: string; sha256: string } | null;
};
declare const __APP_VERSION__: string;
