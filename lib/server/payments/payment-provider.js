/**
 * Gateway-independent Payment Provider interface & unconfigured default adapter.
 * PayU or another future adapter implements the same contract without changing core services.
 */
import { HttpError } from '../auth-middleware.js';

export const UNAVAILABLE_PAYMENT_MESSAGE =
  'Online payments are temporarily unavailable. Please try again later.';

/**
 * Inspect whether an online payment provider is currently configured and enabled.
 * Returns NOT_CONFIGURED cleanly while PayU merchant integration is pending.
 */
export function getPaymentProviderStatus(providerOverride = null) {
  if (providerOverride && typeof providerOverride.getStatus === 'function') {
    return providerOverride.getStatus();
  }
  return {
    configured: false,
    enabled: false,
    activeProvider: null,
    plannedProvider: 'payu',
    status: 'NOT_CONFIGURED',
    message: UNAVAILABLE_PAYMENT_MESSAGE
  };
}

/**
 * Default unconfigured provider adapter implementing the full provider contract.
 */
export const UnconfiguredPaymentProvider = Object.freeze({
  name: 'none',

  isConfigured() {
    return false;
  },

  getStatus() {
    return getPaymentProviderStatus();
  },

  async initiatePayment() {
    return {
      configured: false,
      status: 'NOT_CONFIGURED',
      provider: 'none',
      message: UNAVAILABLE_PAYMENT_MESSAGE
    };
  },

  async verifyCallback() {
    throw new HttpError(
      503,
      'PAYMENT_PROVIDER_NOT_CONFIGURED',
      UNAVAILABLE_PAYMENT_MESSAGE
    );
  },

  async verifyWebhook() {
    throw new HttpError(
      503,
      'PAYMENT_PROVIDER_NOT_CONFIGURED',
      UNAVAILABLE_PAYMENT_MESSAGE
    );
  },

  async createRefund() {
    throw new HttpError(
      503,
      'PAYMENT_PROVIDER_NOT_CONFIGURED',
      UNAVAILABLE_PAYMENT_MESSAGE
    );
  }
});

/**
 * Resolve the configured provider adapter (defaults to explicit NOT_CONFIGURED stub
 * unless tests inject a provider mock). Never silently auto-enables unconfigured gateways.
 */
export function getPaymentProviderAdapter(requestedProvider = '', providerOverride = null) {
  if (providerOverride) return providerOverride;
  if (requestedProvider && requestedProvider !== 'none' && requestedProvider !== 'unconfigured') {
    return UnconfiguredPaymentProvider;
  }
  return UnconfiguredPaymentProvider;
}
