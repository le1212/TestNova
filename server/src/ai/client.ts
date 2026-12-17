export { contentToText, getAiConfig, AiError, DEFAULT_TIMEOUT_MS } from './client-core.js';
export type { AiResponse, AiConfig, AiErrorCode, ChatOptions } from './client-core.js';
export { chatComplete } from './client-chat.js';
export { STREAM_IDLE_TIMEOUT_MS, parseSseStream, chatCompleteStream } from './client-stream.js';
export type { StreamDelta, StreamHandlers, StreamResult } from './client-stream.js';
export { extractJsonFromText, looksTruncatedJson, salvageJsonArray, salvageJsonArrayByKeys, jsonCompletion, jsonCompletionVision } from './client-json.js';
export type { JsonCompletionOptions } from './client-json.js';
export { getEmbeddingModel, getEmbeddingConfig, getEmbeddingLastError, resetEmbeddingEndpointState, getEmbedding, getEmbeddings, cosineSimilarity } from './client-embedding.js';
