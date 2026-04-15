import Anthropic from "@anthropic-ai/sdk";

// Creates and returns an authenticated Anthropic SDK client.
// Reads the API key from environment variables and throws
// early if it's missing, so callers get a clear error.
export function getAnthropic(): Anthropic {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error("ANTHROPIC_API_KEY is not set");
  return new Anthropic({ apiKey: key });
}
