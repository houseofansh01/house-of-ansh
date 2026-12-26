/**
 * Public store health and centralized non-sensitive business rules config endpoint.
 * GET /api/health
 */
import { applyCors, sendJson } from '../lib/server/auth-middleware.js';
import {
  COD_ENABLED,
  COUPONS_ENABLED,
  CURRENCY,
  FOUNDER_DELIVERY_FEE,
  FREE_SHIPPING_THRESHOLD,
  IN_STOCK_DISPATCH_TEXT,
  STANDARD_SHIPPING_FEE,
  getApprovedFounderPins
} from '../lib/server/business-rules.js';
import { getPaymentProviderStatus } from '../lib/server/payments/payment-provider.js';

export function createHealthHandler(providerOverride = null) {
  return async (req, res) => {
    applyCors(req, res);
    if (req.method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' });
      return;
    }

    const founderPins = getApprovedFounderPins();
    const paymentProvider = getPaymentProviderStatus(providerOverride);
    sendJson(res, 200, {
      ok: true,
      service: 'house-of-ansh-api',
      phase: '3',
      rules: {
        currency: CURRENCY,
        freeShippingThreshold: FREE_SHIPPING_THRESHOLD,
        standardShippingFee: STANDARD_SHIPPING_FEE,
        founderDeliveryFee: FOUNDER_DELIVERY_FEE,
        founderDeliveryConfigured: founderPins.size > 0,
        // Expose only count publicly or safe PIN list only if configured; keep null/empty until configured
        founderEligiblePins: founderPins.size > 0 ? Array.from(founderPins) : [],
        codEnabled: COD_ENABLED,
        couponsEnabled: COUPONS_ENABLED,
        inStockDispatchText: IN_STOCK_DISPATCH_TEXT,
        madeToOrderAdvanceRequired: true,
        paymentProvider
      }
    });
  };
}

export default createHealthHandler();
