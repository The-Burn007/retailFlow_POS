import { ApiError } from './api.ts';
import type { SupportedLocale } from '../shared/types.ts';

const TECHNICAL_PATTERNS: Array<{
  pattern: RegExp;
  es: string;
  en: string;
}> = [
  {
    pattern: /invalid email or password|invalid credentials|authentication failed|incorrect password/i,
    es: 'Correo o contraseña incorrectos. Compruébalo e inténtalo de nuevo.',
    en: 'Incorrect email or password. Please check and try again.',
  },
  {
    pattern: /too many.*attempt|rate limit|locked/i,
    es: 'Demasiados intentos. Espera un momento e inténtalo de nuevo.',
    en: 'Too many attempts. Please wait a moment and try again.',
  },
  {
    pattern: /password_change_required|must change.*password|temporary password/i,
    es: 'Debes cambiar tu contraseña temporal en Configuración antes de continuar.',
    en: 'Please update your temporary password in Settings before continuing.',
  },
  {
    pattern: /constraint|duplicate key|unique violation|foreign key|syntax error|sql|postgres|database|drizzle/i,
    es: 'Esta acción no se puede completar. Comprueba los datos e inténtalo de nuevo.',
    en: 'This action cannot be completed. Please check the details and try again.',
  },
  {
    pattern: /failed to fetch|networkerror|network request failed|load failed|econnrefused|fetch failed|timeout|timed out/i,
    es: 'No hay conexión con el servicio. Comprueba tu conexión e inténtalo de nuevo.',
    en: 'Service temporarily unavailable. Please check your connection and try again.',
  },
  {
    pattern: /request failed with status 5\d\d|internal server error|bad gateway|service unavailable/i,
    es: 'El servicio no está disponible temporalmente. Inténtalo de nuevo en unos momentos.',
    en: 'Service temporarily unavailable. Please try again shortly.',
  },
  {
    pattern: /request failed with status 404|entity not found|not found/i,
    es: 'No se encontró el elemento solicitado.',
    en: 'Item not found.',
  },
  {
    pattern: /request failed with status 403|forbidden|insufficient permission|missing required permission/i,
    es: 'No tienes permiso para realizar esta acción.',
    en: 'You do not have permission to do this.',
  },
  {
    pattern: /request failed with status 401|unauthorized|session expired|invalid token/i,
    es: 'Tu sesión ha caducado. Vuelve a iniciar sesión.',
    en: 'Your session has expired. Please sign in again.',
  },
  {
    pattern: /request failed with status/i,
    es: 'Algo ha salido mal. Inténtalo de nuevo.',
    en: 'Something went wrong. Please try again.',
  },
];

/**
 * Translates technical API, network, or database errors into short, calm,
 * actionable messages for shop owners, managers, and cashiers while keeping
 * clear operational validation messages intact.
 */
export function formatUserError(
  error: unknown,
  locale: SupportedLocale,
  fallback?: { es: string; en: string }
): string {
  const defaultMsg =
    fallback?.[locale] ??
    (locale === 'es'
      ? 'Algo ha salido mal. Inténtalo de nuevo.'
      : 'Something went wrong. Please try again.');

  if (error instanceof ApiError) {
    if (error.status === 401) {
      return locale === 'es'
        ? 'Tu sesión ha caducado. Vuelve a iniciar sesión.'
        : 'Your session has expired. Please sign in again.';
    }
    if (error.status === 403) {
      if (error.code === 'PASSWORD_CHANGE_REQUIRED') {
        return locale === 'es'
          ? 'Debes cambiar tu contraseña temporal en Configuración antes de continuar.'
          : 'Please update your temporary password in Settings before continuing.';
      }
      return locale === 'es'
        ? 'No tienes permiso para realizar esta acción.'
        : 'You do not have permission to do this.';
    }
    if (error.status === 404) {
      return locale === 'es' ? 'No se encontró el elemento solicitado.' : 'Item not found.';
    }
    if (error.status === 429) {
      return locale === 'es'
        ? 'Demasiados intentos. Espera un momento e inténtalo de nuevo.'
        : 'Too many attempts. Please wait a moment and try again.';
    }
    if (error.status >= 500) {
      return locale === 'es'
        ? 'El servicio no está disponible temporalmente. Inténtalo de nuevo en unos momentos.'
        : 'Service temporarily unavailable. Please try again shortly.';
    }
  }

  const rawMessage = error instanceof Error ? error.message.trim() : '';
  if (!rawMessage) return defaultMsg;

  for (const rule of TECHNICAL_PATTERNS) {
    if (rule.pattern.test(rawMessage)) {
      return locale === 'es' ? rule.es : rule.en;
    }
  }

  // If the message looks like a raw technical stack or internal code, fall back cleanly.
  if (
    rawMessage.length > 220 ||
    /\b(ECONN|ERR_|TypeError|SyntaxError|ReferenceError|SQLITE_|PG_|HTTP \d{3})\b/.test(rawMessage)
  ) {
    return defaultMsg;
  }

  return rawMessage;
}
