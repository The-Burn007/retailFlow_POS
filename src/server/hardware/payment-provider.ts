import type { PaymentTerminalProviderDiagnostics } from '../../shared/hardware/types.ts';

export interface ServerPaymentProviderEnvConfig {
  readonly providerName: string;
  readonly merchantIdPresent: boolean;
  readonly terminalIdPresent: boolean;
  readonly apiKeyPresent: boolean;
  readonly endpointConfigured: boolean;
  readonly credentialsConfigured: boolean;
}

/**
 * Reads payment terminal provider configuration strictly from server-side `process.env`.
 *
 * Security guarantee:
 * - Raw secret values (API keys, shared secrets, merchant credentials) are NEVER returned
 *   by this helper or serialized into API responses.
 * - Frontend code cannot access these variables (none are prefixed with `VITE_`).
 */
export function readServerPaymentProviderConfig(
  env: NodeJS.ProcessEnv = process.env
): ServerPaymentProviderEnvConfig {
  const providerName =
    env.PAYMENT_TERMINAL_PROVIDER?.trim() ||
    'Unconfigured Bank Terminal Provider (Awaiting Authentic Bank SDK)';
  const merchantIdPresent = Boolean(env.PAYMENT_TERMINAL_MERCHANT_ID?.trim());
  const terminalIdPresent = Boolean(env.PAYMENT_TERMINAL_TERMINAL_ID?.trim());
  const apiKeyPresent = Boolean(env.PAYMENT_TERMINAL_API_KEY?.trim());
  const endpointConfigured = Boolean(env.PAYMENT_TERMINAL_ENDPOINT?.trim());

  const credentialsConfigured =
    merchantIdPresent && terminalIdPresent && apiKeyPresent && endpointConfigured;

  return {
    providerName,
    merchantIdPresent,
    terminalIdPresent,
    apiKeyPresent,
    endpointConfigured,
    credentialsConfigured,
  };
}

/**
 * Builds truthful diagnostics for the bank-provided card payment terminal.
 *
 * Bank dependency rule:
 * Because the actual bank, payment terminal model, and official SDK have NOT been supplied,
 * RetailFlow POS never invents proprietary protocols or claims live bank integration is complete.
 */
export function buildPaymentTerminalDiagnostics(
  env: NodeJS.ProcessEnv = process.env
): PaymentTerminalProviderDiagnostics {
  const cfg = readServerPaymentProviderConfig(env);
  const isDev = env.NODE_ENV !== 'production';

  return {
    providerId: 'external_bank_terminal',
    providerName: cfg.providerName,
    manufacturer: null,
    model: null,
    mode: isDev ? 'simulated' : 'unavailable',
    status: 'requires_provider_sdk',
    isSimulated: isDev,
    physicallyConnected: false,
    testedOnPhysicalHardware: false,
    requiresProviderSdk: true,
    credentialsConfigured: cfg.credentialsConfigured,
    serverSideCredentialsOnly: true,
    bankDependencyNotice:
      'Actual Spanish bank acquirer, physical terminal model, and official provider SDK have not been supplied. Real bank payment integration is NOT complete; use manual standalone verification or the development-only simulator until authentic provider documentation and physical hardware are available.',
    supportedOperations: ['request', 'status', 'cancel', 'reconcile'],
  };
}
