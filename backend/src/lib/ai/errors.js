// Thrown by an interpreter when the provider reports rate limiting or exhausted quota
export class AiRateLimitError extends Error {
  constructor(message = 'AI provider rate limit reached') {
    super(message);
    this.name = 'AiRateLimitError';
  }
}
