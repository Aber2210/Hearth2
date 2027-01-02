// Test-only fixture for non-consent suites under the D7 level-triggered consent gate (ADR-035).
// It records real consent for the test plan's still-missing sensitive techs through the real consent store
// and audit journal BEFORE calling the unmodified createHub — production has no skip-consent option.
import { createConsentStore } from '../src/consent.ts';
import { createJournal } from '../src/journal.ts';
import { createHub, type Hub } from '../src/server.ts';
import type { HubOptions } from '../src/hubOptions.ts';

/** Pre-grant only the consent technologies the test plan still lacks, then create a real unmodified hub. */
export async function createHubWithFixtureConsent(options: HubOptions): Promise<Hub> {
  const journal = createJournal(options.dataDir, options.now);
  const store = createConsentStore(journal, options.now === undefined ? {} : { now: options.now });
  const { missing } = store.status(options.plan);
  if (missing.length > 0) {
    store.grant({ techIds: missing, grantedBy: '测试夹具（部署前知情同意）' });
  }
  return createHub(options);
}
