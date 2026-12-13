export { timeoutDuration } from './error-messages.js';
import { explainError, timeoutDuration } from './error-messages.js';
import { english, type Translator } from './text.js';
/** Safe, structured diagnostics shared by headless backends and their transports. */
export type FailureSource = 'model' | 'harness' | 'bridge' | 'helper' | 'transport';
/** What a model service answered to a request it did not accept, kept with the session for a later post-mortem. */
export interface ServiceResponse { status: number; request_id?: string; body?: string; /** The service's own explanation, read from its error body. */ says?: string }
export interface FailureDetails { source: FailureSource; component: string; reason: string; recovery: string; timeoutMs?: number; response?: ServiceResponse }
/** A model service answered with an HTTP error. */
export class ServiceError extends Error {
  constructor(message: string, readonly response: ServiceResponse) { super(message); }
}
const ID_HEADERS = ['request-id', 'x-request-id', 'x-goog-request-id'];
/**
 * The error for a model service's HTTP error answer. Its status, request ID (quote it to the provider's support) and body are
 * kept. Bodies of key errors (401, 403) are left out: some repeat part of the key. The service's own explanation, when its
 * body has one, is kept as `says` and shown to the user. A request refused as invalid (400, 422) also names it in the
 * message, since it says which part of the request was wrong.
 */
export async function serviceError(provider: string, response: { status: number; headers?: { get(name: string): string | null }; text?(): Promise<string> }, reason: string): Promise<ServiceError> {
  const id = ID_HEADERS.map(name => response.headers?.get(name)).find(Boolean);
  let body = '';
  if (response.status !== 401 && response.status !== 403) { try { body = (await response.text!()).slice(0, 4000); } catch { body = ''; } }
  let said: unknown;
  try { const data = JSON.parse(body) as Record<string, unknown>; const error = data.error; said = typeof error === 'string' ? error : (error as Record<string, unknown> | undefined)?.message ?? data.message ?? data.detail; } catch { said = undefined; }
  const text = typeof said === 'string' ? said.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 400) : '';
  const answer: ServiceResponse = { status: response.status, ...(id ? { request_id: id } : {}), ...(body ? { body } : {}), ...(text ? { says: text } : {}) };
  if (response.status !== 400 && response.status !== 422) return new ServiceError(`${provider} request failed (HTTP ${response.status}). ${reason}`, answer);
  return new ServiceError(`${provider} refused the request (HTTP ${response.status}).${text ? ` The service says: ${text}` : ''}`, answer);
}
/**
 * The error for an error event inside a model service's stream (its HTTP answer was 200). The service's explanation is kept
 * as `says` and shown to the user, the event as the body for a post-mortem; any copy of the API key in them is removed.
 */
export function streamError(provider: string, event: Record<string, unknown>, apiKey = ''): ServiceError {
  const hide = (value: string) => apiKey.length >= 8 ? value.split(apiKey).join('[API key]') : value;
  const field = (value: unknown, key: string) => value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
  const said = [field(event.error, 'message'), event.error, event.message, field(field(event.response, 'error'), 'message'), field(field(event.interaction, 'error'), 'message')].find(value => typeof value === 'string' && value.trim());
  const says = typeof said === 'string' ? hide(said).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 400) : '';
  return new ServiceError(`${provider} generation failed; no tools were executed.`, { status: 200, body: hide(JSON.stringify(event)).slice(0, 4000), ...(says ? { says } : {}) });
}
export class DiagnosticError extends Error {
  constructor(readonly failure: FailureDetails) { super(failure.reason); }
}
export function failureDetails(error: unknown, source: FailureSource = 'harness', component = 'Harness backend', recovery = 'Check the selected workspace and harness settings, then retry.', timeoutMs?: number): FailureDetails {
  if (error instanceof Error && 'failure' in error && error.failure) return error.failure as FailureDetails;
  return { source, component, reason: String(error instanceof Error ? error.message : error), recovery, ...(timeoutMs === undefined ? {} : { timeoutMs }), ...(error instanceof ServiceError ? { response: error.response } : {}) };
}
/** Callers supply a safe fallback when a transport did not provide details. */
export function failureText(error: unknown, fallback: string, text: Translator = english): string {
  if (!(error instanceof Error) || !('failure' in error) || !error.failure) return presentFailure(undefined, fallback, text);
  return presentFailure(error.failure as FailureDetails, fallback, text);
}

/** Presentation only: the source and raw reason remain part of the diagnostic. The raw reason is never translated. */
export function presentFailure(failure: FailureDetails | undefined, fallback: string, text: Translator = english): string {
  const reason = failure ? failure.reason : fallback;
  const explanation = explainError(reason);
  if (!failure && !explanation) return fallback;
  const sources = { model: text.t('Model service'), harness: text.t('Harness'), bridge: text.t('Connection to your local computer'), helper: text.t('Tokenizer helper on this computer'), transport: text.t('Browser connection to the harness') };
  const unexplained = { model: text.t('The model service could not complete this action.'), harness: text.t('The harness could not complete this action.'), bridge: text.t('The connection to your local computer could not complete this action.'), helper: text.t('The tokenizer helper on this computer could not complete this action.'), transport: text.t('The browser connection to the harness could not complete this action.') };
  const where = failure ? '\n' + text.t('Where: {place} ({component})', { place: sources[failure.source], component: failure.component }) : '';
  // The service's own explanation is often the clearest one (a retired model names its replacement), so it is shown, untranslated.
  const says = failure?.response?.says ? '\n' + text.t('The service says: {text}', { text: failure.response.says }) : '';
  const message = (explanation ? text.t(explanation.message) : unexplained[failure!.source]) + says;
  const next = explanation ? text.t(explanation.next) : failure!.recovery;
  const statedLimit = reason.match(/\[Time limit: ([^\]]+)\]/);
  const limit = failure?.timeoutMs === undefined ? statedLimit?.[1] : timeoutDuration(failure.timeoutMs, text);
  const timeout = limit === undefined ? '' : '\n' + text.t('Time limit: {limit}.', { limit });
  // The service's own answer stays raw, like the reason: it is what a post-mortem or the provider's support needs.
  const answer = failure?.response ? `\nHTTP ${failure.response.status}${failure.response.request_id ? ` · request-id ${failure.response.request_id}` : ''}${failure.response.body ? `\n${failure.response.body}` : ''}` : '';
  return `${message}${where}${timeout}\n${text.t('To continue: {next}', { next })}\n\n${text.t('Technical details:')} ${reason}${answer}`;
}
