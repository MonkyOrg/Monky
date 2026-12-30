import { requireNativeModule } from 'expo';

export interface PageHop {
  status: number;
  /** Where a redirect points at; following it is up to the caller, after checking the new host. */
  location: string | null;
  contentType: string;
  /** Empty unless the answer was 200 with the asked content type. */
  body: string;
}

interface MonkyNetNative {
  /** Every address a name (or an IP literal) resolves to; rejects when it resolves to none. */
  resolve(host: string): Promise<string[]>;
  /**
   * One GET, redirects not followed and no cookies. On Android the connection only uses the `addresses`
   * already checked; iOS has no way to pin them and resolves the name again.
   */
  read(url: string, addresses: string[], contentType: string, maxBytes: number, timeoutMs: number, userAgent: string): Promise<PageHop>;
}

export default requireNativeModule<MonkyNetNative>('MonkyNet');
