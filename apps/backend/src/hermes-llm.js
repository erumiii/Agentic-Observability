import { WHITELIST_ACTIONS } from './hermes.js';

const WHITELIST_SET = new Set(WHITELIST_ACTIONS);
const CONFIDENCE_SET = new Set(['low', 'medium', 'high']);
const MAX_DIAGNOSIS_CHARS = 1000;

function extractJsonText(rawText) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  if (fenced) return fenced[1].trim();
  return trimmed;
}

/**
 * Parse and strictly validate LLM diagnosis JSON against WHITELIST_ACTIONS.
 */
export function parseLlmDiagnosisResponse(rawText) {
  const jsonText = extractJsonText(rawText);
  if (!jsonText) {
    return { ok: false, reason: 'empty_llm_response' };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, reason: 'invalid_llm_json' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'llm_response_not_object' };
  }

  if (typeof parsed.diagnosis !== 'string' || !parsed.diagnosis.trim()) {
    return { ok: false, reason: 'missing_diagnosis' };
  }

  const action = parsed.recommendedAction;
  if (action !== null && (typeof action !== 'string' || !WHITELIST_SET.has(action))) {
    return { ok: false, reason: 'non_whitelisted_action' };
  }

  const confidence = parsed.confidence;
  if (typeof confidence !== 'string' || !CONFIDENCE_SET.has(confidence)) {
    return { ok: false, reason: 'invalid_confidence' };
  }

  return {
    ok: true,
    diagnosis: parsed.diagnosis.trim().slice(0, MAX_DIAGNOSIS_CHARS),
    recommendedAction: action,
    confidence,
  };
}

function buildMessages({ alert, context }) {
  const systemPrompt = [
    'You are Hermes, the central observability incident analyzer for a single Linux VM.',
    'Respond with ONLY a valid JSON object matching this exact schema:',
    '{"diagnosis":"<concise root-cause summary>","recommendedAction":<action_or_null>,"confidence":"low"|"medium"|"high"}',
    `Allowed values for recommendedAction: ${WHITELIST_ACTIONS.map((a) => `"${a}"`).join(', ')}, or null.`,
    'Never invent shell commands or actions outside that list.',
    'For missing_heartbeat or unclear root cause, set recommendedAction to null.',
  ].join('\n');

  const userPayload = {
    alert: {
      id: alert?.id ?? null,
      hostId: alert?.hostId ?? context?.hostId ?? null,
      alertType: alert?.alertType ?? alert?.type ?? null,
      status: alert?.status ?? null,
      openedAt: alert?.openedAt ?? null,
    },
    hostMetadata: context?.hostMetadata ?? {},
    metricSummary: context?.metricSummary ?? {},
    recentAlerts: context?.recentAlerts ?? [],
    remediationHistory: context?.remediationHistory ?? [],
  };

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: JSON.stringify(userPayload) },
  ];
}

/**
 * Create a BYOK OpenAI-compatible LLM client for Hermes.
 * apiKey is optional so local endpoints (e.g. Ollama) work cleanly too.
 */
export function createHermesLlmClient({
  apiUrl,
  apiKey = '',
  model,
  timeoutMs = 15000,
  fetchImpl = fetch,
} = {}) {
  const normalizedUrl = typeof apiUrl === 'string' ? apiUrl.trim() : '';
  const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const normalizedModel = typeof model === 'string' ? model.trim() : '';

  return {
    isConfigured() {
      return Boolean(normalizedUrl && normalizedModel);
    },

    async analyze({ alert, context }) {
      if (!this.isConfigured()) {
        return { ok: false, reason: 'llm_not_configured' };
      }

      const headers = { 'content-type': 'application/json' };
      if (normalizedKey) {
        headers.authorization = `Bearer ${normalizedKey}`;
      }

      try {
        const response = await fetchImpl(normalizedUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: normalizedModel,
            temperature: 0.1,
            messages: buildMessages({ alert, context }),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          return { ok: false, reason: `llm_http_${response.status}` };
        }

        const body = await response.json();
        const content = body?.choices?.[0]?.message?.content;
        const validated = parseLlmDiagnosisResponse(content);
        if (!validated.ok) {
          return validated;
        }

        return {
          ok: true,
          model: normalizedModel,
          diagnosis: validated.diagnosis,
          recommendedAction: validated.recommendedAction,
          confidence: validated.confidence,
        };
      } catch (error) {
        return { ok: false, reason: error?.message || 'llm_request_failed' };
      }
    },
  };
}
