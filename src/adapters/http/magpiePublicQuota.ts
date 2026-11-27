/**
 * Read Magpie's last kept public quota snapshot.
 *
 * The provider response stays inside this adapter. The product only receives
 * a four-state summary and the snapshot time, so account names, model IDs,
 * percentages, keys and upstream error text do not enter pages or Pi sessions.
 */

import type {
  PublicProviderQuotaStatus,
  PublicProviderQuotaView,
} from "../../contracts/providerProfile.js";
import type { PublicProviderQuotaSource } from "../../ports/publicProviderQuota.js";

const DEFAULT_CACHE_TTL_MS = 45_000;
const DEFAULT_TIMEOUT_MS = 2_000;

export interface MagpiePublicQuotaOptions {
  readonly gatewayOrigin: string;
  /** Provider ID used by Magpie's quota report. */
  readonly provider: string;
  /** Provider ID in the host's Pi profile when it uses a local alias. */
  readonly profileProvider?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly readSecret?: (() => string | undefined) | undefined;
  readonly secretRequired?: boolean | undefined;
  readonly now?: (() => Date) | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
}

interface QuotaWindow {
  readonly remaining?: unknown;
  readonly unlimited?: unknown;
  readonly balance?: unknown;
  readonly text?: unknown;
}

interface QuotaEntry {
  readonly provider?: unknown;
  readonly readAt?: unknown;
  readonly asOf?: unknown;
  readonly windows?: unknown;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function timestamp(value: unknown): number | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function windowStatus(window: QuotaWindow): PublicProviderQuotaStatus {
  if (window.unlimited === true) return "ample";
  const balance = finiteNumber(window.balance);
  if (balance !== undefined) return balance > 0 ? "ample" : "exhausted";
  // Magpie reports remaining as a percentage, independently of its optional count limit.
  const remaining = finiteNumber(window.remaining);
  if (window.text === true || remaining === undefined || remaining < 0 || remaining > 100) return "unavailable";
  if (remaining === 0) return "exhausted";
  if (remaining <= 20) return "limited";
  return "ample";
}

export function projectMagpiePublicQuota(
  payload: unknown,
  provider: string,
): PublicProviderQuotaView {
  const rows =
    payload !== null && typeof payload === "object" &&
      Array.isArray((payload as { readonly data?: unknown }).data)
      ? (payload as { readonly data: readonly (QuotaEntry | null)[] }).data
      : [];
  const measurements = rows.flatMap((row) => {
    if (row?.provider !== provider || !Array.isArray(row.windows)) return [];
    const statuses = (row.windows as readonly (QuotaWindow | null)[])
      .filter((window) => window !== null && typeof window === "object")
      .map(windowStatus)
      .filter((status) => status !== "unavailable");
    if (statuses.length === 0) return [];
    return [{ statuses, observed: timestamp(row.readAt) ?? timestamp(row.asOf) }];
  });
  const statuses = measurements.flatMap((measurement) => measurement.statuses);
  if (statuses.length === 0) return { status: "unavailable" };

  const status = statuses.includes("exhausted")
    ? "exhausted"
    : statuses.includes("limited")
      ? "limited"
      : "ample";
  const observed = measurements.reduce<number | undefined>(
    (oldest, measurement) => oldest === undefined || measurement.observed === undefined
      ? undefined
      : Math.min(oldest, measurement.observed),
    Infinity,
  );
  return observed === undefined
    ? { status }
    : { status, updated_at: new Date(observed).toISOString() };
}

export class MagpiePublicQuota implements PublicProviderQuotaSource {
  private readonly gatewayOrigin: string;
  private readonly provider: string;
  private readonly profileProvider: string;
  private readonly fetchImpl: typeof fetch;
  private readonly readSecret: (() => string | undefined) | undefined;
  private readonly secretRequired: boolean;
  private readonly now: () => Date;
  private readonly cacheTtlMs: number;
  private readonly timeoutMs: number;
  private view: PublicProviderQuotaView | undefined;
  private expiresAt = 0;
  private refreshing: Promise<void> | undefined;

  constructor(options: MagpiePublicQuotaOptions) {
    const origin = new URL(options.gatewayOrigin);
    if ((origin.protocol !== "https:" &&
        !(origin.protocol === "http:" &&
          ["127.0.0.1", "[::1]", "localhost"].includes(origin.hostname))) ||
        origin.username !== "" || origin.password !== "" ||
        origin.pathname !== "/" || origin.search !== "" || origin.hash !== "") {
      throw new Error("invalid_magpie_quota_origin");
    }
    this.gatewayOrigin = origin.origin;
    this.provider = options.provider;
    this.profileProvider = options.profileProvider ?? options.provider;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.readSecret = options.readSecret;
    this.secretRequired = options.secretRequired ?? false;
    this.now = options.now ?? (() => new Date());
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  statusFor(provider: string): PublicProviderQuotaView | undefined {
    return provider === this.profileProvider ? this.view : undefined;
  }

  refresh(): Promise<void> {
    if (this.refreshing !== undefined) return this.refreshing;
    if (this.now().getTime() < this.expiresAt) return Promise.resolve();
    this.refreshing = this.load().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async load(): Promise<void> {
    const fallbackTime = this.now();
    const headers = new Headers({ accept: "application/json" });
    const secret = this.readSecret?.();
    if (secret !== undefined && secret.length > 0) {
      headers.set("authorization", `Bearer ${secret}`);
    }
    let view: PublicProviderQuotaView = { status: "unavailable" };
    try {
      if (this.secretRequired && (secret === undefined || secret.length === 0)) {
        return;
      }
      const response = await this.fetchImpl(
        `${this.gatewayOrigin}/v1/magpie/quotas?kept=1`,
        {
          method: "GET",
          headers,
          redirect: "error",
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );
      if (response.ok) {
        view = projectMagpiePublicQuota(
          await response.json(),
          this.provider,
        );
      }
    } catch {
      // Quota is advisory; an unavailable snapshot must not block model use.
    } finally {
      this.view = view;
      this.expiresAt = fallbackTime.getTime() + this.cacheTtlMs;
    }
  }
}
